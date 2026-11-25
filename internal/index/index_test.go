package index

import (
	"dev.guanzhao.app/desktop/internal/workspace"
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
