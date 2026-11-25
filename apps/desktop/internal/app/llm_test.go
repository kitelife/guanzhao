package app

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func strPtr(v string) *string { return &v }
func intPtr(v int) *int       { return &v }

func TestStreamAnthropic(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/messages" {
			t.Errorf("path = %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":11}}}\n\n")
		fmt.Fprint(w, "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"search_code\"}}\n\n")
		fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"query\\\":\\\"index\\\"}\"}}\n\n")
		fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"let me look\"}}\n\n")
		fmt.Fprint(w, "event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":7}}\n\n")
		fmt.Fprint(w, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
	}))
	defer server.Close()

	engine := NewLLMEngine()
	var text strings.Builder
	calls, usage, err := engine.Stream(context.Background(),
		ProviderPrefs{Kind: "anthropic", Endpoint: server.URL, Model: "claude-test"}, "key",
		"system", []LLMMessage{{Role: "user", Text: "hi"}}, nil,
		StreamCallbacks{OnText: func(delta string) { text.WriteString(delta) }})
	if err != nil {
		t.Fatal(err)
	}
	if text.String() != "let me look" {
		t.Fatalf("text = %q", text.String())
	}
	if len(calls) != 1 || calls[0].Name != "search_code" || calls[0].Arguments != `{"query":"index"}` {
		t.Fatalf("calls = %+v", calls)
	}
	if usage.Input != 11 || usage.Output != 7 {
		t.Fatalf("usage = %+v", usage)
	}
}

func TestStreamOpenAI(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/chat/completions" {
			t.Errorf("path = %s", r.URL.Path)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Hel\"}}]}\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"lo\"}}]}\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"function\":{\"name\":\"get_symbols\",\"arguments\":\"{\\\"path\\\":\"}}]}}]}\n\n")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"a.ts\\\"}\"}}]}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer server.Close()

	engine := NewLLMEngine()
	var text strings.Builder
	calls, _, err := engine.Stream(context.Background(),
		ProviderPrefs{Kind: "openai", Endpoint: server.URL + "/v1", Model: "fake"}, "",
		"system", []LLMMessage{{Role: "user", Text: "hi"}}, nil,
		StreamCallbacks{OnText: func(delta string) { text.WriteString(delta) }})
	if err != nil {
		t.Fatal(err)
	}
	if text.String() != "Hello" {
		t.Fatalf("text = %q", text.String())
	}
	if len(calls) != 1 || calls[0].Name != "get_symbols" || calls[0].Arguments != `{"path":"a.ts"}` {
		t.Fatalf("calls = %+v", calls)
	}
}

func TestProviderConnectivity(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "data: {\"choices\":[{\"delta\":{\"content\":\"pong\"}}]}\n\n")
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer server.Close()
	result := RunProviderTest(ProviderPrefs{Kind: "openai", Endpoint: server.URL + "/v1", Model: "fake"}, "")
	if !result.OK {
		t.Fatalf("test provider failed: %+v", result)
	}
}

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
	ws := NewWorkspace()
	ws.SetRoot(root)
	notes := NewNotes(nil)
	notes.Attach(root)
	index := NewIndex(ws)
	prefs := NewPreferences("")
	if err := prefs.SetProvider(ProviderConfigPatch{
		Kind: strPtr("openai"), Endpoint: strPtr(server.URL + "/v1"), Model: strPtr("fake"),
		ContextWindow: intPtr(64000),
	}); err != nil {
		t.Fatal(err)
	}
	app := &App{workspace: ws, notes: notes, index: index, prefs: prefs}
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
		Scope: AskScope{Type: "file", Path: "a.ts"}, Question: "项目里有什么？",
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
	if requests != 2 {
		t.Fatalf("requests = %d", requests)
	}
}
