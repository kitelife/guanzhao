package embedlocal

import (
	"context"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"
)

func TestAllocatePort(t *testing.T) {
	for attempt := 0; attempt < 5; attempt++ {
		port, err := allocatePort()
		if err != nil {
			t.Fatal(err)
		}
		if port <= 0 || port > 65535 {
			t.Fatalf("invalid port %d", port)
		}
		listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			continue
		}
		_ = listener.Close()
		return
	}
	t.Skip("allocated port was taken before it could be verified")
}

func TestTailWriterTrims(t *testing.T) {
	writer := &tailWriter{limit: 4}
	if _, err := writer.Write([]byte("abcdef")); err != nil {
		t.Fatal(err)
	}
	if got := writer.String(); got != "cdef" {
		t.Fatalf("unexpected tail: %q", got)
	}
	if writer.Len() != 4 {
		t.Fatalf("unexpected length: %d", writer.Len())
	}
}

func TestWaitReadyTimeout(t *testing.T) {
	proc := &Process{done: make(chan struct{}), healthURL: "http://127.0.0.1:1/health"}
	err := proc.waitReady(context.Background(), 100*time.Millisecond)
	if err == nil || !strings.Contains(err.Error(), "超时") {
		t.Fatalf("expected timeout error, got %v", err)
	}
}

func TestStopWithoutProcess(t *testing.T) {
	proc := &Process{}
	proc.Stop()
	proc.Stop()
}
