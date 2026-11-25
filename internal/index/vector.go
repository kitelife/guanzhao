package index

import (
	"dev.guanzhao.app/desktop/internal/embedding"
	"dev.guanzhao.app/desktop/internal/model"
	"encoding/binary"
	"math"
	"sort"
	"unicode/utf8"
)

const (
	maxVectorChunks = 50_000
	maxVectorFloats = 16_000_000
	maxEmbedChars   = 8000
)

type vectorCache struct {
	model     string
	ids       []int64
	data      []float32
	norms     []float32
	dim       int
	count     int
	truncated bool
}

func (x *Index) buildVectors(gen int, onProgress func(model.IndexProgress)) {
	x.mu.Lock()
	provider := x.embedder
	if provider == nil {
		x.mu.Unlock()
		return
	}
	modelID := provider.Model()
	pending := make([]int64, 0, 256)
	for id, chunk := range x.chunks {
		if len(chunk.Embedding) == 0 || chunk.EmbeddingModel != modelID {
			pending = append(pending, id)
		}
	}
	total := len(pending)
	if total == 0 {
		x.mu.Unlock()
		return
	}
	sort.Slice(pending, func(i, j int) bool { return pending[i] < pending[j] })
	batchSize := provider.BatchSize()
	if batchSize <= 0 {
		batchSize = 32
	}
	x.buildingVectors = true
	x.mu.Unlock()

	defer func() {
		x.mu.Lock()
		if gen == x.gen {
			x.buildingVectors = false
			x.saveLocked()
		}
		x.mu.Unlock()
	}()

	done := 0
	for start := 0; start < len(pending); start += batchSize {
		end := start + batchSize
		if end > len(pending) {
			end = len(pending)
		}
		ids := pending[start:end]
		x.mu.RLock()
		texts := make([]string, 0, len(ids))
		lastPath := ""
		for _, id := range ids {
			chunk := x.chunks[id]
			if chunk == nil {
				texts = append(texts, "(empty)")
				continue
			}
			text := chunk.Name + "\n" + chunk.Signature + "\n" + chunk.Content
			texts = append(texts, clampEmbedText(text))
			lastPath = chunk.Path
		}
		x.mu.RUnlock()
		vectors, err := provider.Embed(texts)
		if err != nil {
			if onProgress != nil {
				onProgress(model.IndexProgress{Phase: "vector", Error: err.Error()})
			}
			return
		}
		if len(vectors) != len(ids) {
			if onProgress != nil {
				onProgress(model.IndexProgress{Phase: "vector", Error: "embedding 返回数量不匹配"})
			}
			return
		}
		x.mu.Lock()
		if gen != x.gen {
			x.mu.Unlock()
			return
		}
		for i, id := range ids {
			chunk := x.chunks[id]
			if chunk == nil || len(vectors[i]) == 0 {
				continue
			}
			chunk.Embedding = float32ToBytes(vectors[i])
			chunk.EmbeddingModel = modelID
		}
		x.vectors = nil
		x.mu.Unlock()
		done += len(ids)
		if onProgress != nil {
			onProgress(model.IndexProgress{Done: done, Total: total, Current: lastPath, Phase: "vector"})
		}
	}
	x.mu.Lock()
	x.vectors = nil
	x.mu.Unlock()
}

func (x *Index) ClearVectors() {
	x.mu.Lock()
	for _, chunk := range x.chunks {
		chunk.Embedding = nil
		chunk.EmbeddingModel = ""
	}
	x.vectors = nil
	x.saveLocked()
	x.mu.Unlock()
}

func (x *Index) scheduleVectors() {
	x.mu.RLock()
	provider := x.embedder
	gen := x.gen
	x.mu.RUnlock()
	if provider == nil {
		return
	}
	go x.buildVectors(gen, nil)
}

// SearchAsync is semantics-enhanced retrieval: query vector plus in-memory cosine,
// fused with lexical results via RRF.
func (x *Index) SearchAsync(query string, k int) []SearchHit {
	if k <= 0 {
		k = 8
	}
	x.mu.RLock()
	provider := x.embedder
	x.mu.RUnlock()
	if provider == nil {
		return x.Search(query, k)
	}
	text := clampEmbedText(query)
	var vectors [][]float32
	var err error
	if queryProvider, ok := provider.(embedding.QueryEmbeddingProvider); ok {
		vectors, err = queryProvider.EmbedQuery([]string{text})
	} else {
		vectors, err = provider.Embed([]string{text})
	}
	if err != nil || len(vectors) == 0 || len(vectors[0]) == 0 {
		return x.Search(query, k)
	}
	vectorHits := x.vectorHits(provider.Model(), vectors[0], 30)
	if len(vectorHits) == 0 {
		return x.Search(query, k)
	}
	return fuseHits(x.Search(query, 30), vectorHits, k)
}

func (x *Index) vectorHits(model string, query []float32, limit int) []SearchHit {
	cache := x.loadVectorCache(model)
	if cache == nil || cache.dim != len(query) {
		return nil
	}
	var queryNorm float64
	for _, v := range query {
		queryNorm += float64(v) * float64(v)
	}
	queryNorm = math.Sqrt(queryNorm)
	if queryNorm == 0 {
		return nil
	}
	type scored struct {
		index int
		score float64
	}
	list := make([]scored, 0, cache.count)
	dim := cache.dim
	for i := 0; i < cache.count; i++ {
		base := i * dim
		var dot float64
		for d := 0; d < dim; d++ {
			dot += float64(cache.data[base+d]) * float64(query[d])
		}
		norm := float64(cache.norms[i])
		if norm == 0 {
			norm = 1
		}
		score := dot / (queryNorm * norm)
		if score > 0 {
			list = append(list, scored{index: i, score: score})
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].score > list[j].score })
	if len(list) > limit {
		list = list[:limit]
	}
	x.mu.RLock()
	defer x.mu.RUnlock()
	hits := make([]SearchHit, 0, len(list))
	for _, item := range list {
		if hit := x.hitLocked(cache.ids[item.index], nil, item.score, "vector"); hit != nil {
			hits = append(hits, *hit)
		}
	}
	return hits
}

func (x *Index) loadVectorCache(model string) *vectorCache {
	x.mu.RLock()
	if x.vectors != nil && x.vectors.model == model {
		cache := x.vectors
		x.mu.RUnlock()
		return cache
	}
	rows := make([]struct {
		id        int64
		embedding []byte
	}, 0, 1024)
	for id, chunk := range x.chunks {
		if len(chunk.Embedding) == 0 || chunk.EmbeddingModel != model {
			continue
		}
		rows = append(rows, struct {
			id        int64
			embedding []byte
		}{id, chunk.Embedding})
	}
	x.mu.RUnlock()
	sort.Slice(rows, func(i, j int) bool { return rows[i].id > rows[j].id })
	truncated := len(rows) > maxVectorChunks
	if truncated {
		rows = rows[:maxVectorChunks]
	}
	dim := 0
	count := 0
	for _, row := range rows {
		d := len(row.embedding) / 4
		if d == 0 {
			continue
		}
		if dim == 0 {
			dim = d
		}
		if d != dim {
			continue
		}
		if (count+1)*dim > maxVectorFloats {
			truncated = true
			break
		}
		count++
	}
	if count == 0 {
		return nil
	}
	cache := &vectorCache{
		model: model, dim: dim, count: count, truncated: truncated,
		ids: make([]int64, 0, count), data: make([]float32, 0, count*dim), norms: make([]float32, 0, count),
	}
	for _, row := range rows {
		if len(cache.ids) >= count {
			break
		}
		d := len(row.embedding) / 4
		if d != dim {
			continue
		}
		cache.ids = append(cache.ids, row.id)
		start := len(cache.data)
		cache.data = append(cache.data, make([]float32, dim)...)
		var sum float64
		for i := 0; i < dim; i++ {
			v := math.Float32frombits(binary.LittleEndian.Uint32(row.embedding[i*4:]))
			cache.data[start+i] = v
			sum += float64(v) * float64(v)
		}
		cache.norms = append(cache.norms, float32(math.Sqrt(sum)))
	}
	x.mu.Lock()
	x.vectors = cache
	x.mu.Unlock()
	return cache
}

// clampEmbedText caps one embedding input by bytes without splitting a rune.
func clampEmbedText(text string) string {
	if len(text) <= maxEmbedChars {
		return text
	}
	cut := maxEmbedChars
	for cut > 0 && !utf8.RuneStart(text[cut]) {
		cut--
	}
	return text[:cut]
}

func float32ToBytes(vec []float32) []byte {
	out := make([]byte, len(vec)*4)
	for i, v := range vec {
		binary.LittleEndian.PutUint32(out[i*4:], math.Float32bits(v))
	}
	return out
}

func fuseHits(lexical, vector []SearchHit, k int) []SearchHit {
	type merged struct {
		hit       SearchHit
		score     float64
		inLexical bool
		inVector  bool
	}
	byID := map[int64]*merged{}
	for rank, hit := range lexical {
		byID[hit.ChunkID] = &merged{hit: hit, score: 1.0 / float64(60+rank), inLexical: true}
	}
	for rank, hit := range vector {
		entry := byID[hit.ChunkID]
		if entry != nil {
			entry.score += 1.2 / float64(60+rank)
			entry.inVector = true
			continue
		}
		byID[hit.ChunkID] = &merged{hit: hit, score: 1.2 / float64(60+rank), inVector: true}
	}
	list := make([]*merged, 0, len(byID))
	for _, entry := range byID {
		list = append(list, entry)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].score > list[j].score })
	if len(list) > k {
		list = list[:k]
	}
	out := make([]SearchHit, 0, len(list))
	for _, entry := range list {
		hit := entry.hit
		hit.Score = entry.score
		if entry.inLexical && entry.inVector {
			hit.Source = "hybrid"
		}
		out = append(out, hit)
	}
	return out
}
