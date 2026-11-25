package app

import (
	"crypto/sha1"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

func TestMCPReadsAppSnapshot(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	if err := os.MkdirAll(filepath.Join(root, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	text := "export function parseConfig(input: string) {\n  return JSON.parse(input);\n}\n"
	if err := os.WriteFile(filepath.Join(root, "src", "config.ts"), []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	ws := NewWorkspace()
	ws.SetRoot(root)
	index := NewIndex(ws)
	indexDir := filepath.Join(dir, "userData", "index")
	if err := os.MkdirAll(indexDir, 0o755); err != nil {
		t.Fatal(err)
	}
	sum := sha1.Sum([]byte(root))
	index.mu.Lock()
	index.path = filepath.Join(indexDir, hex.EncodeToString(sum[:])[:16]+".json")
	index.mu.Unlock()
	if err := index.rebuildFile("src/config.ts", 1, int64(len(text))); err != nil {
		t.Fatal(err)
	}
	index.mu.Lock()
	index.saveLocked()
	index.mu.Unlock()

	store := loadMCPIndex(root, indexDir)
	if store.store.Stats().Chunks == 0 {
		t.Fatal("MCP snapshot is empty")
	}
	out := callMCPTool(store, root, "search_code", map[string]any{"query": "parseConfig"})
	if !contains(out, "src/config.ts") {
		t.Fatalf("search_code output: %q", out)
	}
	read := callMCPTool(store, root, "read_scope", map[string]any{"path": "src/config.ts", "startLine": 0.0, "endLine": 1.0})
	if !contains(read, "parseConfig") {
		t.Fatalf("read_scope output: %q", read)
	}
	info := callMCPTool(store, root, "project_info", nil)
	if !contains(info, "1 个文件") {
		t.Fatalf("project_info output: %q", info)
	}
	if denied := callMCPTool(store, root, "read_scope", map[string]any{"path": ".env", "startLine": 0.0, "endLine": 1.0}); !contains(denied, "拒绝") {
		t.Fatalf("sensitive file was not denied: %q", denied)
	}
}
