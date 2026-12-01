package lsp

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"dev.guanzhao.app/internal/model"
	"dev.guanzhao.app/internal/workspace"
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
		"shapes.ts":     "interface Shape {\n  area(): number;\n}\n\nclass Circle implements Shape {\n  area(): number {\n    return 3.14;\n  }\n}\n",
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// typescript-language-server resolves tsserver from the workspace; link the repo's
	// install so the temp project has a TypeScript dependency.
	if ts, err := filepath.Abs(filepath.Join("..", "..", "node_modules", "typescript")); err == nil {
		if _, statErr := os.Stat(ts); statErr == nil {
			if mkErr := os.MkdirAll(filepath.Join(root, "node_modules"), 0o755); mkErr == nil {
				_ = os.Symlink(ts, filepath.Join(root, "node_modules", "typescript"))
			}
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

	impls, err := lsp.Implementation(ctx, "shapes.ts", model.Position{Line: 0, Column: 10})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("implementation: %+v", impls)
	if len(impls) == 0 || impls[0].Path != "shapes.ts" {
		t.Fatalf("implementation = %+v", impls)
	}
}

// Interface → implementing type against a real gopls (server must be in PATH):
// GUANZHAO_LSP_TEST=1 go test -run TestLSPImplementationGo ./internal/lsp/
func TestLSPImplementationGo(t *testing.T) {
	if os.Getenv("GUANZHAO_LSP_TEST") != "1" {
		t.Skip("set GUANZHAO_LSP_TEST=1 to run")
	}
	root := t.TempDir()
	files := map[string]string{
		"go.mod":   "module example.com/impl\n\ngo 1.21\n",
		"shape.go": "package impl\n\ntype Shape interface {\n\tArea() float64\n}\n\ntype Circle struct{}\n\nfunc (Circle) Area() float64 { return 3.14 }\n",
	}
	// gopls writes its persistent index under ~/Library/Caches; use a throwaway HOME so the
	// test also works in sandboxes that deny writes to the real user cache.
	t.Setenv("HOME", t.TempDir())
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	lsp := New()
	lsp.SetRoot(root)
	defer lsp.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	impls, err := lsp.Implementation(ctx, "shape.go", model.Position{Line: 2, Column: 5})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("implementation: %+v", impls)
	if len(impls) == 0 || impls[0].Path != "shape.go" || impls[0].Range.Start.Line != 6 {
		t.Fatalf("implementation = %+v", impls)
	}
}
