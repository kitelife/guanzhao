package symbols

import (
	"path"
	"strings"
)

// LspConfig describes how to start a language server for a language.
type LspConfig struct {
	Command string   `json:"command"`
	Args    []string `json:"args"`
}

// LanguageEntry is one row of the language registry: adding a language = adding a row.
type LanguageEntry struct {
	ID           string
	DisplayName  string
	Extensions   []string
	Grammar      string
	MonacoID     string
	LSP          *LspConfig
	SymbolScopes bool
}

// Languages must stay in sync with packages/lang-registry.
var Languages = []LanguageEntry{
	{"typescript", "TypeScript", []string{".ts", ".tsx", ".mts", ".cts"}, "typescript", "typescript", &LspConfig{"typescript-language-server", []string{"--stdio"}}, true},
	{"javascript", "JavaScript", []string{".js", ".jsx", ".mjs", ".cjs"}, "javascript", "javascript", &LspConfig{"typescript-language-server", []string{"--stdio"}}, true},
	{"python", "Python", []string{".py", ".pyi"}, "python", "python", &LspConfig{"pyright-langserver", []string{"--stdio"}}, true},
	{"rust", "Rust", []string{".rs"}, "rust", "rust", &LspConfig{"rust-analyzer", nil}, true},
	{"go", "Go", []string{".go"}, "go", "go", &LspConfig{"gopls", nil}, true},
	{"java", "Java", []string{".java"}, "java", "java", &LspConfig{"jdtls", nil}, true},
	{"c", "C", []string{".c", ".h"}, "c", "c", &LspConfig{"clangd", nil}, true},
	{"cpp", "C++", []string{".cc", ".cpp", ".cxx", ".hpp", ".hh"}, "cpp", "cpp", &LspConfig{"clangd", nil}, true},
	{"kotlin", "Kotlin", []string{".kt", ".kts"}, "kotlin", "kotlin", &LspConfig{"kotlin-language-server", nil}, true},
	{"ruby", "Ruby", []string{".rb", ".rake"}, "ruby", "ruby", &LspConfig{"ruby-lsp", nil}, true},
	{"php", "PHP", []string{".php"}, "php", "php", &LspConfig{"intelephense", []string{"--stdio"}}, true},
	{"swift", "Swift", []string{".swift"}, "swift", "swift", &LspConfig{"sourcekit-lsp", nil}, true},
	{"markdown", "Markdown", []string{".md", ".markdown"}, "markdown", "markdown", nil, false},
	{"json", "JSON", []string{".json"}, "json", "json", nil, false},
	{"css", "CSS", []string{".css"}, "css", "css", nil, false},
	{"scss", "SCSS", []string{".scss", ".sass"}, "css", "scss", nil, false},
	{"less", "Less", []string{".less"}, "css", "less", nil, false},
	{"html", "HTML", []string{".html", ".htm"}, "html", "html", nil, false},
	{"yaml", "YAML", []string{".yaml", ".yml"}, "yaml", "yaml", nil, false},
}

var languageByExt = func() map[string]*LanguageEntry {
	m := make(map[string]*LanguageEntry)
	for i := range Languages {
		for _, ext := range Languages[i].Extensions {
			m[ext] = &Languages[i]
		}
	}
	return m
}()

// LanguageByPath looks up a language by extension (case-insensitive).
func LanguageByPath(relPath string) *LanguageEntry {
	ext := strings.ToLower(path.Ext(relPath))
	if ext == "" {
		return nil
	}
	return languageByExt[ext]
}

// LanguageIDByPath returns the language id, or plaintext for unknown languages.
func LanguageIDByPath(relPath string) string {
	if e := LanguageByPath(relPath); e != nil {
		return e.ID
	}
	return "plaintext"
}
