package index

import (
	"context"
	"crypto/sha1"
	"dev.guanzhao.app/internal/embedding"
	"dev.guanzhao.app/internal/model"
	"dev.guanzhao.app/internal/symbols"
	"dev.guanzhao.app/internal/workspace"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	maxChunkLines   = 800
	maxIndexBytes   = 2 * 1024 * 1024
	changeDebounce  = 400 * time.Millisecond
	snapshotVersion = 2
)

type indexFile struct {
	Language string `json:"language"`
	Mtime    int64  `json:"mtime"`
	Size     int64  `json:"size"`
}

type Symbol struct {
	ID        string `json:"id"`
	Path      string `json:"path"`
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	Signature string `json:"signature"`
	StartLine int    `json:"startLine"`
	EndLine   int    `json:"endLine"`
	ParentID  string `json:"parentId,omitempty"`
}

type indexChunk struct {
	ID             int64  `json:"id"`
	Path           string `json:"path"`
	SymbolID       string `json:"symbolId,omitempty"`
	Name           string `json:"name,omitempty"`
	Signature      string `json:"signature,omitempty"`
	StartLine      int    `json:"startLine"`
	EndLine        int    `json:"endLine"`
	Content        string `json:"content"`
	TokenEst       int    `json:"tokenEst"`
	Embedding      []byte `json:"embedding,omitempty"`
	EmbeddingModel string `json:"embeddingModel,omitempty"`
}

type indexSnapshot struct {
	Version int                  `json:"version"`
	Files   map[string]indexFile `json:"files"`
	Symbols []Symbol             `json:"symbols"`
	Chunks  []indexChunk         `json:"chunks"`
}

type SearchHit struct {
	ChunkID   int64   `json:"chunkId"`
	Path      string  `json:"path"`
	Name      string  `json:"name,omitempty"`
	Signature string  `json:"signature,omitempty"`
	StartLine int     `json:"startLine"`
	EndLine   int     `json:"endLine"`
	Snippet   string  `json:"snippet"`
	Score     float64 `json:"score"`
	Source    string  `json:"source"`
}

// Index is the service for the symbol table, code chunks, inverted retrieval, and vector
// retrieval.
type Index struct {
	mu   sync.RWMutex
	ws   *workspace.Workspace
	path string

	files   map[string]indexFile
	symbols map[string]Symbol
	chunks  map[int64]*indexChunk
	nextID  int64

	inv         map[string]map[int64]int
	docLen      map[int64]int
	totalTokens int64
	names       map[string]map[int64]bool

	revision        int
	building        bool
	buildingVectors bool

	vectors  *vectorCache
	embedder embedding.EmbeddingProvider

	onProgress func(model.IndexProgress)
	cancel     context.CancelFunc
	gen        int

	changeTimer *time.Timer
	saveTimer   *time.Timer
	pending     map[string]bool
}

// New creates the index service; Attach is called each time a workspace is opened.
func New(ws *workspace.Workspace) *Index {
	return &Index{
		ws:      ws,
		files:   map[string]indexFile{},
		symbols: map[string]Symbol{},
		chunks:  map[int64]*indexChunk{},
		inv:     map[string]map[int64]int{},
		docLen:  map[int64]int{},
		names:   map[string]map[int64]bool{},
		pending: map[string]bool{},
	}
}

// OpenSnapshot loads an index from a snapshot file written by another process
// (the MCP server reads the app's snapshot without rebuilding it).
func OpenSnapshot(ws *workspace.Workspace, path string) *Index {
	x := New(ws)
	x.path = path
	x.mu.Lock()
	x.loadSnapshotLocked()
	x.mu.Unlock()
	return x
}

// WriteSnapshot persists the current index to path (used by the app and by tests).
func (x *Index) WriteSnapshot(path string) {
	x.mu.Lock()
	defer x.mu.Unlock()
	x.path = path
	x.saveLocked()
}

// SetEmbedder hot-swaps the embedder implementation (no index rebuild needed after
// changing settings).
func (x *Index) SetEmbedder(p embedding.EmbeddingProvider) {
	x.mu.Lock()
	x.embedder = p
	x.vectors = nil
	x.mu.Unlock()
}

// Attach opens a workspace: load snapshot -> full build -> background vector backfill.
func (x *Index) Attach(ctx context.Context, userData string, onProgress func(model.IndexProgress)) {
	x.Close()
	root := x.ws.Root()
	if root == "" {
		return
	}
	sum := sha1.Sum([]byte(root))
	path := ""
	if userData != "" {
		dir := filepath.Join(userData, "index")
		_ = os.MkdirAll(dir, 0o755)
		path = filepath.Join(dir, hex.EncodeToString(sum[:])[:16]+".json")
	}
	buildCtx, cancel := context.WithCancel(ctx)
	x.mu.Lock()
	x.path = path
	x.loadSnapshotLocked()
	x.building = true
	x.revision++
	x.onProgress = onProgress
	x.cancel = cancel
	gen := x.gen
	x.mu.Unlock()

	go func() {
		x.runBuild(buildCtx, gen, onProgress)
	}()
}

func (x *Index) runBuild(ctx context.Context, gen int, onProgress func(model.IndexProgress)) {
	files, err := x.ws.ListSourceFiles(50_000)
	if err != nil {
		x.mu.Lock()
		current := gen == x.gen
		if current {
			x.building = false
			if len(x.pending) > 0 {
				x.armChangeTimerLocked()
			}
		}
		x.mu.Unlock()
		if current {
			onProgress(model.IndexProgress{Error: err.Error()})
		}
		return
	}
	known := map[string]indexFile{}
	x.mu.RLock()
	for path, f := range x.files {
		known[path] = f
	}
	x.mu.RUnlock()

	done, skipped, failed := 0, 0, 0
	for _, f := range files {
		if ctx.Err() != nil {
			return
		}
		prev, ok := known[f.Path]
		if ok && prev.Mtime == f.Mtime && prev.Size == f.Size {
			skipped++
		} else if err := x.rebuildFileGen(f.Path, f.Mtime, f.Size, gen); err != nil {
			failed++
		}
		done++
		if done%20 == 0 {
			onProgress(model.IndexProgress{Done: done, Total: len(files), Current: f.Path, Skipped: skipped, Phase: "lexical"})
		}
	}
	present := map[string]bool{}
	for _, f := range files {
		present[f.Path] = true
	}
	removed := 0
	for path := range known {
		if !present[path] {
			if x.removeFileGen(path, gen) {
				removed++
			}
		}
	}
	x.mu.Lock()
	current := gen == x.gen
	if current {
		x.building = false
		// Changes that arrived during the build were held back; apply them now.
		if len(x.pending) > 0 {
			x.armChangeTimerLocked()
		}
		x.saveLocked()
	}
	x.mu.Unlock()
	if !current {
		return
	}
	currentLabel := ""
	if removed > 0 || failed > 0 {
		currentLabel = "已清理 " + itoa(removed) + " 个失效文件，跳过 " + itoa(failed) + " 个失败文件"
	}
	onProgress(model.IndexProgress{Done: done, Total: len(files), Current: currentLabel, Skipped: skipped, Phase: "lexical"})
	x.buildVectors(gen, onProgress)
}

// RebuildFile rebuilds a single file's symbols and chunks (current generation).
func (x *Index) RebuildFile(relPath string, mtime, size int64) error {
	x.mu.RLock()
	gen := x.gen
	x.mu.RUnlock()
	return x.rebuildFileGen(relPath, mtime, size, gen)
}

func (x *Index) rebuildFileGen(relPath string, mtime, size int64, gen int) error {
	entry := symbols.LanguageByPath(relPath)
	if entry == nil {
		x.removeFileGen(relPath, gen)
		return nil
	}
	if size > maxIndexBytes {
		x.removeFileGen(relPath, gen)
		return nil
	}
	doc, err := x.ws.ReadFile(relPath)
	if err != nil {
		x.removeFileGen(relPath, gen)
		return err
	}
	text := doc.Text
	if size == 0 {
		size = int64(len(text))
	}
	if mtime == 0 {
		if meta := x.ws.FileMeta(relPath); meta.Exists {
			mtime = meta.Mtime
		}
	}
	lines := strings.Split(text, "\n")
	symbols := symbols.ExtractSymbols(relPath, text, entry.ID)
	flat := flattenSymbols(symbols)

	x.mu.Lock()
	defer x.mu.Unlock()
	if gen != x.gen {
		return nil
	}
	x.removeFileLocked(relPath)
	for _, s := range flat {
		x.symbols[s.ID] = Symbol{
			ID: s.ID, Path: relPath, Kind: s.Kind, Name: s.Name, Signature: s.Signature,
			StartLine: s.FullRange.Start.Line, EndLine: s.FullRange.End.Line, ParentID: s.ParentID,
		}
		content := sliceLines(lines, s.FullRange.Start.Line, s.FullRange.End.Line)
		x.addChunkLocked(relPath, s.ID, s.Name, s.Signature, s.FullRange.Start.Line, s.FullRange.End.Line, content)
	}
	if len(flat) == 0 {
		if len(lines) <= maxChunkLines {
			x.addChunkLocked(relPath, relPath+"#file", relPath, relPath, 0, len(lines)-1, text)
		} else {
			for start := 0; start < len(lines); start += maxChunkLines {
				end := start + maxChunkLines - 1
				if end >= len(lines) {
					end = len(lines) - 1
				}
				x.addChunkLocked(relPath, relPath+"#file", relPath, relPath, start, end, sliceLines(lines, start, end))
			}
		}
	}
	x.files[relPath] = indexFile{Language: entry.ID, Mtime: mtime, Size: size}
	x.revision++
	return nil
}

type flatSymbol struct {
	model.SymbolNode
	ParentID string
}

func flattenSymbols(nodes []model.SymbolNode) []flatSymbol {
	out := []flatSymbol{}
	var walk func(list []model.SymbolNode, parent string)
	walk = func(list []model.SymbolNode, parent string) {
		for _, n := range list {
			out = append(out, flatSymbol{SymbolNode: n, ParentID: parent})
			walk(n.Children, n.ID)
		}
	}
	walk(nodes, "")
	return out
}

func sliceLines(lines []string, start, end int) string {
	if start < 0 {
		start = 0
	}
	if end >= len(lines) {
		end = len(lines) - 1
	}
	if end < start {
		return ""
	}
	return strings.Join(lines[start:end+1], "\n")
}

func (x *Index) addChunkLocked(relPath, symbolID, name, signature string, start, end int, content string) {
	x.nextID++
	id := x.nextID
	chunk := &indexChunk{
		ID: id, Path: relPath, SymbolID: symbolID, Name: name, Signature: signature,
		StartLine: start, EndLine: end, Content: content, TokenEst: EstimateTokens(content),
	}
	x.chunks[id] = chunk
	x.indexTokensLocked(chunk)
}

func (x *Index) indexTokensLocked(chunk *indexChunk) {
	tokens := append(segmentTokens(chunk.Content), segmentTokens(chunk.Name)...)
	tokens = append(tokens, segmentTokens(chunk.Signature)...)
	for _, token := range tokens {
		x.bumpLocked(token, chunk.ID, 1)
	}
	// Name and signature boost: symbol-name hits rank before body hits
	for _, token := range segmentTokens(chunk.Name) {
		x.bumpLocked(token, chunk.ID, 3)
	}
	for _, token := range segmentTokens(chunk.Signature) {
		x.bumpLocked(token, chunk.ID, 1)
	}
	length := len(tokens)
	x.docLen[chunk.ID] = length
	x.totalTokens += int64(length)
	if chunk.Name != "" {
		lower := strings.ToLower(chunk.Name)
		if x.names[lower] == nil {
			x.names[lower] = map[int64]bool{}
		}
		x.names[lower][chunk.ID] = true
	}
}

func (x *Index) bumpLocked(token string, id int64, weight int) {
	if token == "" {
		return
	}
	bucket := x.inv[token]
	if bucket == nil {
		bucket = map[int64]int{}
		x.inv[token] = bucket
	}
	bucket[id] += weight
}

// removeFileGen removes a file only when its build generation is still current, so a
// flush or build that lost the race with a project switch cannot mutate the new index.
func (x *Index) removeFileGen(relPath string, gen int) bool {
	x.mu.Lock()
	defer x.mu.Unlock()
	if gen != x.gen {
		return false
	}
	x.removeFileLocked(relPath)
	x.revision++
	return true
}

func (x *Index) removeFileLocked(relPath string) {
	delete(x.files, relPath)
	for id, symbol := range x.symbols {
		if symbol.Path == relPath {
			delete(x.symbols, id)
		}
	}
	for id, chunk := range x.chunks {
		if chunk.Path != relPath {
			continue
		}
		x.dropChunkLocked(id, chunk)
	}
}

func (x *Index) dropChunkLocked(id int64, chunk *indexChunk) {
	tokens := append(segmentTokens(chunk.Content), segmentTokens(chunk.Name)...)
	tokens = append(tokens, segmentTokens(chunk.Signature)...)
	for _, token := range tokens {
		if bucket := x.inv[token]; bucket != nil {
			delete(bucket, id)
			if len(bucket) == 0 {
				delete(x.inv, token)
			}
		}
	}
	if chunk.Name != "" {
		lower := strings.ToLower(chunk.Name)
		if bucket := x.names[lower]; bucket != nil {
			delete(bucket, id)
			if len(bucket) == 0 {
				delete(x.names, lower)
			}
		}
	}
	x.totalTokens -= int64(x.docLen[id])
	delete(x.docLen, id)
	delete(x.chunks, id)
}

// NotifyChanged feeds external file events into the incremental rebuild queue. Changes
// that arrive while the initial build is running stay queued until it finishes.
func (x *Index) NotifyChanged(paths []string) {
	x.mu.Lock()
	if x.onProgress == nil {
		// No workspace is attached (initial state or after shutdown).
		x.mu.Unlock()
		return
	}
	if x.pending == nil {
		x.pending = map[string]bool{}
	}
	for _, relPath := range paths {
		if relPath != "" && symbols.LanguageByPath(relPath) != nil {
			x.pending[relPath] = true
		}
	}
	if len(x.pending) > 0 {
		x.armChangeTimerLocked()
	}
	x.mu.Unlock()
}

func (x *Index) armChangeTimerLocked() {
	if x.changeTimer != nil {
		x.changeTimer.Stop()
	}
	x.changeTimer = time.AfterFunc(changeDebounce, x.flushChanges)
}

// flushChanges coalesces multiple file events in a short window (editor saves and
// git checkout often fire in bursts).
func (x *Index) flushChanges() {
	x.mu.Lock()
	if x.building {
		x.mu.Unlock()
		return
	}
	onProgress := x.onProgress
	if onProgress == nil {
		x.mu.Unlock()
		return
	}
	gen := x.gen
	paths := make([]string, 0, len(x.pending))
	for path := range x.pending {
		paths = append(paths, path)
	}
	x.pending = map[string]bool{}
	x.mu.Unlock()
	updated := 0
	for _, relPath := range paths {
		meta := x.ws.FileMeta(relPath)
		if !meta.Exists || symbols.LanguageByPath(relPath) == nil {
			if x.removeFileGen(relPath, gen) {
				updated++
			}
			continue
		}
		if err := x.rebuildFileGen(relPath, meta.Mtime, meta.Size, gen); err != nil {
			continue
		}
		updated++
	}
	if updated == 0 {
		return
	}
	x.mu.Lock()
	if gen != x.gen {
		x.mu.Unlock()
		return
	}
	x.scheduleSaveLocked()
	x.mu.Unlock()
	onProgress(model.IndexProgress{Done: updated, Total: updated, Current: "已增量更新 " + itoa(updated) + " 个文件", Phase: "lexical"})
	x.scheduleVectors()
}

func (x *Index) scheduleSaveLocked() {
	if x.saveTimer != nil {
		x.saveTimer.Stop()
	}
	gen := x.gen
	x.saveTimer = time.AfterFunc(3*time.Second, func() {
		x.mu.Lock()
		// A project switch invalidates a pending snapshot of the previous index.
		if gen == x.gen {
			x.saveLocked()
		}
		x.mu.Unlock()
	})
}

func (x *Index) loadSnapshotLocked() {
	x.files = map[string]indexFile{}
	x.symbols = map[string]Symbol{}
	x.chunks = map[int64]*indexChunk{}
	x.inv = map[string]map[int64]int{}
	x.docLen = map[int64]int{}
	x.names = map[string]map[int64]bool{}
	x.totalTokens = 0
	x.nextID = 0
	if x.path == "" {
		return
	}
	data, err := os.ReadFile(x.path)
	if err != nil {
		return
	}
	var snap indexSnapshot
	if json.Unmarshal(data, &snap) != nil || snap.Version != snapshotVersion {
		return
	}
	x.files = snap.Files
	for _, s := range snap.Symbols {
		x.symbols[s.ID] = s
	}
	for i := range snap.Chunks {
		chunk := snap.Chunks[i]
		x.chunks[chunk.ID] = &chunk
		if chunk.ID > x.nextID {
			x.nextID = chunk.ID
		}
		x.indexTokensLocked(&chunk)
	}
}

func (x *Index) saveLocked() {
	if x.path == "" {
		return
	}
	snap := indexSnapshot{Version: snapshotVersion, Files: x.files}
	symbols := make([]Symbol, 0, len(x.symbols))
	for _, s := range x.symbols {
		symbols = append(symbols, s)
	}
	sort.Slice(symbols, func(i, j int) bool {
		if symbols[i].Path != symbols[j].Path {
			return symbols[i].Path < symbols[j].Path
		}
		return symbols[i].StartLine < symbols[j].StartLine
	})
	snap.Symbols = symbols
	chunks := make([]indexChunk, 0, len(x.chunks))
	for _, c := range x.chunks {
		chunks = append(chunks, *c)
	}
	sort.Slice(chunks, func(i, j int) bool { return chunks[i].ID < chunks[j].ID })
	snap.Chunks = chunks
	data, err := json.Marshal(snap)
	if err != nil {
		return
	}
	tmp := x.path + ".tmp"
	if os.WriteFile(tmp, data, 0o644) == nil {
		_ = os.Rename(tmp, x.path)
	}
}

func (x *Index) Stats() model.IndexStats {
	x.mu.RLock()
	defer x.mu.RUnlock()
	stats := model.IndexStats{Files: len(x.files), Symbols: len(x.symbols), Chunks: len(x.chunks), Building: x.building, BuildingVectors: x.buildingVectors}
	for _, c := range x.chunks {
		if len(c.Embedding) > 0 {
			stats.Vectors++
		}
	}
	return stats
}

// RebuildVectors handles missing or model-mismatched vectors (settings "Rebuild vector
// index").
func (x *Index) RebuildVectors(onProgress func(model.IndexProgress)) {
	x.mu.RLock()
	gen := x.gen
	x.mu.RUnlock()
	x.buildVectors(gen, onProgress)
}

// Rebuild performs a full rebuild (settings "Rebuild index").
func (x *Index) Rebuild(onProgress func(model.IndexProgress)) {
	x.mu.Lock()
	x.files = map[string]indexFile{}
	x.symbols = map[string]Symbol{}
	x.chunks = map[int64]*indexChunk{}
	x.inv = map[string]map[int64]int{}
	x.docLen = map[int64]int{}
	x.names = map[string]map[int64]bool{}
	x.totalTokens = 0
	x.nextID = 0
	x.building = true
	gen := x.gen
	x.mu.Unlock()
	x.runBuild(context.Background(), gen, onProgress)
}

// Close stops building and persists to disk.
func (x *Index) Close() {
	x.mu.Lock()
	x.gen++
	if x.cancel != nil {
		x.cancel()
		x.cancel = nil
	}
	if x.changeTimer != nil {
		x.changeTimer.Stop()
		x.changeTimer = nil
	}
	if x.saveTimer != nil {
		x.saveTimer.Stop()
		x.saveTimer = nil
	}
	x.onProgress = nil
	x.saveLocked()
	x.building = false
	x.buildingVectors = false
	x.vectors = nil
	x.pending = map[string]bool{}
	x.mu.Unlock()
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	digits := []byte{}
	for n > 0 {
		digits = append([]byte{byte('0' + n%10)}, digits...)
		n /= 10
	}
	return string(digits)
}
