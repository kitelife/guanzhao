package app

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"dev.guanzhao.app/internal/index"
	"dev.guanzhao.app/internal/notes"
	"dev.guanzhao.app/internal/prefs"
	"dev.guanzhao.app/internal/workspace"
)

func strPtr(v string) *string { return &v }
func intPtr(v int) *int       { return &v }

func TestChatAskWithFakeProvider(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		w.Header().Set("Content-Type", "text/event-stream")
		if requests == 1 {
			fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"function\":{\"name\":\"project_info\",\"arguments\":\"{}\"}}]}}]}\n\n")
			fmt.Fprint(w, "data: [DONE]\n\n")
			return
		}
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"最终答案\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer server.Close()

	root := t.TempDir()
	ws := workspace.New()
	ws.SetRoot(root)
	notes := notes.New(nil)
	notes.Attach(root)
	idx := index.New(ws)
	prefs := prefs.New("")
	if err := prefs.SetProvider(ProviderConfigPatch{
		Kind: strPtr("openai"), Endpoint: strPtr(server.URL + "/v1"), Model: strPtr("fake"),
		ContextWindow: intPtr(64000),
	}); err != nil {
		t.Fatal(err)
	}
	app := &App{workspace: ws, notes: notes, index: idx, prefs: prefs}
	chat := NewChat(app, newChatStore(""), newSessionLog(t.TempDir()))
	defer chat.Close()

	events := make(chan ChatStreamEvent, 64)
	settled := make(chan ChatStreamEvent, 1)
	chat.SetEmitter(func(event ChatStreamEvent) {
		events <- event
		if event.Kind == "settled" {
			select {
			case settled <- event:
			default:
			}
		}
	})
	result, err := chat.Ask(context.Background(), AskRequest{
		Scope: AskScope{
			Type: "block", Path: "a.ts",
			Range: &Range{Start: Position{Line: 0}, End: Position{Line: 1}},
		},
		Question: "项目里有什么？",
	})
	if err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-settled:
		if event.Aborted {
			t.Fatal("unexpected abort")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("no settled event")
	}
	close(events)
	var text strings.Builder
	tools := 0
	for event := range events {
		switch event.Kind {
		case "text_delta":
			text.WriteString(event.Delta)
		case "tool_start":
			tools++
		}
	}
	if text.String() != "最终答案" {
		t.Fatalf("text = %q", text.String())
	}
	if tools != 1 {
		t.Fatalf("tool_start events = %d", tools)
	}
	replay := chat.Replay(result.SessionID)
	roles := []string{}
	for _, message := range replay.Messages {
		roles = append(roles, message.Role)
	}
	if len(replay.Messages) < 3 || roles[0] != "user" {
		t.Fatalf("replay = %+v", replay.Messages)
	}
	if replay.Messages[len(replay.Messages)-1].Content != "最终答案" {
		t.Fatalf("last replay message = %+v", replay.Messages[len(replay.Messages)-1])
	}
	scope := replay.Messages[0].ScopeJSON
	if scope == nil || !strings.Contains(*scope, `"block"`) {
		t.Fatalf("replay lost the ask scope: %+v", replay.Messages[0])
	}
	if requests != 2 {
		t.Fatalf("requests = %d", requests)
	}
}

func TestChatTruncatedAnswerWarns(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"部分输出\"}}]}\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"length\"}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer server.Close()

	root := t.TempDir()
	ws := workspace.New()
	ws.SetRoot(root)
	notes := notes.New(nil)
	notes.Attach(root)
	idx := index.New(ws)
	prefs := prefs.New("")
	if err := prefs.SetProvider(ProviderConfigPatch{
		Kind: strPtr("openai"), Endpoint: strPtr(server.URL + "/v1"), Model: strPtr("fake"),
	}); err != nil {
		t.Fatal(err)
	}
	app := &App{workspace: ws, notes: notes, index: idx, prefs: prefs}
	chat := NewChat(app, newChatStore(""), newSessionLog(t.TempDir()))
	defer chat.Close()

	events := make(chan ChatStreamEvent, 64)
	settled := make(chan struct{}, 1)
	chat.SetEmitter(func(event ChatStreamEvent) {
		events <- event
		if event.Kind == "settled" {
			select {
			case settled <- struct{}{}:
			default:
			}
		}
	})
	if _, err := chat.Ask(context.Background(), AskRequest{Question: "解释一下"}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-settled:
	case <-time.After(10 * time.Second):
		t.Fatal("no settled event")
	}
	close(events)
	warned := false
	for event := range events {
		if event.Kind == "error" && strings.Contains(event.Message, "截断") {
			warned = true
		}
	}
	if !warned {
		t.Fatal("expected a truncation warning event")
	}
}
