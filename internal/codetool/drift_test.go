package codetool

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"dev.guanzhao.app/internal/deps"
)

const driftHash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const otherHash = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

// makeGitRepo builds a fake .git dir whose HEAD resolves to headHash, plus
// optional tag refs.
func makeGitRepo(t *testing.T, root, headHash string, tags map[string]string) {
	t.Helper()
	git := filepath.Join(root, ".git")
	for _, dir := range []string{filepath.Join(git, "refs", "heads"), filepath.Join(git, "refs", "tags")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(git, "HEAD"), []byte("ref: refs/heads/main\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(git, "refs", "heads", "main"), []byte(headHash+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for tag, hash := range tags {
		if err := os.WriteFile(filepath.Join(git, "refs", "tags", tag), []byte(hash+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestDepDriftInfo(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "go.mod"), []byte("module example.com/app\n\nrequire example.com/lib v1.0.0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	requires := deps.ParseGoRequires(root)

	newCheckout := func(t *testing.T) string {
		t.Helper()
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module example.com/lib\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		return dir
	}

	// Module-cache sources are exact matches by construction.
	cacheDep := t.TempDir() + "@v1.0.0"
	if err := os.MkdirAll(cacheDep, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cacheDep, "go.mod"), []byte("module example.com/lib\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := depDriftInfo(deps.Dependency{Name: "lib", Path: cacheDep, Scope: "gomod"}, requires)
	if !strings.Contains(got, "v1.0.0") || !strings.Contains(got, "精确匹配") {
		t.Fatalf("gomod drift: %q", got)
	}

	// User checkout, tag matches HEAD.
	match := newCheckout(t)
	makeGitRepo(t, match, driftHash, map[string]string{"v1.0.0": driftHash})
	got = depDriftInfo(deps.Dependency{Name: "lib", Path: match, Scope: "project"}, requires)
	if !strings.Contains(got, "tag 匹配") {
		t.Fatalf("tag match: %q", got)
	}

	// User checkout, HEAD on a different commit than the tag.
	drift := newCheckout(t)
	makeGitRepo(t, drift, otherHash, map[string]string{"v1.0.0": driftHash})
	got = depDriftInfo(deps.Dependency{Name: "lib", Path: drift, Scope: "project"}, requires)
	if !strings.Contains(got, "版本漂移") {
		t.Fatalf("tag drift: %q", got)
	}

	// User checkout, tag missing.
	noTag := newCheckout(t)
	makeGitRepo(t, noTag, driftHash, nil)
	got = depDriftInfo(deps.Dependency{Name: "lib", Path: noTag, Scope: "project"}, requires)
	if !strings.Contains(got, "缺少 tag") || !strings.Contains(got, "版本漂移") {
		t.Fatalf("missing tag: %q", got)
	}

	// User checkout without any git info.
	noGit := newCheckout(t)
	got = depDriftInfo(deps.Dependency{Name: "lib", Path: noGit, Scope: "project"}, requires)
	if !strings.Contains(got, "无法核对") {
		t.Fatalf("no git: %q", got)
	}

	// Module not required by the project: no drift line.
	got = depDriftInfo(deps.Dependency{Name: "lib", Path: noGit, Scope: "project"}, nil)
	if got != "" {
		t.Fatalf("no requires: %q", got)
	}
	// Checkout without go.mod: no drift line.
	plain := t.TempDir()
	got = depDriftInfo(deps.Dependency{Name: "lib", Path: plain, Scope: "project"}, requires)
	if got != "" {
		t.Fatalf("no module: %q", got)
	}
}

func TestListDepsDriftLine(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "go.mod"), []byte("module example.com/app\n\nrequire example.com/lib v1.0.0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	cache := t.TempDir()
	depRoot := filepath.Join(cache, "example.com/lib@v1.0.0")
	if err := os.MkdirAll(depRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(depRoot, "go.mod"), []byte("module example.com/lib\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	env := Env{
		Root:   root,
		Deps:   []deps.Dependency{{Name: "lib", Path: depRoot, Scope: "gomod"}},
		DepIdx: deps.NewIndexManager(t.TempDir()),
	}
	out, isErr := Run(env, "list_deps", nil)
	if isErr {
		t.Fatalf("list_deps failed: %q", out)
	}
	if !strings.Contains(out, "精确匹配") || !strings.Contains(out, "[gomod]") {
		t.Fatalf("list_deps drift output: %q", out)
	}
}
