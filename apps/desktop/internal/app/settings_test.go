package app

import "testing"

func TestLspStatusGroupsSharedCommands(t *testing.T) {
	byCommand := map[string]LspServerStatus{}
	for _, status := range lspStatusRows(map[string]bool{"cpp": true, "javascript": true}) {
		if _, seen := byCommand[status.Command]; seen {
			t.Fatalf("command %q listed twice", status.Command)
		}
		byCommand[status.Command] = status
	}

	clangd, ok := byCommand["clangd"]
	if !ok {
		t.Fatal("clangd row missing")
	}
	if clangd.DisplayName != "C / C++" {
		t.Errorf("clangd display name = %q, want %q", clangd.DisplayName, "C / C++")
	}
	if !clangd.Active {
		t.Error("clangd row should be active when the cpp session is running")
	}

	tsserver, ok := byCommand["typescript-language-server"]
	if !ok {
		t.Fatal("typescript-language-server row missing")
	}
	if !tsserver.Active {
		t.Error("tsserver row should be active when the javascript session is running")
	}

	for _, status := range lspStatusRows(nil) {
		if status.Active {
			t.Errorf("%s should be idle with no sessions", status.Command)
		}
	}
}
