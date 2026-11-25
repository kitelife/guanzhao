package app

import (
	"os"
	"path/filepath"
	"testing"
)

func TestBuildContextScopedQuestion(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	code := `export class Store {
  items: string[] = [];

  // save writes the item into storage
  save(item: string) {
    this.items.push(item);
  }
}
`
	if err := os.WriteFile(filepath.Join(root, "src", "store.ts"), []byte(code), 0o644); err != nil {
		t.Fatal(err)
	}
	ws := NewWorkspace()
	ws.SetRoot(root)
	notes := NewNotes(nil)
	notes.Attach(root)
	anchor := NoteAnchor{Path: "src/store.ts", StartLine: 4, EndLine: 6}
	if _, err := notes.Create(NoteCreateInput{Anchor: &anchor, Title: "注意去重", Body: "这里没有去重逻辑。"}); err != nil {
		t.Fatal(err)
	}
	index := NewIndex(ws)
	index.userData = ""
	if err := index.rebuildFile("src/store.ts", 1, int64(len(code))); err != nil {
		t.Fatal(err)
	}
	app := &App{workspace: ws, notes: notes, index: index, prefs: NewPreferences("")}
	scope := AskScope{
		Type: "function", Path: "src/store.ts", SymbolID: "renderer-id",
		Range:     &Range{Start: Position{Line: 3}, End: Position{Line: 6}},
		Signature: "save(item: string)", Name: "save",
	}
	out, sections := app.BuildContext(scope, "这个方法会去重吗？", 6000)
	if !contains(out, "// save writes the item into storage") {
		t.Fatalf("target code missing (renderer range not honored):\n%s", out)
	}
	if !contains(out, "这里没有去重逻辑") {
		t.Fatalf("notes provider missing:\n%s", out)
	}
	if !contains(out, "## 用户问题") {
		t.Fatalf("question missing:\n%s", out)
	}
	found := false
	for _, id := range sections {
		if id == "scope:symbol" {
			found = true
		}
	}
	if !found {
		t.Fatalf("sections = %v", sections)
	}
}

func TestBuildContextProjectScope(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	code := "export function loadConfig() {\n  return {};\n}\n"
	if err := os.WriteFile(filepath.Join(root, "src", "config.ts"), []byte(code), 0o644); err != nil {
		t.Fatal(err)
	}
	ws := NewWorkspace()
	ws.SetRoot(root)
	index := NewIndex(ws)
	if err := index.rebuildFile("src/config.ts", 1, int64(len(code))); err != nil {
		t.Fatal(err)
	}
	app := &App{workspace: ws, notes: NewNotes(nil), index: index, prefs: NewPreferences("")}
	out, _ := app.BuildContext(AskScope{Type: "project"}, "配置从哪加载？", 6000)
	if !contains(out, "Repo Map") {
		t.Fatalf("repo map missing:\n%s", out)
	}
}
