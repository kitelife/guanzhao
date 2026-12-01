package app

import (
	"dev.guanzhao.app/internal/symbols"
	"os/exec"
	"testing"
)

func fakeLookPath(installed ...string) symbols.LookPathFunc {
	set := map[string]bool{}
	for _, name := range installed {
		set[name] = true
	}
	return func(file string) (string, error) {
		if set[file] {
			return "/usr/bin/" + file, nil
		}
		return "", exec.ErrNotFound
	}
}

func TestLspStatusGroupsSharedCommands(t *testing.T) {
	byCommand := map[string]LspServerStatus{}
	for _, status := range lspStatusRowsWith(
		map[string]bool{"cpp": true, "javascript": true},
		fakeLookPath("clice", "typescript-language-server"),
	) {
		if _, seen := byCommand[status.Command]; seen {
			t.Fatalf("command %q listed twice", status.Command)
		}
		byCommand[status.Command] = status
	}

	clice, ok := byCommand["clice"]
	if !ok {
		t.Fatal("clice row missing")
	}
	if clice.DisplayName != "C / C++" {
		t.Errorf("clice display name = %q, want %q", clice.DisplayName, "C / C++")
	}
	if !clice.Found {
		t.Error("clice row should be found when clice is on PATH")
	}
	if !clice.Active {
		t.Error("clice row should be active when the cpp session is running")
	}
	if _, ok := byCommand["clangd"]; ok {
		t.Error("clangd row should not appear while clice is installed")
	}

	tsserver, ok := byCommand["typescript-language-server"]
	if !ok {
		t.Fatal("typescript-language-server row missing")
	}
	if !tsserver.Active {
		t.Error("tsserver row should be active when the javascript session is running")
	}

	for _, status := range lspStatusRowsWith(nil, fakeLookPath("clice", "typescript-language-server")) {
		if status.Active {
			t.Errorf("%s should be idle with no sessions", status.Command)
		}
	}
}

func TestLspStatusFallsBackToClangd(t *testing.T) {
	var cpp LspServerStatus
	for _, status := range lspStatusRowsWith(nil, fakeLookPath("clangd")) {
		if status.LanguageID == "c" {
			cpp = status
		}
	}
	if cpp.Command != "clangd" {
		t.Fatalf("C/C++ command = %q, want clangd", cpp.Command)
	}
	if !cpp.Found {
		t.Error("clangd row should be found when clangd is on PATH")
	}
}

func TestLspStatusPrefersCliceWhenNothingInstalled(t *testing.T) {
	var cpp LspServerStatus
	for _, status := range lspStatusRowsWith(nil, fakeLookPath()) {
		if status.LanguageID == "c" {
			cpp = status
		}
	}
	if cpp.Command != "clice" {
		t.Fatalf("C/C++ command = %q, want clice", cpp.Command)
	}
	if cpp.Found {
		t.Error("clice row should be missing when neither server is on PATH")
	}
}
