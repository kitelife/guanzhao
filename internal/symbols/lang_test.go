package symbols

import "testing"

func TestLanguageRegistryLSP(t *testing.T) {
	if entry := LanguageByPath("lib/example.rb"); entry == nil || len(entry.LSP) != 0 {
		t.Fatalf("ruby must not start a language server: %+v", entry)
	}
	entry := LanguageByPath("api/example.proto")
	if entry == nil || entry.ID != "protobuf" {
		t.Fatalf("protobuf entry missing: %+v", entry)
	}
	if len(entry.LSP) != 1 || entry.LSP[0].Command != "buf" {
		t.Fatalf("protobuf LSP = %+v", entry.LSP)
	}
	if got := entry.LSP[0].Args; len(got) != 2 || got[0] != "lsp" || got[1] != "serve" {
		t.Fatalf("protobuf LSP args = %+v", got)
	}
}
