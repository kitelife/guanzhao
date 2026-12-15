package deps

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"dev.guanzhao.app/internal/model"
)

func writeGoMod(t *testing.T, root, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(root, "go.mod"), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestParseGoRequires(t *testing.T) {
	dir := t.TempDir()
	writeGoMod(t, dir, `module example.com/app

go 1.22

require (
	github.com/alice/lib v1.2.3
	github.com/bob/tool/v2 v2.0.1 // indirect
	github.com/carol/lib v0.0.5)

require github.com/dave/single v1.0.0
`)
	got := ParseGoRequires(dir)
	want := map[string]string{
		"github.com/alice/lib":   "v1.2.3",
		"github.com/bob/tool/v2": "v2.0.1",
		"github.com/carol/lib":   "v0.0.5",
		"github.com/dave/single": "v1.0.0",
	}
	if len(got) != len(want) {
		t.Fatalf("ParseGoRequires: %+v", got)
	}
	for mod, ver := range want {
		if got[mod] != ver {
			t.Fatalf("require %s: got %q want %q", mod, got[mod], ver)
		}
	}
	if ParseGoRequires(t.TempDir()) != nil {
		t.Fatal("missing go.mod should return nil")
	}
	if ParseGoRequires("") != nil {
		t.Fatal("empty root should return nil")
	}
}

func TestGoModulePath(t *testing.T) {
	dir := t.TempDir()
	writeGoMod(t, dir, "module example.com/lib\n\ngo 1.22\n")
	if got := GoModulePath(dir); got != "example.com/lib" {
		t.Fatalf("GoModulePath: %q", got)
	}
	empty := t.TempDir()
	writeGoMod(t, empty, "go 1.22\n")
	if got := GoModulePath(empty); got != "" {
		t.Fatalf("GoModulePath without module directive: %q", got)
	}
	if got := GoModulePath(t.TempDir()); got != "" {
		t.Fatalf("GoModulePath without go.mod: %q", got)
	}
}

// makeModCache builds a module cache containing the given module@version dirs.
func makeModCache(t *testing.T, modules ...string) string {
	t.Helper()
	cache := t.TempDir()
	for _, mod := range modules {
		dir := filepath.Join(cache, mod)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		writeGoMod(t, dir, "module "+filepath.Dir(mod)+"\n")
	}
	t.Setenv("GOMODCACHE", cache)
	return cache
}

func TestInferGoDeps(t *testing.T) {
	root := t.TempDir()
	writeGoMod(t, root, `module example.com/app

require (
	github.com/a/lib v1.0.0
	github.com/b/lib v1.0.1
	github.com/c/only v9.9.9
	github.com/d/solo/v2 v2.1.0
)
`)
	cache := makeModCache(t,
		"github.com/a/lib@v1.0.0",
		"github.com/b/lib@v1.0.1",
		"github.com/d/solo/v2@v2.1.0",
	)
	got := InferGoDeps(root)
	byName := map[string]Dependency{}
	for _, dep := range got {
		byName[dep.Name] = dep
	}
	// Distinct last segments keep their base name.
	if dep := byName["lib"]; dep.Path != filepath.Join(cache, "github.com/a/lib@v1.0.0") || dep.Scope != "gomod" {
		t.Fatalf("first lib: %+v", dep)
	}
	// Collision: parent segment is prepended.
	if dep := byName["b-lib"]; dep.Path != filepath.Join(cache, "github.com/b/lib@v1.0.1") {
		t.Fatalf("colliding lib: %+v", dep)
	}
	// Bare major-version segments are skipped in the name.
	if dep := byName["solo"]; dep.Path != filepath.Join(cache, "github.com/d/solo/v2@v2.1.0") {
		t.Fatalf("major-segment lib: %+v", dep)
	}
	// Requires without a cached checkout are skipped.
	for _, dep := range got {
		if strings.Contains(dep.Path, "c/only") {
			t.Fatalf("uncached module inferred: %+v", dep)
		}
	}
	// No go.mod: nothing inferred.
	if got := InferGoDeps(t.TempDir()); got != nil {
		t.Fatalf("no go.mod: %+v", got)
	}
}

func TestResolveMergesInferredGoDeps(t *testing.T) {
	root := t.TempDir()
	writeGoMod(t, root, `module example.com/app

require example.com/lib v1.2.3
`)
	makeModCache(t, "example.com/lib@v1.2.3")
	cache := os.Getenv("GOMODCACHE")

	// Inferred deps merge without any trust flow.
	store := NewStore(t.TempDir(), nil)
	got := store.Resolve(root)
	if len(got) != 1 || got[0].Name != "lib" || got[0].Scope != "gomod" {
		t.Fatalf("inferred dep: %+v", got)
	}

	// A configured dependency with the same name wins over the inferred one.
	other := t.TempDir()
	if err := os.MkdirAll(other, 0o755); err != nil {
		t.Fatal(err)
	}
	store = NewStore(t.TempDir(), func() []model.DependencyConfig {
		return []model.DependencyConfig{{Name: "lib", Path: other}}
	})
	got = store.Resolve(root)
	if len(got) != 1 || got[0].Scope != "global" || got[0].Path != other {
		t.Fatalf("configured name should override inferred: %+v", got)
	}
	if cache == "" {
		t.Fatal("GOMODCACHE not set")
	}
}
