package reading

import (
	"testing"

	"dev.guanzhao.app/desktop/internal/model"
)

func TestSaveAndReload(t *testing.T) {
	dir := t.TempDir()
	store := New(dir)
	if got := store.LastProject(); got != "" {
		t.Fatalf("default last project = %q, want empty", got)
	}
	state := model.ReadingProjectState{
		OpenFiles:  []string{"src/a.ts", "src/b.ts"},
		ActiveFile: "src/b.ts",
		ScrollTop:  map[string]int{"src/a.ts": 120, "src/b.ts": 40},
	}
	if err := store.Save("/project/a", state); err != nil {
		t.Fatal(err)
	}
	reloaded := New(dir)
	if got := reloaded.LastProject(); got != "/project/a" {
		t.Fatalf("last project = %q", got)
	}
	got := reloaded.Project("/project/a")
	if len(got.OpenFiles) != 2 || got.OpenFiles[0] != "src/a.ts" || got.ActiveFile != "src/b.ts" {
		t.Fatalf("restored state = %+v", got)
	}
	if got.ScrollTop["src/a.ts"] != 120 || got.ScrollTop["src/b.ts"] != 40 {
		t.Fatalf("restored scroll = %+v", got.ScrollTop)
	}
}

func TestSaveKeepsProjectsSeparate(t *testing.T) {
	store := New(t.TempDir())
	if err := store.Save("/a", model.ReadingProjectState{
		OpenFiles: []string{"a.ts"}, ActiveFile: "a.ts",
	}); err != nil {
		t.Fatal(err)
	}
	if err := store.Save("/b", model.ReadingProjectState{
		OpenFiles: []string{"b.ts"}, ActiveFile: "b.ts",
	}); err != nil {
		t.Fatal(err)
	}
	if got := store.LastProject(); got != "/b" {
		t.Fatalf("last project = %q, want /b", got)
	}
	if got := store.Project("/a"); len(got.OpenFiles) != 1 || got.OpenFiles[0] != "a.ts" {
		t.Fatalf("/a state = %+v", got)
	}
}

func TestSaveSanitizes(t *testing.T) {
	store := New(t.TempDir())
	if err := store.Save("/a", model.ReadingProjectState{
		OpenFiles:  []string{"a.ts", "a.ts", " ", "b.ts"},
		ActiveFile: "missing.ts",
		ScrollTop:  map[string]int{"a.ts": -5, "b.ts": maxScrollTop + 1, "missing.ts": 10},
	}); err != nil {
		t.Fatal(err)
	}
	got := store.Project("/a")
	if len(got.OpenFiles) != 2 {
		t.Fatalf("open files = %+v", got.OpenFiles)
	}
	if got.ActiveFile != "b.ts" {
		t.Fatalf("active = %q, want fallback b.ts", got.ActiveFile)
	}
	if _, ok := got.ScrollTop["a.ts"]; ok {
		t.Fatalf("negative scroll kept: %+v", got.ScrollTop)
	}
	if got.ScrollTop["b.ts"] != maxScrollTop {
		t.Fatalf("scroll not clamped: %+v", got.ScrollTop)
	}
	if _, ok := got.ScrollTop["missing.ts"]; ok {
		t.Fatalf("scroll for non-open file kept: %+v", got.ScrollTop)
	}
}

func TestProjectReturnsCopy(t *testing.T) {
	store := New(t.TempDir())
	if err := store.Save("/a", model.ReadingProjectState{
		OpenFiles: []string{"a.ts"}, ActiveFile: "a.ts", ScrollTop: map[string]int{"a.ts": 9},
	}); err != nil {
		t.Fatal(err)
	}
	got := store.Project("/a")
	got.OpenFiles[0] = "mutated"
	got.ScrollTop["a.ts"] = 0
	if again := store.Project("/a"); again.OpenFiles[0] != "a.ts" || again.ScrollTop["a.ts"] != 9 {
		t.Fatalf("store state was mutated: %+v", again)
	}
}
