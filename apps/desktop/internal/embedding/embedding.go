package embedding

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"dev.guanzhao.app/desktop/internal/model"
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
	model  string
	batch  int
	url    string
	apiKey string
	client *http.Client
}

// NewHTTPEmbedder creates a client; returns nil when endpoint or model is empty.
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
// system proxy, which may otherwise intercept 127.0.0.1 requests.
func NewLocalHTTPEmbedder(endpoint, model string, batchSize int) *HTTPEmbedder {
	embedder := NewHTTPEmbedder(endpoint, model, batchSize, "")
	if embedder == nil {
		return nil
	}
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
	for i := 0; i < len(texts); i += e.batch {
		end := i + e.batch
		if end > len(texts) {
			end = len(texts)
		}
		batch, err := e.embedBatch(texts[i:end])
		if err != nil {
			return nil, err
		}
		out = append(out, batch...)
	}
	return out, nil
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
