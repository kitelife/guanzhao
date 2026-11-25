package embedding

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type embedRequest struct {
	Input []string `json:"input"`
}

func embedServer(t *testing.T, handler func(embedRequest) (int, string)) (*httptest.Server, *[]embedRequest) {
	t.Helper()
	calls := &[]embedRequest{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req embedRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Fatalf("decode request: %v", err)
		}
		*calls = append(*calls, req)
		status, body := handler(req)
		if status != 0 {
			w.WriteHeader(status)
		}
		if body != "" {
			_, _ = io.WriteString(w, body)
		}
	}))
	t.Cleanup(server.Close)
	return server, calls
}

func vectorJSON(count int) string {
	type item struct {
		Index     int       `json:"index"`
		Embedding []float64 `json:"embedding"`
	}
	data := make([]item, count)
	for i := range data {
		data[i] = item{Index: i, Embedding: []float64{1, 0}}
	}
	payload, _ := json.Marshal(map[string]any{"data": data})
	return string(payload)
}

func TestEmbedPacksWithinTokenBudget(t *testing.T) {
	server, calls := embedServer(t, func(req embedRequest) (int, string) {
		return 200, vectorJSON(len(req.Input))
	})
	client := NewLocalHTTPEmbedder(server.URL, "test", 32, 4096)
	client.maxTokens = 100

	texts := make([]string, 20)
	for i := range texts {
		texts[i] = strings.Repeat("中", 40)
	}
	vectors, err := client.Embed(texts)
	if err != nil {
		t.Fatalf("Embed: %v", err)
	}
	if len(vectors) != len(texts) {
		t.Fatalf("expected %d vectors, got %d", len(texts), len(vectors))
	}
	if len(*calls) < 2 {
		t.Fatalf("expected multiple budgeted requests, got %d", len(*calls))
	}
	for i, call := range *calls {
		total := 0
		for _, text := range call.Input {
			total += estimateTextTokens(text)
		}
		if total > client.maxTokens {
			t.Fatalf("request %d used %d tokens (budget %d)", i, total, client.maxTokens)
		}
	}
}

func TestEmbedClampsOversizedInput(t *testing.T) {
	server, calls := embedServer(t, func(req embedRequest) (int, string) {
		return 200, vectorJSON(len(req.Input))
	})
	client := NewLocalHTTPEmbedder(server.URL, "test", 1, 4096)
	client.maxTokens = 100

	if _, err := client.Embed([]string{strings.Repeat("中", 5000)}); err != nil {
		t.Fatalf("Embed: %v", err)
	}
	if len(*calls) != 1 {
		t.Fatalf("expected 1 request, got %d", len(*calls))
	}
	if got := estimateTextTokens((*calls)[0].Input[0]); got > client.maxTokens {
		t.Fatalf("clamped input still uses %d tokens (budget %d)", got, client.maxTokens)
	}
}

func TestEmbedSplitsOnContextSizeError(t *testing.T) {
	server, calls := embedServer(t, func(req embedRequest) (int, string) {
		if len(req.Input) > 1 {
			return 400, `{"error":{"code":400,"message":"request exceeds the available context size","type":"exceed_context_size_error"}}`
		}
		return 200, vectorJSON(len(req.Input))
	})
	client := NewLocalHTTPEmbedder(server.URL, "test", 32, 4096)
	client.maxTokens = 0

	texts := []string{"a", "bb", "ccc", "dddd", "eeeee"}
	vectors, err := client.Embed(texts)
	if err != nil {
		t.Fatalf("Embed: %v", err)
	}
	if len(vectors) != len(texts) {
		t.Fatalf("expected %d vectors, got %d", len(texts), len(vectors))
	}
	if len(*calls) <= 1 {
		t.Fatalf("expected retries with smaller batches, got %d requests", len(*calls))
	}
}

func TestEmbedReturnsNonContextErrors(t *testing.T) {
	server, _ := embedServer(t, func(embedRequest) (int, string) {
		return 500, `{"error":"boom"}`
	})
	client := NewLocalHTTPEmbedder(server.URL, "test", 32, 4096)
	if _, err := client.Embed([]string{"hello"}); err == nil {
		t.Fatal("expected an error for HTTP 500")
	}
}

func TestContextTokenBudget(t *testing.T) {
	if got := contextTokenBudget(0); got != 0 {
		t.Fatalf("expected 0 for disabled context, got %d", got)
	}
	if got := contextTokenBudget(4096); got != 3584 {
		t.Fatalf("expected headroom for 4096, got %d", got)
	}
}
