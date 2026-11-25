package embedlocal

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

// LaunchSpec is the resolved input for starting the embedding server.
type LaunchSpec struct {
	Binary     string
	ModelPath  string
	Model      string
	Dims       int
	ServerArgs []string
}

// runner is the subset of *Process the manager needs (also satisfied by test fakes).
type runner interface {
	BaseURL() string
	Alive() bool
	Stop()
}

type launchFunc func(ctx context.Context, spec LaunchSpec, logf func(string, ...any)) (runner, error)

// Process supervises a llama-server child process.
type Process struct {
	cmd       *exec.Cmd
	baseURL   string
	healthURL string
	stderr    *tailWriter
	done      chan struct{}
	stopOnce  sync.Once

	mu      sync.Mutex
	waitErr error
}

// BaseURL returns the OpenAI-compatible base URL (including /v1).
func (p *Process) BaseURL() string { return p.baseURL }

// Alive reports whether the child process is still running.
func (p *Process) Alive() bool {
	select {
	case <-p.done:
		return false
	default:
		return true
	}
}

// Stop terminates the child, escalating to Kill after a grace period.
func (p *Process) Stop() {
	p.stopOnce.Do(func() {
		if p.cmd == nil || p.cmd.Process == nil {
			return
		}
		_ = p.cmd.Process.Signal(os.Interrupt)
		select {
		case <-p.done:
		case <-time.After(5 * time.Second):
			_ = p.cmd.Process.Kill()
			<-p.done
		}
	})
}

func startServer(ctx context.Context, spec LaunchSpec, logf func(string, ...any)) (runner, error) {
	port, err := allocatePort()
	if err != nil {
		return nil, fmt.Errorf("分配本地端口失败：%w", err)
	}
	args := []string{
		"-m", spec.ModelPath,
		"--host", "127.0.0.1",
		"--port", strconv.Itoa(port),
	}
	args = append(args, spec.ServerArgs...)

	cmd := exec.Command(spec.Binary, args...)
	tail := &tailWriter{limit: 8192}
	cmd.Stdout = tail
	cmd.Stderr = tail
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("启动本地 embedding 服务失败：%w", err)
	}
	proc := &Process{
		cmd:       cmd,
		baseURL:   fmt.Sprintf("http://127.0.0.1:%d/v1", port),
		healthURL: fmt.Sprintf("http://127.0.0.1:%d/health", port),
		stderr:    tail,
		done:      make(chan struct{}),
	}
	go func() {
		waitErr := cmd.Wait()
		proc.mu.Lock()
		proc.waitErr = waitErr
		proc.mu.Unlock()
		close(proc.done)
		if logf != nil {
			logf("embedding 服务已退出：%v", waitErr)
		}
	}()

	timeout := 120 * time.Second
	if deadline, ok := ctx.Deadline(); ok {
		if remaining := time.Until(deadline); remaining < timeout {
			timeout = remaining
		}
	}
	if err := proc.waitReady(ctx, timeout); err != nil {
		proc.Stop()
		if detail := tail.String(); detail != "" {
			return nil, fmt.Errorf("%w：%s", err, detail)
		}
		return nil, err
	}
	return proc, nil
}

func (p *Process) waitReady(ctx context.Context, timeout time.Duration) error {
	client := localClient(2 * time.Second)
	deadline := time.Now().Add(timeout)
	var lastErr error
	for {
		select {
		case <-p.done:
			return fmt.Errorf("本地 embedding 服务启动失败")
		default:
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.healthURL, nil)
		if err != nil {
			return err
		}
		res, err := client.Do(req)
		if err == nil {
			body, _ := io.ReadAll(io.LimitReader(res.Body, 512))
			_ = res.Body.Close()
			if res.StatusCode == http.StatusOK {
				return nil
			}
			lastErr = fmt.Errorf("健康检查返回 HTTP %d %s", res.StatusCode, strings.TrimSpace(string(body)))
		} else {
			lastErr = err
		}

		if time.Now().After(deadline) {
			if lastErr != nil {
				return fmt.Errorf("等待本地 embedding 服务就绪超时（%s）：%w", timeout, lastErr)
			}
			return fmt.Errorf("等待本地 embedding 服务就绪超时（%s）", timeout)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-p.done:
			return fmt.Errorf("本地 embedding 服务启动失败")
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func allocatePort() (int, error) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer listener.Close()
	addr, ok := listener.Addr().(*net.TCPAddr)
	if !ok {
		return 0, fmt.Errorf("无法获取端口")
	}
	return addr.Port, nil
}

func localClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Timeout:   timeout,
		Transport: &http.Transport{Proxy: nil},
	}
}

type tailWriter struct {
	mu    sync.Mutex
	buf   []byte
	limit int
}

func (w *tailWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.buf = append(w.buf, p...)
	if len(w.buf) > w.limit {
		w.buf = w.buf[len(w.buf)-w.limit:]
	}
	return len(p), nil
}

func (w *tailWriter) String() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return strings.TrimSpace(string(w.buf))
}

func (w *tailWriter) Len() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.buf)
}
