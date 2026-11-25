package embedding

import (
	"bytes"
	"dev.guanzhao.app/desktop/internal/model"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/egoist/mygo/netproxy"
)

// EmbeddingProvider abstracts embedding (implementations batch texts into equal-length
// vectors).
type EmbeddingProvider interface {
	Model() string
	BatchSize() int
	Embed(texts []string) ([][]float32, error)
}

// QueryEmbeddingProvider is implemented by providers that encode search queries
// differently from index documents (instruction prefixes, for example).
type QueryEmbeddingProvider interface {
	EmbedQuery(texts []string) ([][]float32, error)
}

// HTTPEmbedder is an OpenAI-compatible /embeddings client (Ollama / OpenAI / compatible
// gateway).
type HTTPEmbedder struct {
	model     string
	batch     int
	maxTokens int
	url       string
	apiKey    string
	client    *http.Client
}

// NewHTTPEmbedder creates a client; returns nil when endpoint or model is empty.
// maxTokens stays 0 (unlimited), which suits providers that cap each input rather
// than the whole request.
func NewHTTPEmbedder(endpoint, model string, batchSize int, apiKey string) *HTTPEmbedder {
	endpoint = strings.TrimSpace(endpoint)
	model = strings.TrimSpace(model)
	if endpoint == "" || model == "" {
		return nil
	}
	base := strings.TrimRight(endpoint, "/")
	url := base
	if !strings.HasSuffix(base, "/embeddings") {
		url = base + "/embeddings"
	}
	transport := netproxy.Transport()
	return &HTTPEmbedder{
		model: model, batch: clampBatch(batchSize), url: url, apiKey: strings.TrimSpace(apiKey),
		client: &http.Client{Timeout: 60 * time.Second, Transport: transport},
	}
}

// NewLocalHTTPEmbedder builds a client for a localhost sidecar. It never uses a
// system proxy, which may otherwise intercept 127.0.0.1 requests. contextSize is the
// server's -c value: one request may not exceed it, so inputs are packed into
// token-budgeted batches (0 falls back to the batch limit alone).
func NewLocalHTTPEmbedder(endpoint, model string, batchSize, contextSize int) *HTTPEmbedder {
	embedder := NewHTTPEmbedder(endpoint, model, batchSize, "")
	if embedder == nil {
		return nil
	}
	embedder.maxTokens = contextTokenBudget(contextSize)
	embedder.client = &http.Client{Timeout: 60 * time.Second, Transport: &http.Transport{Proxy: nil}}
	return embedder
}

func (e *HTTPEmbedder) Model() string  { return e.model }
func (e *HTTPEmbedder) BatchSize() int { return e.batch }

// EmbedQuery satisfies QueryEmbeddingProvider. Plain OpenAI-compatible endpoints
// have no asymmetric encoding, so queries use the document path.
func (e *HTTPEmbedder) EmbedQuery(texts []string) ([][]float32, error) { return e.Embed(texts) }

func (e *HTTPEmbedder) Embed(texts []string) ([][]float32, error) {
	if len(texts) == 0 {
		return nil, nil
	}
	out := make([][]float32, 0, len(texts))
	for start := 0; start < len(texts); {
		end := start + e.fitBatch(texts[start:])
		batch := make([]string, end-start)
		for i, text := range texts[start:end] {
			batch[i] = e.clampText(text)
		}
		vectors, err := e.embedBatchResilient(batch)
		if err != nil {
			return nil, err
		}
		out = append(out, vectors...)
		start = end
	}
	return out, nil
}

// fitBatch returns how many texts fit in one request: bounded by the batch size and,
// for local runtimes, by the context token budget.
func (e *HTTPEmbedder) fitBatch(texts []string) int {
	limit := e.batch
	if limit > len(texts) {
		limit = len(texts)
	}
	if e.maxTokens <= 0 || limit <= 1 {
		return limit
	}
	used := 0
	for i := 0; i < limit; i++ {
		cost := estimateTextTokens(texts[i])
		if i == 0 {
			used = cost
			continue
		}
		if used+cost > e.maxTokens {
			return i
		}
		used += cost
	}
	return limit
}

// clampText keeps a single input inside the request budget; llama-server rejects the
// whole request when one input overflows the context.
func (e *HTTPEmbedder) clampText(text string) string {
	if e.maxTokens <= 0 || estimateTextTokens(text) <= e.maxTokens {
		return text
	}
	return truncateToTokens(text, e.maxTokens-textOverhead)
}

// embedBatchResilient retries with smaller batches when the runtime reports an
// overflow despite the estimate (tokenizers may split text more aggressively than
// estimated).
func (e *HTTPEmbedder) embedBatchResilient(batch []string) ([][]float32, error) {
	vectors, err := e.embedBatch(batch)
	if err == nil {
		return vectors, nil
	}
	if !isContextSizeError(err) {
		return nil, err
	}
	if len(batch) > 1 {
		mid := len(batch) / 2
		first, err := e.embedBatchResilient(batch[:mid])
		if err != nil {
			return nil, err
		}
		second, err := e.embedBatchResilient(batch[mid:])
		if err != nil {
			return nil, err
		}
		return append(first, second...), nil
	}
	text := batch[0]
	for range 6 {
		next := truncateToTokens(text, estimateTextTokens(text)/2)
		if next == "" || next == text {
			break
		}
		text = next
		vectors, err = e.embedBatch([]string{text})
		if err == nil {
			return vectors, nil
		}
		if !isContextSizeError(err) {
			return nil, err
		}
	}
	return nil, err
}

// isContextSizeError matches llama.cpp's exceed_context_size_error response.
func isContextSizeError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "exceed_context_size") ||
		(strings.Contains(msg, "context size") && strings.Contains(msg, "exceed"))
}

const textOverhead = 4

// estimateTextTokens approximates the model tokenizer: CJK as one token per rune,
// other text as one token per three runes, plus per-input special tokens. The
// three-rune divisor is deliberately conservative for code.
func estimateTextTokens(text string) int {
	cjk, other := 0, 0
	for _, r := range text {
		if isCJK(r) {
			cjk++
		} else {
			other++
		}
	}
	return cjk + (other+2)/3 + textOverhead
}

func isCJK(r rune) bool {
	return (r >= 0x3400 && r <= 0x9fff) || (r >= 0xf900 && r <= 0xfaff)
}

// truncateToTokens cuts text at a rune boundary so it fits maxTokens.
func truncateToTokens(text string, maxTokens int) string {
	if maxTokens <= textOverhead {
		return ""
	}
	cjk, other := 0, 0
	for i, r := range text {
		if isCJK(r) {
			cjk++
		} else {
			other++
		}
		if cjk+(other+2)/3+textOverhead > maxTokens {
			return text[:i]
		}
	}
	return text
}

// contextTokenBudget leaves headroom for chat templates and tokenizer drift.
func contextTokenBudget(contextSize int) int {
	if contextSize <= 0 {
		return 0
	}
	budget := contextSize - contextSize/8
	if budget < 256 {
		budget = contextSize
	}
	return budget
}

type embeddingResponse struct {
	Data []struct {
		Embedding []float64 `json:"embedding"`
		Index     int       `json:"index"`
	} `json:"data"`
	Embeddings [][]float64 `json:"embeddings"`
	Embedding  []float64   `json:"embedding"`
}

func (e *HTTPEmbedder) embedBatch(batch []string) ([][]float32, error) {
	body, err := json.Marshal(map[string]any{"model": e.model, "input": batch})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequest(http.MethodPost, e.url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if e.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+e.apiKey)
	}
	res, err := e.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		detail, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		return nil, fmt.Errorf("embedding 请求失败（HTTP %d）%s", res.StatusCode, strings.TrimSpace(string(detail)))
	}
	var payload embeddingResponse
	if err := json.NewDecoder(res.Body).Decode(&payload); err != nil {
		return nil, err
	}
	var vectors [][]float64
	if len(payload.Data) > 0 {
		vectors = make([][]float64, len(payload.Data))
		for _, item := range payload.Data {
			idx := item.Index
			if idx < 0 || idx >= len(vectors) {
				idx = 0
			}
			vectors[idx] = item.Embedding
		}
	} else if len(payload.Embeddings) > 0 {
		vectors = payload.Embeddings
	} else if len(payload.Embedding) > 0 {
		vectors = [][]float64{payload.Embedding}
	} else {
		return nil, errors.New("无法解析 embedding 响应（缺少 data/embeddings 字段）")
	}
	if len(vectors) != len(batch) {
		return nil, fmt.Errorf("embedding 返回数量不匹配：期望 %d，实际 %d", len(batch), len(vectors))
	}
	out := make([][]float32, len(vectors))
	for i, vec := range vectors {
		if len(vec) == 0 {
			return nil, fmt.Errorf("第 %d 条 embedding 为空", i+1)
		}
		conv := make([]float32, len(vec))
		for j, v := range vec {
			conv[j] = float32(v)
		}
		out[i] = conv
	}
	return out, nil
}

func TestEmbedding(endpoint, modelID, apiKey string) model.EmbeddingTestResult {
	embedder := NewHTTPEmbedder(endpoint, modelID, 1, apiKey)
	if embedder == nil {
		return model.EmbeddingTestResult{OK: false, Message: "请先填写 endpoint 与 model"}
	}
	vectors, err := embedder.Embed([]string{"观照 embedding connectivity test"})
	if err != nil {
		return model.EmbeddingTestResult{OK: false, Message: err.Error()}
	}
	if len(vectors) == 0 {
		return model.EmbeddingTestResult{OK: false, Message: "端点未返回向量"}
	}
	return model.EmbeddingTestResult{OK: true, Dimensions: len(vectors[0]), Message: fmt.Sprintf("连接成功（%d 维）", len(vectors[0]))}
}
