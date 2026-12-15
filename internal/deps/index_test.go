package deps

import (
	"crypto/sha1"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"dev.guanzhao.app/internal/model"
)

func writeDepSource(t *testing.T, depRoot string) {
	t.Helper()
	if err := os.MkdirAll(depRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	text := "package lib\n\nfunc Hello() string {\n\treturn \"hi\"\n}\n"
	if err := os.WriteFile(filepath.Join(depRoot, "lib.go"), []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func waitIndexed(t *testing.T, m *IndexManager, depRoot string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		if stats, ok := m.StatsOf(depRoot); ok && !stats.Building && stats.Chunks > 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("dependency index build timed out")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestIndexManagerBuildsLazilyAndPersists(t *testing.T) {
	dir := t.TempDir()
	depRoot := filepath.Join(dir, "lib")
	writeDepSource(t, depRoot)
	userData := t.TempDir()

	m := NewIndexManager(userData)
	if _, ok := m.StatsOf(depRoot); ok {
		t.Fatal("unaccessed dependency should have no index entry")
	}
	idx := m.IndexOf(depRoot)
	if idx == nil {
		t.Fatal("IndexOf returned nil")
	}
	waitIndexed(t, m, depRoot)

	// The snapshot lands next to project snapshots, keyed by the dep root hash.
	sum := sha1.Sum([]byte(depRoot))
	snapshot := filepath.Join(userData, "index", hex.EncodeToString(sum[:])[:16]+".json")
	if _, err := os.Stat(snapshot); err != nil {
		t.Fatalf("dep snapshot missing: %v", err)
	}
	// Repeated access returns the same instance.
	if again := m.IndexOf(depRoot); again != idx {
		t.Fatal("IndexOf should reuse the entry")
	}
	hits := idx.Search("Hello", 4)
	if len(hits) == 0 || !strings.Contains(hits[0].Path, "lib.go") {
		t.Fatalf("dep search hits: %+v", hits)
	}
	m.Close()

	// A fresh manager loads the snapshot synchronously (chunks before the build ends).
	next := NewIndexManager(userData)
	reloaded := next.IndexOf(depRoot)
	if reloaded.Stats().Chunks == 0 {
		t.Fatal("snapshot was not reloaded")
	}
	next.Close()
}

func TestIndexManagerWarmAndRebuild(t *testing.T) {
	dir := t.TempDir()
	depRoot := filepath.Join(dir, "lib")
	writeDepSource(t, depRoot)
	m := NewIndexManager(t.TempDir())

	m.Warm([]Dependency{{Name: "lib", Path: depRoot}})
	waitIndexed(t, m, depRoot)

	// Rebuild picks up new files.
	if err := os.WriteFile(filepath.Join(depRoot, "extra.go"),
		[]byte("package lib\n\nfunc Extra() int {\n\treturn 1\n}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m.Rebuild(depRoot)
	waitIndexed(t, m, depRoot)
	stats, _ := m.StatsOf(depRoot)
	if stats.Chunks < 2 {
		t.Fatalf("rebuild missed the new file: %+v", stats)
	}
	m.Close()
}

func TestSnapshotManagerReadsAppSnapshots(t *testing.T) {
	dir := t.TempDir()
	depRoot := filepath.Join(dir, "lib")
	writeDepSource(t, depRoot)
	userData := t.TempDir()

	builder := NewIndexManager(userData)
	builder.Warm([]Dependency{{Name: "lib", Path: depRoot, Scope: "global"}})
	waitIndexed(t, builder, depRoot)
	builder.Close()

	ro := NewSnapshotIndexManager(filepath.Join(userData, "index"))
	if !ro.ReadOnly() {
		t.Fatal("snapshot manager should be read-only")
	}
	idx := ro.IndexOf(depRoot)
	if idx.Stats().Chunks == 0 {
		t.Fatal("snapshot manager did not load the app's snapshot")
	}
	if hits := idx.Search("Hello", 4); len(hits) == 0 {
		t.Fatalf("snapshot search hits: %+v", hits)
	}
	// Rebuild is a no-op in read-only mode.
	ro.Rebuild(depRoot)
	if stats, _ := ro.StatsOf(depRoot); stats.Building {
		t.Fatal("read-only manager must not rebuild")
	}
	// A dependency without a snapshot yields an empty index (not nil).
	other := filepath.Join(dir, "other")
	if err := os.MkdirAll(other, 0o755); err != nil {
		t.Fatal(err)
	}
	if empty := ro.IndexOf(other); empty == nil || empty.Stats().Chunks != 0 {
		t.Fatal("missing snapshot should give an empty index")
	}
	ro.Close()
}

func TestNilManagerIsSafe(t *testing.T) {
	var m *IndexManager
	if m.IndexOf("/x") != nil {
		t.Fatal("nil manager IndexOf should be nil")
	}
	if _, ok := m.StatsOf("/x"); ok {
		t.Fatal("nil manager StatsOf should be false")
	}
	if m.ReadOnly() {
		t.Fatal("nil manager should not be read-only")
	}
	m.Warm([]Dependency{{Name: "x", Path: "/x"}})
	m.Rebuild("/x")
	m.Close()
	_ = model.IndexStats{}
}
