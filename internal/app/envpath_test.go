package app

import (
	"os"
	"strings"
	"testing"
)

func TestParseMarkedPathIgnoresShellNoise(t *testing.T) {
	out := "Last login: today\n" + pathOutputMarker + "/opt/homebrew/bin:/usr/bin" + pathOutputMarker + "\n"
	if got := parseMarkedPath(out); got != "/opt/homebrew/bin:/usr/bin" {
		t.Fatalf("parseMarkedPath = %q", got)
	}
	if got := parseMarkedPath("no markers here"); got != "" {
		t.Fatalf("parseMarkedPath without markers = %q, want empty", got)
	}
	if got := parseMarkedPath(pathOutputMarker + pathOutputMarker); got != "" {
		t.Fatalf("parseMarkedPath with empty PATH = %q, want empty", got)
	}
}

func TestMergePathKeepsOrderAndDedupes(t *testing.T) {
	sep := string(os.PathListSeparator)
	got := mergePath(
		strings.Join([]string{"/usr/bin", "/bin"}, sep),
		strings.Join([]string{"/opt/homebrew/bin", "/usr/bin"}, sep),
		strings.Join([]string{"/home/u/.cargo/bin", "/opt/homebrew/bin", " "}, sep),
	)
	want := strings.Join([]string{"/usr/bin", "/bin", "/opt/homebrew/bin", "/home/u/.cargo/bin"}, sep)
	if got != want {
		t.Fatalf("mergePath = %q, want %q", got, want)
	}
}

func TestMergePathEmptyCurrent(t *testing.T) {
	if got, want := mergePath("", "/opt/homebrew/bin"), "/opt/homebrew/bin"; got != want {
		t.Fatalf("mergePath = %q, want %q", got, want)
	}
	if got := mergePath("", ""); got != "" {
		t.Fatalf("mergePath with no entries = %q, want empty", got)
	}
}
