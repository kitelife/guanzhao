package embedlocal

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeRunner struct {
	url       string
	stopCount *int32

	mu    sync.Mutex
	alive bool
}

func newFakeRunner(stopCount *int32) *fakeRunner {
	return &fakeRunner{url: "http://127.0.0.1:9/v1", stopCount: stopCount, alive: true}
}

func (f *fakeRunner) BaseURL() string { return f.url }

func (f *fakeRunner) Alive() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.alive
}

func (f *fakeRunner) Stop() {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.alive {
		return
	}
	f.alive = false
	if f.stopCount != nil {
		atomic.AddInt32(f.stopCount, 1)
	}
}

func clearEmbedEnv(t *testing.T) {
	t.Helper()
	t.Setenv(EnvRuntimePath, "")
	t.Setenv(EnvModelPath, "")
	t.Setenv(EnvManifestPath, "")
}

func newTestManager(t *testing.T, launch launchFunc) *Manager {
	t.Helper()
	clearEmbedEnv(t)
	dir := t.TempDir()
	runtimePath := filepath.Join(dir, "llama-server")
	modelPath := filepath.Join(dir, "model.gguf")
	if err := os.WriteFile(runtimePath, []byte("bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(modelPath, []byte("model"), 0o644); err != nil {
		t.Fatal(err)
	}
	m := New(Options{
		DataDir:      dir,
		RuntimePath:  runtimePath,
		ModelPath:    modelPath,
		ModelID:      "test@4",
		Dims:         4,
		IdleTimeout:  time.Hour,
		StartTimeout: 5 * time.Second,
	})
	m.probe = func(context.Context, Ready) error { return nil }
	if launch != nil {
		m.launch = launch
	}
	return m
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("condition not met in time")
}

func TestManagerSingleFlight(t *testing.T) {
	var launches int32
	m := newTestManager(t, func(context.Context, LaunchSpec, func(string, ...any)) (runner, error) {
		atomic.AddInt32(&launches, 1)
		time.Sleep(30 * time.Millisecond)
		return newFakeRunner(nil), nil
	})
	defer m.Close()

	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ready, release, err := m.Acquire(context.Background())
			if err != nil {
				errs <- err
				return
			}
			if ready.Model != "test@4" || ready.Dims != 4 {
				errs <- fmt.Errorf("unexpected ready: %+v", ready)
			}
			release()
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
	if got := atomic.LoadInt32(&launches); got != 1 {
		t.Fatalf("expected a single launch, got %d", got)
	}
}

func TestManagerIdleStopAndRestart(t *testing.T) {
	var launches, stops int32
	m := newTestManager(t, func(context.Context, LaunchSpec, func(string, ...any)) (runner, error) {
		atomic.AddInt32(&launches, 1)
		return newFakeRunner(&stops), nil
	})
	m.opts.IdleTimeout = 30 * time.Millisecond
	defer m.Close()

	if _, release, err := m.Acquire(context.Background()); err != nil {
		t.Fatal(err)
	} else {
		release()
	}
	waitFor(t, func() bool { return atomic.LoadInt32(&stops) == 1 })
	if status := m.Status(); status.State != StateIdle {
		t.Fatalf("expected idle after timeout, got %+v", status)
	}

	if _, release, err := m.Acquire(context.Background()); err != nil {
		t.Fatal(err)
	} else {
		release()
	}
	if got := atomic.LoadInt32(&launches); got != 2 {
		t.Fatalf("expected restart, got %d launches", got)
	}
}

func TestManagerClose(t *testing.T) {
	var stops int32
	m := newTestManager(t, func(context.Context, LaunchSpec, func(string, ...any)) (runner, error) {
		return newFakeRunner(&stops), nil
	})
	if _, release, err := m.Acquire(context.Background()); err != nil {
		t.Fatal(err)
	} else {
		release()
	}
	m.Close()
	if got := atomic.LoadInt32(&stops); got != 1 {
		t.Fatalf("expected one stop, got %d", got)
	}
	if _, _, err := m.Acquire(context.Background()); err == nil || !strings.Contains(err.Error(), "已关闭") {
		t.Fatalf("expected closed error, got %v", err)
	}
}

func TestManagerStartFailureSharedByWaiters(t *testing.T) {
	var launches int32
	m := newTestManager(t, func(context.Context, LaunchSpec, func(string, ...any)) (runner, error) {
		atomic.AddInt32(&launches, 1)
		time.Sleep(20 * time.Millisecond)
		return nil, errors.New("boom")
	})
	defer m.Close()

	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _, err := m.Acquire(context.Background())
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err == nil || !strings.Contains(err.Error(), "boom") {
			t.Errorf("expected shared failure, got %v", err)
		}
	}
	if got := atomic.LoadInt32(&launches); got != 1 {
		t.Fatalf("expected a single launch attempt, got %d", got)
	}
	if status := m.Status(); status.State != StateFailed || status.Error == "" {
		t.Fatalf("expected failed status, got %+v", status)
	}
}

func TestManagerProbeFailureStopsProcess(t *testing.T) {
	var stops int32
	m := newTestManager(t, func(context.Context, LaunchSpec, func(string, ...any)) (runner, error) {
		return newFakeRunner(&stops), nil
	})
	defer m.Close()
	m.probe = func(context.Context, Ready) error { return errors.New("probe failed") }

	if _, _, err := m.Acquire(context.Background()); err == nil || !strings.Contains(err.Error(), "probe failed") {
		t.Fatalf("expected probe error, got %v", err)
	}
	if got := atomic.LoadInt32(&stops); got != 1 {
		t.Fatalf("expected process to be stopped, got %d", got)
	}
}

func TestManagerMissingComponents(t *testing.T) {
	clearEmbedEnv(t)
	m := New(Options{DataDir: t.TempDir()})
	defer m.Close()
	if _, _, err := m.Acquire(context.Background()); err == nil || !strings.Contains(err.Error(), "未找到") {
		t.Fatalf("expected missing component error, got %v", err)
	}
}

func TestManagerDefaults(t *testing.T) {
	clearEmbedEnv(t)
	m := New(Options{})
	defer m.Close()
	if m.ModelID() != DefaultModelID {
		t.Fatalf("unexpected model: %s", m.ModelID())
	}
	if m.Dims() != DefaultDims {
		t.Fatalf("unexpected dims: %d", m.Dims())
	}
	if m.QueryInstruction() != DefaultQueryInstruction {
		t.Fatalf("unexpected instruction: %s", m.QueryInstruction())
	}
	if status := m.Status(); status.State != StateIdle || status.Model != DefaultModelID {
		t.Fatalf("unexpected initial status: %+v", status)
	}
}
