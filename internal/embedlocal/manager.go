package embedlocal

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// State is the lifecycle state of the managed embedding runtime.
type State string

const (
	StateIdle       State = "idle"
	StateInstalling State = "installing"
	StateStarting   State = "starting"
	StateReady      State = "ready"
	StateFailed     State = "failed"
)

// Ready is handed to callers once the server answered a readiness probe.
type Ready struct {
	BaseURL     string
	Model       string
	Dims        int
	Version     string
	ContextSize int
}

// Status is a snapshot for the settings UI.
type Status struct {
	State      State  `json:"state"`
	Version    string `json:"version,omitempty"`
	Model      string `json:"model,omitempty"`
	Endpoint   string `json:"endpoint,omitempty"`
	Error      string `json:"error,omitempty"`
	Downloaded int64  `json:"downloaded,omitempty"`
	Total      int64  `json:"total,omitempty"`
}

// Options configures a Manager. Zero values pick the ADR-7 defaults.
type Options struct {
	// DataDir stores downloaded/runtime components (e.g. userData/components/embedding).
	DataDir string
	// ManifestPath overrides <DataDir>/manifest.json.
	ManifestPath string
	// RuntimePath/ModelPath bypass the manifest and use pre-installed files
	// (also read from GUANZHAO_EMBED_RUNTIME / GUANZHAO_EMBED_MODEL).
	RuntimePath string
	ModelPath   string
	// ModelID is the vector identity; defaults to the manifest or Qwen3-Embedding-0.6B@512.
	ModelID string
	// Dims is the MRL truncation width; defaults to the manifest or 512.
	Dims int
	// QueryInstruction is prepended to search queries only.
	QueryInstruction string
	// IdleTimeout stops the server after this long without requests (0 = disabled).
	IdleTimeout time.Duration
	// StartTimeout bounds process start + readiness probing.
	StartTimeout time.Duration
	// InstallTimeout bounds downloads.
	InstallTimeout time.Duration
	// ExtraArgs are appended to the llama-server command line.
	ExtraArgs []string
	// DisableDownload forces offline mode: missing components are an error.
	DisableDownload bool
	// Progress reports download progress.
	Progress func(downloaded, total int64)
	// Logf receives lifecycle logs (may be nil).
	Logf func(format string, args ...any)
}

// Manager installs and supervises one local embedding server. It is safe for
// concurrent use; concurrent callers share a single start attempt.
type Manager struct {
	opts Options
	logf func(string, ...any)

	mu       sync.Mutex
	state    State
	errMsg   string
	manifest *Manifest
	initErr  error
	proc     runner
	ready    Ready
	refs     int
	timer    *time.Timer
	starting chan struct{}
	closed   bool

	downloaded int64
	total      int64

	launch launchFunc
	probe  func(ctx context.Context, r Ready) error
}

// New builds a manager. It never touches the network or the filesystem beyond
// reading an optional manifest, so it is safe to call during app startup.
func New(opts Options) *Manager {
	if opts.IdleTimeout == 0 {
		opts.IdleTimeout = 4 * time.Minute
	}
	if opts.StartTimeout == 0 {
		opts.StartTimeout = 2 * time.Minute
	}
	if opts.InstallTimeout == 0 {
		opts.InstallTimeout = 30 * time.Minute
	}
	if opts.RuntimePath == "" {
		opts.RuntimePath = os.Getenv(EnvRuntimePath)
	}
	if opts.ModelPath == "" {
		opts.ModelPath = os.Getenv(EnvModelPath)
	}
	if opts.ManifestPath == "" {
		opts.ManifestPath = os.Getenv(EnvManifestPath)
	}
	opts.RuntimePath = expandPath(opts.RuntimePath)
	opts.ModelPath = expandPath(opts.ModelPath)
	opts.ManifestPath = expandPath(opts.ManifestPath)
	logf := opts.Logf
	if logf == nil {
		logf = func(string, ...any) {}
	}
	m := &Manager{opts: opts, logf: logf, state: StateIdle}
	m.launch = startServer
	m.probe = probeEmbedding
	manifest, err := findManifest(opts.DataDir, opts.ManifestPath)
	if err != nil {
		m.initErr = err
	} else {
		m.manifest = manifest
	}
	return m
}

// ModelID is the stable vector identity (safe to call before Ensure).
func (m *Manager) ModelID() string {
	if m.opts.ModelID != "" {
		return m.opts.ModelID
	}
	if m.manifest != nil && m.manifest.Model.ID != "" {
		return m.manifest.Model.ID
	}
	return DefaultModelID
}

// Dims is the stored vector width (safe to call before Ensure).
func (m *Manager) Dims() int {
	if m.opts.Dims > 0 {
		return m.opts.Dims
	}
	if m.manifest != nil && m.manifest.Model.Dims > 0 {
		return m.manifest.Model.Dims
	}
	return DefaultDims
}

// QueryInstruction is prepended to queries but not to documents.
func (m *Manager) QueryInstruction() string {
	if m.opts.QueryInstruction != "" {
		return m.opts.QueryInstruction
	}
	if m.manifest != nil && m.manifest.QueryInstruction != "" {
		return m.manifest.QueryInstruction
	}
	return DefaultQueryInstruction
}

// Acquire ensures the server is ready and pins it until release is called.
// It honors ctx while waiting for another caller's start attempt.
func (m *Manager) Acquire(ctx context.Context) (Ready, func(), error) {
	if ctx == nil {
		ctx = context.Background()
	}
	for {
		m.mu.Lock()
		if m.closed {
			m.mu.Unlock()
			return Ready{}, nil, errors.New("embedlocal: manager 已关闭")
		}
		if m.proc != nil && m.proc.Alive() {
			m.refs++
			m.resetTimerLocked()
			ready := m.ready
			m.mu.Unlock()
			return ready, m.releaseFunc(), nil
		}
		if m.proc != nil {
			m.proc = nil
			m.ready = Ready{}
			if m.state == StateReady {
				m.state = StateIdle
			}
		}
		if ch := m.starting; ch != nil {
			m.mu.Unlock()
			select {
			case <-ch:
				m.mu.Lock()
				failed := m.state == StateFailed
				msg := m.errMsg
				m.mu.Unlock()
				if failed {
					if msg == "" {
						msg = "embedlocal: 启动失败"
					}
					return Ready{}, nil, errors.New(msg)
				}
				continue
			case <-ctx.Done():
				return Ready{}, nil, ctx.Err()
			}
		}
		ch := make(chan struct{})
		m.starting = ch
		m.mu.Unlock()

		ready, proc, err := m.start(ctx)

		m.mu.Lock()
		m.starting = nil
		close(ch)
		if err != nil {
			m.state = StateFailed
			m.errMsg = err.Error()
			m.mu.Unlock()
			return Ready{}, nil, err
		}
		if m.closed {
			m.mu.Unlock()
			proc.Stop()
			return Ready{}, nil, errors.New("embedlocal: manager 已关闭")
		}
		m.proc = proc
		m.ready = ready
		m.state = StateReady
		m.errMsg = ""
		m.refs++
		m.resetTimerLocked()
		m.mu.Unlock()
		return ready, m.releaseFunc(), nil
	}
}

// Ensure is Acquire without the caller-visible release pin.
func (m *Manager) Ensure(ctx context.Context) (Ready, error) {
	ready, release, err := m.Acquire(ctx)
	if err != nil {
		return Ready{}, err
	}
	release()
	return ready, nil
}

func (m *Manager) releaseFunc() func() {
	return func() {
		m.mu.Lock()
		if m.refs > 0 {
			m.refs--
		}
		m.resetTimerLocked()
		m.mu.Unlock()
	}
}

// Invalidate stops the current server so the next Acquire restarts it.
func (m *Manager) Invalidate() {
	m.mu.Lock()
	proc := m.proc
	m.proc = nil
	m.ready = Ready{}
	if m.state == StateReady {
		m.state = StateIdle
	}
	m.mu.Unlock()
	if proc != nil {
		proc.Stop()
	}
}

// Close stops the server and rejects future calls.
func (m *Manager) Close() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	if m.timer != nil {
		m.timer.Stop()
		m.timer = nil
	}
	proc := m.proc
	m.proc = nil
	m.ready = Ready{}
	m.state = StateIdle
	m.mu.Unlock()
	if proc != nil {
		proc.Stop()
	}
}

// Status returns a snapshot for the settings UI.
func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	status := Status{
		State:      m.state,
		Model:      m.ModelID(),
		Error:      m.errMsg,
		Downloaded: m.downloaded,
		Total:      m.total,
	}
	if m.ready.BaseURL != "" {
		status.Endpoint = m.ready.BaseURL
		status.Version = m.ready.Version
		status.Model = m.ready.Model
	}
	return status
}

func (m *Manager) start(ctx context.Context) (Ready, runner, error) {
	if err := ctx.Err(); err != nil {
		return Ready{}, nil, err
	}
	m.setState(StateInstalling)
	install, err := m.resolve(ctx)
	if err != nil {
		return Ready{}, nil, err
	}
	m.setState(StateStarting)
	spec := LaunchSpec{
		Binary:     install.RuntimePath,
		ModelPath:  install.ModelPath,
		Model:      install.ModelID,
		Dims:       install.Dims,
		ServerArgs: m.serverArgs(),
	}
	startCtx := ctx
	if m.opts.StartTimeout > 0 {
		var cancel context.CancelFunc
		startCtx, cancel = context.WithTimeout(ctx, m.opts.StartTimeout)
		defer cancel()
	}
	proc, err := m.launch(startCtx, spec, m.logf)
	if err != nil {
		return Ready{}, nil, err
	}
	ready := Ready{
		BaseURL:     proc.BaseURL(),
		Model:       install.ModelID,
		Dims:        install.Dims,
		Version:     install.Version,
		ContextSize: m.contextSize(),
	}
	if err := m.probe(startCtx, ready); err != nil {
		proc.Stop()
		return Ready{}, nil, err
	}
	return ready, proc, nil
}

func (m *Manager) resolve(ctx context.Context) (Install, error) {
	if m.initErr != nil {
		return Install{}, m.initErr
	}
	if m.opts.RuntimePath != "" || m.opts.ModelPath != "" {
		if m.opts.RuntimePath == "" || m.opts.ModelPath == "" {
			return Install{}, errors.New("embedlocal: 需同时提供运行时与模型路径")
		}
		if !fileReady(m.opts.RuntimePath) {
			return Install{}, fmt.Errorf("embedlocal: 运行时文件不存在：%s", m.opts.RuntimePath)
		}
		if !fileReady(m.opts.ModelPath) {
			return Install{}, fmt.Errorf("embedlocal: 模型文件不存在：%s", m.opts.ModelPath)
		}
		return Install{
			RuntimePath: m.opts.RuntimePath,
			ModelPath:   m.opts.ModelPath,
			ModelID:     m.ModelID(),
			Dims:        m.Dims(),
			Version:     "local",
		}, nil
	}
	if m.manifest == nil {
		return Install{}, fmt.Errorf(
			"embedlocal: 未找到本地 embedding 组件。请在设置页填写 llama-server 与 GGUF 路径，或将 manifest.json 放入组件目录 %s（也可用环境变量 %s/%s/%s）",
			m.opts.DataDir, EnvManifestPath, EnvRuntimePath, EnvModelPath)
	}
	installer := &Installer{Progress: m.onProgress, DisableDownload: m.opts.DisableDownload}
	installCtx := ctx
	if m.opts.InstallTimeout > 0 {
		var cancel context.CancelFunc
		installCtx, cancel = context.WithTimeout(ctx, m.opts.InstallTimeout)
		defer cancel()
	}
	install, err := installer.Ensure(installCtx, m.manifest, m.opts.DataDir)
	if err != nil {
		return Install{}, err
	}
	install.ModelID = m.ModelID()
	install.Dims = m.Dims()
	return install, nil
}

func (m *Manager) onProgress(downloaded, total int64) {
	m.mu.Lock()
	m.downloaded = downloaded
	m.total = total
	fn := m.opts.Progress
	m.mu.Unlock()
	if fn != nil {
		fn(downloaded, total)
	}
}

// contextSize is the launched llama-server -c value; callers use it to budget
// embedding requests.
func (m *Manager) contextSize() int {
	if m.manifest != nil && m.manifest.Runtime.ContextSize > 0 {
		return m.manifest.Runtime.ContextSize
	}
	return defaultContextSize
}

func (m *Manager) serverArgs() []string {
	pooling := "last"
	normalize := 2
	contextSize, batchSize, ubatchSize := m.contextSize(), defaultBatchSize, defaultUBatchSize
	args := []string{"--embeddings"}
	if m.manifest != nil {
		runtimeSpec := m.manifest.Runtime
		if runtimeSpec.Pooling != "" {
			pooling = runtimeSpec.Pooling
		}
		if runtimeSpec.EmbedNormalize != 0 {
			normalize = runtimeSpec.EmbedNormalize
		}
		if runtimeSpec.BatchSize > 0 {
			batchSize = runtimeSpec.BatchSize
		}
		if runtimeSpec.UBatchSize > 0 {
			ubatchSize = runtimeSpec.UBatchSize
		}
		args = append(args, runtimeSpec.ExtraArgs...)
	}
	args = append(args,
		"--pooling", pooling,
		"--embd-normalize", strconv.Itoa(normalize),
		"-c", strconv.Itoa(contextSize),
		"-b", strconv.Itoa(batchSize),
		"-ub", strconv.Itoa(ubatchSize),
	)
	args = append(args, m.opts.ExtraArgs...)
	return args
}

func (m *Manager) setState(state State) {
	m.mu.Lock()
	m.state = state
	m.mu.Unlock()
}

func (m *Manager) resetTimerLocked() {
	if m.closed || m.opts.IdleTimeout <= 0 || m.proc == nil {
		if m.timer != nil {
			m.timer.Stop()
			m.timer = nil
		}
		return
	}
	if m.timer != nil {
		m.timer.Stop()
	}
	m.timer = time.AfterFunc(m.opts.IdleTimeout, m.idleStop)
}

func (m *Manager) idleStop() {
	m.mu.Lock()
	if m.closed || m.proc == nil || m.refs > 0 {
		m.resetTimerLocked()
		m.mu.Unlock()
		return
	}
	proc := m.proc
	m.proc = nil
	m.ready = Ready{}
	m.state = StateIdle
	m.timer = nil
	m.mu.Unlock()
	proc.Stop()
}

type probeResponse struct {
	Data []struct {
		Embedding []float64 `json:"embedding"`
	} `json:"data"`
	Embeddings [][]float64 `json:"embeddings"`
	Embedding  []float64   `json:"embedding"`
}

func probeEmbedding(ctx context.Context, ready Ready) error {
	body, err := json.Marshal(map[string]any{"model": ready.Model, "input": []string{"ping"}})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, ready.BaseURL+"/embeddings", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	client := localClient(10 * time.Second)
	res, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("embedding 服务不可用：%w", err)
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		detail, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return fmt.Errorf("embedding 探测失败（HTTP %d）%s", res.StatusCode, strings.TrimSpace(string(detail)))
	}
	var payload probeResponse
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		return fmt.Errorf("无法解析 embedding 探测响应：%w", err)
	}
	var vector []float64
	switch {
	case len(payload.Data) > 0:
		vector = payload.Data[0].Embedding
	case len(payload.Embeddings) > 0:
		vector = payload.Embeddings[0]
	default:
		vector = payload.Embedding
	}
	if len(vector) == 0 {
		return errors.New("embedding 服务返回空向量")
	}
	if ready.Dims > 0 && len(vector) < ready.Dims {
		return fmt.Errorf("模型维度不足：期望至少 %d 维，实际 %d 维", ready.Dims, len(vector))
	}
	return nil
}
