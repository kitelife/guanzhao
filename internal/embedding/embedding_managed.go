package embedding

import (
	"context"
	"fmt"
	"math"
	"sync"
	"time"

	"dev.guanzhao.app/desktop/internal/embedlocal"
)

// queryStartTimeout keeps a cold search from blocking on a large model download;
// when the sidecar is not ready in time the caller falls back to lexical search.
const queryStartTimeout = 2 * time.Second

// managedEmbedder adapts a supervised local llama-server to EmbeddingProvider.
// The server is started lazily on first use and stopped after idling.
type managedEmbedder struct {
	manager    *embedlocal.Manager
	batch      int
	queryInstr string

	mu     sync.Mutex
	url    string
	client *HTTPEmbedder
}

func NewManagedEmbedder(manager *embedlocal.Manager, batchSize int) *managedEmbedder {
	if batchSize <= 0 {
		batchSize = 32
	}
	return &managedEmbedder{
		manager:    manager,
		batch:      batchSize,
		queryInstr: manager.QueryInstruction(),
	}
}

func (m *managedEmbedder) Model() string  { return m.manager.ModelID() }
func (m *managedEmbedder) BatchSize() int { return m.batch }

// Embed encodes index documents; no instruction prefix.
func (m *managedEmbedder) Embed(texts []string) ([][]float32, error) {
	return m.embed(context.Background(), "", texts)
}

// EmbedQuery encodes a search query with the model's instruction prefix.
func (m *managedEmbedder) EmbedQuery(texts []string) ([][]float32, error) {
	ctx, cancel := context.WithTimeout(context.Background(), queryStartTimeout)
	defer cancel()
	return m.embed(ctx, m.queryInstr, texts)
}

func (m *managedEmbedder) embed(ctx context.Context, instruction string, texts []string) ([][]float32, error) {
	if len(texts) == 0 {
		return nil, nil
	}
	ready, release, err := m.manager.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	defer release()

	client := m.clientFor(ready)
	if client == nil {
		return nil, fmt.Errorf("本地 embedding 端点无效")
	}
	input := texts
	if instruction != "" {
		input = make([]string, len(texts))
		prefix := "Instruct: " + instruction + "\nQuery: "
		for i, text := range texts {
			input[i] = prefix + text
		}
	}
	vectors, err := client.Embed(input)
	if err != nil {
		// The sidecar may have died; the next call restarts it.
		m.manager.Invalidate()
		return nil, err
	}
	if len(vectors) != len(texts) {
		return nil, fmt.Errorf("embedding 返回数量不匹配：期望 %d，实际 %d", len(texts), len(vectors))
	}
	out := make([][]float32, len(vectors))
	for i, vector := range vectors {
		if len(vector) == 0 {
			return nil, fmt.Errorf("第 %d 条 embedding 为空", i+1)
		}
		out[i] = truncateNormalize(vector, ready.Dims)
	}
	return out, nil
}

func (m *managedEmbedder) clientFor(ready embedlocal.Ready) *HTTPEmbedder {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.client != nil && m.url == ready.BaseURL {
		return m.client
	}
	m.url = ready.BaseURL
	m.client = NewLocalHTTPEmbedder(ready.BaseURL, ready.Model, m.batch, ready.ContextSize)
	return m.client
}

// truncateNormalize applies Matryoshka truncation and L2 normalization so all
// vectors carrying the same model@dims identity are comparable.
func truncateNormalize(vector []float32, dims int) []float32 {
	if dims > 0 && len(vector) > dims {
		vector = vector[:dims]
	}
	out := make([]float32, len(vector))
	var sum float64
	for _, value := range vector {
		sum += float64(value) * float64(value)
	}
	if sum == 0 {
		copy(out, vector)
		return out
	}
	norm := float32(math.Sqrt(sum))
	for i, value := range vector {
		out[i] = value / norm
	}
	return out
}
