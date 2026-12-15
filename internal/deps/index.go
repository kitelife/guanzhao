package deps

import (
	"context"
	"crypto/sha1"
	"dev.guanzhao.app/internal/index"
	"dev.guanzhao.app/internal/model"
	"dev.guanzhao.app/internal/workspace"
	"encoding/hex"
	"path/filepath"
	"sync"
)

// IndexManager owns one lexical index per dependency source. The app runs it in
// build mode: indexes attach lazily (snapshot load + incremental mtime rebuild
// in the background, no watcher, no embeddings). The MCP subprocess runs it in
// snapshot mode: indexes open the app's snapshots read-only and never build.
type IndexManager struct {
	mu         sync.Mutex
	userData   string
	indexDir   string
	readonly   bool
	entries    map[string]*index.Index
	onProgress func(depPath string, progress model.IndexProgress)
}

// NewIndexManager creates the app-side manager (snapshots live under
// userData/index, keyed by the dependency root hash like project snapshots).
func NewIndexManager(userData string) *IndexManager {
	return &IndexManager{userData: userData, entries: map[string]*index.Index{}}
}

// NewSnapshotIndexManager creates the read-only manager for the MCP subprocess:
// indexes load from indexDir snapshots written by the app.
func NewSnapshotIndexManager(indexDir string) *IndexManager {
	return &IndexManager{indexDir: indexDir, readonly: true, entries: map[string]*index.Index{}}
}

// ReadOnly reports whether the manager only reads snapshots (MCP mode).
func (m *IndexManager) ReadOnly() bool { return m != nil && m.readonly }

// SetProgress registers a callback for dependency index build progress (nil
// disables). The callback receives the dependency root; snapshot mode never
// emits progress.
func (m *IndexManager) SetProgress(fn func(depPath string, progress model.IndexProgress)) {
	if m == nil {
		return
	}
	m.mu.Lock()
	m.onProgress = fn
	m.mu.Unlock()
}

// progressLocked builds the per-dependency progress callback (nil receiver and
// snapshot mode yield a no-op; the caller holds m.mu).
func (m *IndexManager) progressLocked(depPath string) func(model.IndexProgress) {
	if m == nil || m.readonly || m.onProgress == nil {
		return func(model.IndexProgress) {}
	}
	fn := m.onProgress
	return func(progress model.IndexProgress) {
		fn(depPath, progress)
	}
}

// IndexOf returns the index for a dependency root, creating it on first use
// (nil receiver or empty path → nil). Build mode attaches and rebuilds in the
// background; snapshot mode opens the app's snapshot when present.
func (m *IndexManager) IndexOf(depPath string) *index.Index {
	if m == nil || depPath == "" {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if idx, ok := m.entries[depPath]; ok {
		return idx
	}
	var idx *index.Index
	if m.readonly {
		idx = m.openSnapshotLocked(depPath)
	} else {
		ws := workspace.New()
		ws.SetRoot(depPath)
		idx = index.New(ws)
		idx.Attach(context.Background(), m.userData, m.progressLocked(depPath))
	}
	m.entries[depPath] = idx
	return idx
}

// StatsOf returns the stats of an already-created index entry (no side
// effects; false when the dependency has not been indexed yet).
func (m *IndexManager) StatsOf(depPath string) (model.IndexStats, bool) {
	if m == nil {
		return model.IndexStats{}, false
	}
	m.mu.Lock()
	idx, ok := m.entries[depPath]
	m.mu.Unlock()
	if !ok {
		return model.IndexStats{}, false
	}
	return idx.Stats(), true
}

// Warm attaches indexes for the given dependencies (first use pays the build
// cost; later searches hit the snapshot/incremental state).
func (m *IndexManager) Warm(depList []Dependency) {
	if m == nil {
		return
	}
	for _, dep := range depList {
		_ = m.IndexOf(dep.Path)
	}
}

// Rebuild forces a full rebuild of one dependency's index (settings button;
// snapshot mode never rebuilds).
func (m *IndexManager) Rebuild(depPath string) {
	if m == nil || m.readonly {
		return
	}
	idx := m.IndexOf(depPath)
	if idx == nil {
		return
	}
	m.mu.Lock()
	onProgress := m.progressLocked(depPath)
	m.mu.Unlock()
	idx.Rebuild(onProgress)
}

// Close persists and releases all dependency indexes.
func (m *IndexManager) Close() {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, idx := range m.entries {
		idx.Close()
	}
	m.entries = map[string]*index.Index{}
}

// openSnapshotLocked loads the app's snapshot for a dependency root (empty
// index when the snapshot is missing; the caller holds m.mu).
func (m *IndexManager) openSnapshotLocked(depPath string) *index.Index {
	sum := sha1.Sum([]byte(depPath))
	file := filepath.Join(m.indexDir, hex.EncodeToString(sum[:])[:16]+".json")
	ws := workspace.New()
	ws.SetRoot(depPath)
	return index.OpenSnapshot(ws, file)
}
