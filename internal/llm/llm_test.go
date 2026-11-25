package llm

import (
	"context"
	"fmt"
	"dev.guanzhao.app/desktop/internal/model"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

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

	engine := NewEngine()
	var text strings.Builder
	calls, usage, err := engine.Stream(context.Background(),
		model.ProviderPrefs{Kind: "anthropic", Endpoint: server.URL, Model: "claude-test"}, "key",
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

	engine := NewEngine()
	var text strings.Builder
	calls, _, err := engine.Stream(context.Background(),
		model.ProviderPrefs{Kind: "openai", Endpoint: server.URL + "/v1", Model: "fake"}, "",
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
	result := RunProviderTest(model.ProviderPrefs{Kind: "openai", Endpoint: server.URL + "/v1", Model: "fake"}, "")
	if !result.OK {
		t.Fatalf("test provider failed: %+v", result)
	}
}
