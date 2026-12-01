package workspace

import "testing"

func TestIgnoreMatcher(t *testing.T) {
	m := NewIgnoreMatcher("secret/\n!secret/keep.ts\n*.log\n")
	cases := []struct {
		path  string
		isDir bool
		want  bool
	}{
		{"node_modules", true, true},
		{"src/node_modules", true, true},
		{".clice", true, true},
		{".clice/cache/index", false, true},
		{"src/a.ts", false, false},
		{"dist/app.js", false, true},
		{"src/debug.log", false, true},
		{"secret", true, true},
		{"src/secret/x.ts", false, true},
		{"foo.min.js", false, true},
		{"docs/readme.md", false, false},
	}
	for _, c := range cases {
		if got := m.Ignores(c.path, c.isDir); got != c.want {
			t.Errorf("Ignores(%q, dir=%v) = %v, want %v", c.path, c.isDir, got, c.want)
		}
	}
}

func TestIgnorePathChecksAncestors(t *testing.T) {
	m := NewIgnoreMatcher("")
	if !m.IgnoresPath("node_modules/pkg/index.js", false) {
		t.Fatal("a file in an ignored directory must be ignored")
	}
}
