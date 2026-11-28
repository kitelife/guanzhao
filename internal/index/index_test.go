package index

import (
	"dev.guanzhao.app/internal/model"
	"dev.guanzhao.app/internal/workspace"
	"os"
	"path/filepath"
	"testing"
)

func newTestIndex(t *testing.T) (*Index, string) {
	t.Helper()
	dir := t.TempDir()
	write := func(rel, content string) {
		abs := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(abs, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("src/math.ts", "export function addNumbers(a: number, b: number) {\n  // 把两个数字相加\n  return a + b;\n}\n")
	write("src/user.go", "package user\n\n// User 是用户。\ntype User struct {\n\tName string\n}\n")
	ws := workspace.New()
	ws.SetRoot(dir)
	index := New(ws)
	if err := index.RebuildFile("src/math.ts", 1, 100); err != nil {
		t.Fatal(err)
	}
	if err := index.RebuildFile("src/user.go", 1, 100); err != nil {
		t.Fatal(err)
	}
	return index, dir
}

func TestIndexSearch(t *testing.T) {
	index, _ := newTestIndex(t)
	hits := index.Search("addNumbers", 5)
	if len(hits) == 0 {
		t.Fatal("symbol search returned nothing")
	}
	if hits[0].Path != "src/math.ts" {
		t.Fatalf("unexpected first hit: %+v", hits[0])
	}
	chinese := index.Search("数字相加", 5)
	if len(chinese) == 0 || chinese[0].Path != "src/math.ts" {
		t.Fatalf("CJK search failed: %+v", chinese)
	}
	stats := index.Stats()
	if stats.Files != 2 || stats.Symbols == 0 || stats.Chunks == 0 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
}

func TestRepoMap(t *testing.T) {
	index, _ := newTestIndex(t)
	out := index.BuildRepoMap(2000, "User")
	if out == "" || !contains(out, "User") {
		t.Fatalf("repo map lacks User: %q", out)
	}
}

func TestNotifyChangedDefersUntilBuildFinishes(t *testing.T) {
	index, dir := newTestIndex(t)
	defer index.Close()

	abs := filepath.Join(dir, "src", "math.ts")
	if err := os.WriteFile(abs, []byte("export function multiplyNumbers(a: number) { return a * 2; }\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	index.mu.Lock()
	index.onProgress = func(model.IndexProgress) {}
	index.building = true
	index.mu.Unlock()
	index.NotifyChanged([]string{"src/math.ts"})
	if hits := index.Search("multiplyNumbers", 5); len(hits) != 0 {
		t.Fatalf("change applied during build: %+v", hits)
	}
	index.mu.Lock()
	pending := index.pending["src/math.ts"]
	index.building = false
	index.mu.Unlock()
	if !pending {
		t.Fatal("change during build was not queued")
	}

	index.flushChanges()
	if hits := index.Search("multiplyNumbers", 5); len(hits) == 0 {
		t.Fatal("queued change was not indexed after the build")
	}

	index.NotifyChanged([]string{"notes.xyz"})
	index.mu.Lock()
	_, queued := index.pending["notes.xyz"]
	index.mu.Unlock()
	if queued {
		t.Fatal("non-source file must not enter the index queue")
	}
}

func contains(haystack, needle string) bool {
	return len(haystack) >= len(needle) && (haystack == needle || len(needle) == 0 || indexOf(haystack, needle) >= 0)
}

func indexOf(haystack, needle string) int {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if haystack[i:i+len(needle)] == needle {
			return i
		}
	}
	return -1
}
