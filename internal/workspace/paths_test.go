package workspace

import (
	"os"
	"path/filepath"
	"testing"
)

func TestListPathsRespectsIgnoreAndMarksDirs(t *testing.T) {
	root := t.TempDir()
	for _, dir := range []string{"src", "src/deep", "node_modules/pkg"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range []string{"README.md", "src/app.ts", "src/deep/util.ts", "node_modules/pkg/index.js"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	w := New()
	w.SetRoot(root)
	paths, err := w.ListPaths(0)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"README.md", "src/", "src/app.ts", "src/deep/", "src/deep/util.ts"}
	if len(paths) != len(want) {
		t.Fatalf("ListPaths = %v, want %v", paths, want)
	}
	for i := range want {
		if paths[i] != want[i] {
			t.Fatalf("ListPaths = %v, want %v", paths, want)
		}
	}
}

func TestListPathsCapsResults(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"a.ts", "b.ts", "c.ts"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	w := New()
	w.SetRoot(root)
	paths, err := w.ListPaths(2)
	if err != nil {
		t.Fatal(err)
	}
	if len(paths) != 2 {
		t.Fatalf("ListPaths(2) returned %d paths, want 2", len(paths))
	}
}
