package lsp

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"dev.guanzhao.app/desktop/internal/model"
	"dev.guanzhao.app/desktop/internal/workspace"
)

// End-to-end validation against a real typescript-language-server (server must be in PATH):
// GUANZHAO_LSP_TEST=1 PATH=$PWD/node_modules/.bin:$PATH go test -run TestLSPIntegration ./internal/lsp/
func TestLSPIntegration(t *testing.T) {
	if os.Getenv("GUANZHAO_LSP_TEST") != "1" {
		t.Skip("set GUANZHAO_LSP_TEST=1 to run")
	}
	root := t.TempDir()
	files := map[string]string{
		"tsconfig.json": `{"compilerOptions":{"strict":true,"target":"ES2022","module":"ESNext"},"include":["*.ts"]}`,
		"math.ts":       "export function addNumbers(a: number, b: number): number {\n  return a + b;\n}\n",
		"main.ts":       "import { addNumbers } from \"./math\";\n\nconst total = addNumbers(1, 2);\nconsole.log(total);\n",
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ws := workspace.New()
	ws.SetRoot(root)
	lsp := New()
	lsp.SetRoot(root)
	defer lsp.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	hover, err := lsp.Hover(ctx, "main.ts", model.Position{Line: 2, Column: 16})
	if err != nil {
		t.Fatal(err)
	}
	if hover == nil || hover.Contents == "" {
		t.Fatalf("hover empty: %+v", hover)
	}
	t.Logf("hover: %s", hover.Contents)

	defs, err := lsp.Definition(ctx, "main.ts", model.Position{Line: 2, Column: 16})
	if err != nil {
		t.Fatal(err)
	}
	if len(defs) == 0 || defs[0].Path != "math.ts" {
		t.Fatalf("definition = %+v", defs)
	}
	refs, err := lsp.References(ctx, "math.ts", model.Position{Line: 0, Column: 16})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("references: %+v", refs)
	if len(refs) < 2 {
		t.Fatalf("expected declaration + call site, got %+v", refs)
	}
}
