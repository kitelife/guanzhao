package workspace

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func writeTestFile(t *testing.T, dir, rel, content string) {
	t.Helper()
	abs := filepath.Join(dir, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(abs, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestSearchTextProjectAndDirectory(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, root, ".gitignore", "ignored/\n")
	writeTestFile(t, root, "main.go", "package main\n\nfunc main() {\n\tNeedle()\n}\n")
	writeTestFile(t, root, "pkg/util.go", "package pkg\n// needle in another file\n")
	writeTestFile(t, root, "ignored/skip.go", "package ignored\nvar Needle = 1\n")

	ws := New()
	ws.SetRoot(root)

	all, err := ws.SearchText(context.Background(), "", "needle", false, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(all.Matches) != 2 {
		t.Fatalf("expected 2 matches (case-insensitive, ignore rules respected), got %+v", all.Matches)
	}
	if all.Matches[0].Path != "main.go" && all.Matches[0].Path != "pkg/util.go" {
		t.Fatalf("unexpected path: %+v", all.Matches[0])
	}
	if all.Matches[0].Text == "" || all.Matches[0].Line < 0 {
		t.Fatalf("match is missing line data: %+v", all.Matches[0])
	}

	scoped, err := ws.SearchText(context.Background(), "pkg", "needle", false, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(scoped.Matches) != 1 || scoped.Matches[0].Path != "pkg/util.go" {
		t.Fatalf("directory scope should only contain pkg/util.go, got %+v", scoped.Matches)
	}

	sensitive, err := ws.SearchText(context.Background(), "", "Needle", true, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(sensitive.Matches) != 1 || sensitive.Matches[0].Path != "main.go" {
		t.Fatalf("case-sensitive search unexpected: %+v", sensitive.Matches)
	}

	limited, err := ws.SearchText(context.Background(), "", "needle", false, 1)
	if err != nil {
		t.Fatal(err)
	}
	if !limited.Truncated || len(limited.Matches) != 1 {
		t.Fatalf("max-results limit not applied: %+v", limited)
	}
}
