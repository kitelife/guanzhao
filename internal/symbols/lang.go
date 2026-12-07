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

// Key identifies the server a config starts; languages resolving to the same
// key share one session.
func (c LspConfig) Key() string {
	return c.Command + "\x00" + strings.Join(c.Args, "\x00")
}

// LookPathFunc mirrors exec.LookPath so server resolution stays testable.
type LookPathFunc func(file string) (string, error)

// LanguageEntry is one row of the language registry: adding a language = adding a row.
type LanguageEntry struct {
	ID          string
	DisplayName string
	Extensions  []string
	Grammar     string
	MonacoID    string
	// LSP lists the language servers for this language in preference order; the
	// first one installed on PATH is used.
	LSP          []LspConfig
	SymbolScopes bool
}

// Languages must stay in sync with packages/lang-registry.
var Languages = []LanguageEntry{
	{"typescript", "TypeScript", []string{".ts", ".tsx", ".mts", ".cts"}, "typescript", "typescript", []LspConfig{{"typescript-language-server", []string{"--stdio"}}}, true},
	{"javascript", "JavaScript", []string{".js", ".jsx", ".mjs", ".cjs"}, "javascript", "javascript", []LspConfig{{"typescript-language-server", []string{"--stdio"}}}, true},
	// Python: ty 1.0 ships an LSP server and is preferred; pyright is the fallback.
	{"python", "Python", []string{".py", ".pyi"}, "python", "python", []LspConfig{{"ty", []string{"server"}}, {"pyright-langserver", []string{"--stdio"}}}, true},
	{"rust", "Rust", []string{".rs"}, "rust", "rust", []LspConfig{{"rust-analyzer", nil}}, true},
	{"go", "Go", []string{".go"}, "go", "go", []LspConfig{{"gopls", nil}}, true},
	{"java", "Java", []string{".java"}, "java", "java", []LspConfig{{"jdtls", nil}}, true},
	// clice is preferred for C/C++; clangd is the fallback when it is not installed.
	{"c", "C", []string{".c", ".h"}, "c", "c", []LspConfig{{"clice", []string{"serve"}}, {"clangd", nil}}, true},
	{"cpp", "C++", []string{".cc", ".cpp", ".cxx", ".hpp", ".hh"}, "cpp", "cpp", []LspConfig{{"clice", []string{"serve"}}, {"clangd", nil}}, true},
	{"kotlin", "Kotlin", []string{".kt", ".kts"}, "kotlin", "kotlin", []LspConfig{{"kotlin-language-server", nil}}, true},
	{"ruby", "Ruby", []string{".rb", ".rake"}, "ruby", "ruby", nil, true},
	{"php", "PHP", []string{".php"}, "php", "php", []LspConfig{{"intelephense", []string{"--stdio"}}}, true},
	{"swift", "Swift", []string{".swift"}, "swift", "swift", []LspConfig{{"sourcekit-lsp", nil}}, true},
	// No tree-sitter protobuf wasm is bundled; only the language server is wired up.
	{"protobuf", "Protobuf", []string{".proto"}, "", "protobuf", []LspConfig{{"buf", []string{"lsp", "serve"}}}, false},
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

// AvailableLSP returns the server configs for this language that are installed,
// in preference order.
func (e *LanguageEntry) AvailableLSP(lookPath LookPathFunc) []LspConfig {
	out := make([]LspConfig, 0, len(e.LSP))
	for _, config := range e.LSP {
		if _, err := lookPath(config.Command); err == nil {
			out = append(out, config)
		}
	}
	return out
}

// ResolveLSP returns the preferred installed server. When none is installed it
// returns the first (preferred) config with found=false, so callers can report
// what is missing.
func (e *LanguageEntry) ResolveLSP(lookPath LookPathFunc) (LspConfig, bool) {
	if available := e.AvailableLSP(lookPath); len(available) > 0 {
		return available[0], true
	}
	if len(e.LSP) > 0 {
		return e.LSP[0], false
	}
	return LspConfig{}, false
}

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
