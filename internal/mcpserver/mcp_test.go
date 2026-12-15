package mcpserver

import (
	"crypto/sha1"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"dev.guanzhao.app/internal/deps"
	"dev.guanzhao.app/internal/index"
	"dev.guanzhao.app/internal/workspace"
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

	// A dependency checkout with its own snapshot (written by a build-mode manager).
	depRoot := filepath.Join(dir, "mydep")
	if err := os.MkdirAll(depRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	depText := "export function depFn(value: number) {\n  return value + 1;\n}\n"
	if err := os.WriteFile(filepath.Join(depRoot, "lib.ts"), []byte(depText), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, ".guanzhao"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, ".guanzhao", "deps.json"),
		[]byte(`{"dependencies":[{"name":"mydep","path":"`+depRoot+`"}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	depManager := deps.NewIndexManager(filepath.Join(dir, "userData"))
	depManager.Warm([]deps.Dependency{{Name: "mydep", Path: depRoot, Scope: "project"}})
	deadline := time.Now().Add(5 * time.Second)
	for {
		stats, ok := depManager.StatsOf(depRoot)
		if ok && !stats.Building && stats.Chunks > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("dependency index build timed out")
		}
		time.Sleep(20 * time.Millisecond)
	}
	depManager.Close()

	store := loadMCPIndex(root, indexDir)
	if store.store.Stats().Chunks == 0 {
		t.Fatal("MCP snapshot is empty")
	}
	depList := loadMCPDeps(root)
	if len(depList) != 1 || depList[0].Name != "mydep" {
		t.Fatalf("loadMCPDeps: %+v", depList)
	}
	depIdx := deps.NewSnapshotIndexManager(indexDir)

	out := callMCPTool(store, root, depList, depIdx, "search_code", map[string]any{"query": "parseConfig"})
	if !strings.Contains(out, "src/config.ts") {
		t.Fatalf("search_code output: %q", out)
	}
	read := callMCPTool(store, root, depList, depIdx, "read_scope", map[string]any{"path": "src/config.ts", "startLine": 0.0, "endLine": 1.0})
	if !strings.Contains(read, "parseConfig") {
		t.Fatalf("read_scope output: %q", read)
	}
	info := callMCPTool(store, root, depList, depIdx, "project_info", nil)
	if !strings.Contains(info, "1 个文件") || !strings.Contains(info, "依赖源：1 个") {
		t.Fatalf("project_info output: %q", info)
	}
	depRead := callMCPTool(store, root, depList, depIdx, "read_scope", map[string]any{"path": "dep:mydep/lib.ts", "startLine": 0.0, "endLine": 1.0})
	if !strings.Contains(depRead, "depFn") {
		t.Fatalf("dep read_scope output: %q", depRead)
	}
	depSymbols := callMCPTool(store, root, depList, depIdx, "get_symbols", map[string]any{"path": "dep:mydep/lib.ts"})
	if !strings.Contains(depSymbols, "depFn") {
		t.Fatalf("dep get_symbols output: %q", depSymbols)
	}
	depSearch := callMCPTool(store, root, depList, depIdx, "search_code", map[string]any{"query": "depFn", "dep": "mydep"})
	if !strings.Contains(depSearch, "dep:mydep/lib.ts") {
		t.Fatalf("dep search_code output: %q", depSearch)
	}
	allSearch := callMCPTool(store, root, depList, depIdx, "search_code", map[string]any{"query": "depFn", "dep": "all"})
	if !strings.Contains(allSearch, "dep:mydep/lib.ts") || !strings.Contains(allSearch, "· mydep") {
		t.Fatalf("all search_code output: %q", allSearch)
	}
	list := callMCPTool(store, root, depList, depIdx, "list_deps", nil)
	if !strings.Contains(list, "mydep") || !strings.Contains(list, "索引：") {
		t.Fatalf("list_deps output: %q", list)
	}
	if denied := callMCPTool(store, root, depList, depIdx, "read_scope", map[string]any{"path": ".env", "startLine": 0.0, "endLine": 1.0}); !strings.Contains(denied, "拒绝") {
		t.Fatalf("sensitive file was not denied: %q", denied)
	}
	if deniedDep := callMCPTool(store, root, depList, depIdx, "read_scope", map[string]any{"path": "dep:mydep/.env", "startLine": 0.0, "endLine": 1.0}); !strings.Contains(deniedDep, "拒绝") {
		t.Fatalf("sensitive dep file was not denied: %q", deniedDep)
	}
	if escaped := callMCPTool(store, root, depList, depIdx, "read_scope", map[string]any{"path": "dep:mydep/../../etc/passwd", "startLine": 0.0, "endLine": 1.0}); !strings.Contains(escaped, "路径越界") {
		t.Fatalf("path escape was not denied: %q", escaped)
	}
}
