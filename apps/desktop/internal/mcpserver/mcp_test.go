package mcpserver

import (
	"crypto/sha1"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"dev.guanzhao.app/desktop/internal/index"
	"dev.guanzhao.app/desktop/internal/workspace"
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
	ws := workspace.New()
	ws.SetRoot(root)
	idx := index.New(ws)
	indexDir := filepath.Join(dir, "userData", "index")
	if err := os.MkdirAll(indexDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := idx.RebuildFile("src/config.ts", 1, int64(len(text))); err != nil {
		t.Fatal(err)
	}
	sum := sha1.Sum([]byte(root))
	idx.WriteSnapshot(filepath.Join(indexDir, hex.EncodeToString(sum[:])[:16]+".json"))

	store := loadMCPIndex(root, indexDir)
	if store.store.Stats().Chunks == 0 {
		t.Fatal("MCP snapshot is empty")
	}
	out := callMCPTool(store, root, "search_code", map[string]any{"query": "parseConfig"})
	if !strings.Contains(out, "src/config.ts") {
		t.Fatalf("search_code output: %q", out)
	}
	read := callMCPTool(store, root, "read_scope", map[string]any{"path": "src/config.ts", "startLine": 0.0, "endLine": 1.0})
	if !strings.Contains(read, "parseConfig") {
		t.Fatalf("read_scope output: %q", read)
	}
	info := callMCPTool(store, root, "project_info", nil)
	if !strings.Contains(info, "1 个文件") {
		t.Fatalf("project_info output: %q", info)
	}
	if denied := callMCPTool(store, root, "read_scope", map[string]any{"path": ".env", "startLine": 0.0, "endLine": 1.0}); !strings.Contains(denied, "拒绝") {
		t.Fatalf("sensitive file was not denied: %q", denied)
	}
}
