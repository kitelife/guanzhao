package embedlocal

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestExpandPath(t *testing.T) {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		t.Skip("no home directory")
	}
	if got := expandPath("~/models/a.gguf"); got != filepath.Join(home, "models", "a.gguf") {
		t.Fatalf("unexpected expansion: %s", got)
	}
	if got := expandPath("/abs/path"); got != "/abs/path" {
		t.Fatalf("absolute path changed: %s", got)
	}
	if got := expandPath("~other/x"); got != "~other/x" {
		t.Fatalf("foreign tilde should be untouched: %s", got)
	}
}

func testManifest() *Manifest {
	m := &Manifest{Version: "test-1"}
	m.Runtime.Binary = "llama-server"
	m.Runtime.Pooling = "last"
	m.Runtime.Platforms = map[string]Artifact{
		PlatformKey(): {
			URL:     "https://example.com/runtime.zip",
			SHA256:  strings.Repeat("a", 64),
			Archive: "zip",
		},
	}
	m.Model = ModelSpec{
		ID:         "test@4",
		File:       "model.gguf",
		Dims:       4,
		NativeDims: 8,
		URL:        "https://example.com/model.gguf",
		SHA256:     strings.Repeat("b", 64),
	}
	return m
}

func TestManifestValidate(t *testing.T) {
	if err := testManifest().Validate(); err != nil {
		t.Fatalf("valid manifest rejected: %v", err)
	}

	cases := []struct {
		name   string
		mutate func(*Manifest)
	}{
		{"version traversal", func(m *Manifest) { m.Version = "../escape" }},
		{"missing model id", func(m *Manifest) { m.Model.ID = "" }},
		{"bad dims", func(m *Manifest) { m.Model.Dims = 0 }},
		{"model file path", func(m *Manifest) { m.Model.File = "sub/model.gguf" }},
		{"bad model sha", func(m *Manifest) { m.Model.SHA256 = "abc" }},
		{"unknown archive", func(m *Manifest) { m.Runtime.Archive = "tar.gz" }},
		{"missing platform", func(m *Manifest) { m.Runtime.Platforms = map[string]Artifact{} }},
		{"bad platform sha", func(m *Manifest) {
			artifact := m.Runtime.Platforms[PlatformKey()]
			artifact.SHA256 = "nope"
			m.Runtime.Platforms[PlatformKey()] = artifact
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			m := testManifest()
			tc.mutate(m)
			if err := m.Validate(); err == nil {
				t.Fatal("expected validation error")
			}
		})
	}
}

func TestRuntimeArtifactPlatform(t *testing.T) {
	m := testManifest()
	artifact, err := m.RuntimeArtifact()
	if err != nil {
		t.Fatal(err)
	}
	if artifact.URL == "" {
		t.Fatal("empty artifact url")
	}

	delete(m.Runtime.Platforms, PlatformKey())
	if _, err := m.RuntimeArtifact(); err == nil {
		t.Fatal("expected missing platform error")
	}
}

func TestSafeArchivePath(t *testing.T) {
	ok := []string{"llama-server", "dir/llama-server", "a/b/c.bin"}
	for _, name := range ok {
		if !safeArchivePath(name) {
			t.Fatalf("%q should be safe", name)
		}
	}
	bad := []string{"", "/etc/passwd", `\evil`, "../evil", "a/../../evil", `a\..\evil`}
	for _, name := range bad {
		if safeArchivePath(name) {
			t.Fatalf("%q should be rejected", name)
		}
	}
}
