package codetool

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"dev.guanzhao.app/internal/deps"
)

func testDeps(t *testing.T) (depList []deps.Dependency, depRoot string) {
	t.Helper()
	depRoot = t.TempDir()
	text := "package lib\n\nfunc DepOne() int {\n\treturn 1\n}\n\nfunc DepTwo() int {\n\treturn 2\n}\n"
	if err := os.WriteFile(filepath.Join(depRoot, "lib.go"), []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
	return []deps.Dependency{{Name: "lib", Path: depRoot, Scope: "project"}}, depRoot
}

// waitForBuild polls until the first dependency's index finishes building.
func waitForBuild(t *testing.T, env Env) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		idx := env.DepIdx.IndexOf(env.Deps[0].Path)
		if idx != nil {
			stats := idx.Stats()
			if !stats.Building && stats.Chunks > 0 {
				return
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("dependency index build timed out")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// testEnv returns an environment whose dependency index has finished building.
func testEnv(t *testing.T) Env {
	t.Helper()
	depList, _ := testDeps(t)
	env := Env{Deps: depList, DepIdx: deps.NewIndexManager(t.TempDir())}
	waitForBuild(t, env)
	return env
}

func TestListDeps(t *testing.T) {
	env := testEnv(t)
	out, isErr := Run(env, "list_deps", nil)
	if isErr {
		t.Fatalf("list_deps failed: %q", out)
	}
	if !strings.Contains(out, "lib") || !strings.Contains(out, "get_symbols") {
		t.Fatalf("list_deps output: %q", out)
	}
	if !strings.Contains(out, "索引：") {
		t.Fatalf("list_deps should report index stats: %q", out)
	}
	empty, _ := Run(Env{}, "list_deps", nil)
	if !strings.Contains(empty, "未配置依赖源") {
		t.Fatalf("empty list_deps output: %q", empty)
	}
}

func TestSearchDep(t *testing.T) {
	env := testEnv(t)
	out, isErr := Run(env, "search_code", map[string]any{
		"query": "DepOne", "dep": "lib",
	})
	if isErr {
		t.Fatalf("search dep failed: %q", out)
	}
	if !strings.Contains(out, "dep:lib/lib.go") || !strings.Contains(out, "DepOne") {
		t.Fatalf("search dep output: %q", out)
	}
	// Unknown dep names are errors that list the available names.
	out, isErr = Run(env, "search_code", map[string]any{"query": "x", "dep": "other"})
	if !isErr || !strings.Contains(out, "lib") {
		t.Fatalf("unknown dep output: %q", out)
	}
}

func TestSearchAllMergesAndTagsOrigin(t *testing.T) {
	env := testEnv(t)
	// No project index: dep hits still surface with the origin tag.
	out, isErr := Run(env, "search_code", map[string]any{"query": "DepTwo", "dep": "all"})
	if isErr {
		t.Fatalf("search all failed: %q", out)
	}
	if !strings.Contains(out, "dep:lib/lib.go") || !strings.Contains(out, "· lib") {
		t.Fatalf("search all output: %q", out)
	}
}

func TestSearchProjectUnaffectedWithoutDep(t *testing.T) {
	env := testEnv(t)
	// Without a project index and without dep, the old message stays.
	out, _ := Run(env, "search_code", map[string]any{"query": "DepOne"})
	if !strings.Contains(out, "当前没有可用的代码索引") {
		t.Fatalf("project search without index: %q", out)
	}
}

func TestProjectInfoGitLine(t *testing.T) {
	root := t.TempDir()
	makeGitRepo(t, root, driftHash, nil)
	depList, _ := testDeps(t)
	env := Env{Root: root, Deps: depList}
	out, isErr := Run(env, "project_info", nil)
	if isErr {
		t.Fatalf("project_info failed: %q", out)
	}
	if !strings.Contains(out, "Git：分支 main @ "+driftHash[:7]) {
		t.Fatalf("project_info git line: %q", out)
	}

	// Not a git repo: no git line at all.
	env.Root = t.TempDir()
	out, _ = Run(env, "project_info", nil)
	if strings.Contains(out, "Git：") {
		t.Fatalf("non-repo project_info should omit the git line: %q", out)
	}
}

func TestSearchDepSnapshotMode(t *testing.T) {
	depList, _ := testDeps(t)
	userData := t.TempDir()
	builder := deps.NewIndexManager(userData)
	env := Env{Deps: depList, DepIdx: builder}
	waitForBuild(t, env)
	builder.Close()

	readonly := deps.NewSnapshotIndexManager(filepath.Join(userData, "index"))
	roEnv := Env{Deps: depList, DepIdx: readonly}
	out, isErr := Run(roEnv, "search_code", map[string]any{"query": "DepOne", "dep": "lib"})
	if isErr {
		t.Fatalf("snapshot search failed: %q", out)
	}
	if !strings.Contains(out, "dep:lib/lib.go") {
		t.Fatalf("snapshot search output: %q", out)
	}
	// Missing snapshot → informative message; direct reads still work.
	missing := Env{
		Deps:   []deps.Dependency{{Name: "gone", Path: filepath.Join(t.TempDir(), "gone"), Scope: "project"}},
		DepIdx: deps.NewSnapshotIndexManager(filepath.Join(userData, "index")),
	}
	out, _ = Run(missing, "search_code", map[string]any{"query": "x", "dep": "gone"})
	if !strings.Contains(out, "没有可用的索引快照") {
		t.Fatalf("missing snapshot output: %q", out)
	}
}

func TestDepReadScope(t *testing.T) {
	depList, _ := testDeps(t)
	env := Env{Deps: depList}
	out, isErr := Run(env, "read_scope", map[string]any{
		"path": "dep:lib/lib.go", "startLine": 0.0, "endLine": 2.0,
	})
	if isErr {
		t.Fatalf("dep read_scope failed: %q", out)
	}
	if !strings.Contains(out, "DepOne") || !strings.Contains(out, "dep:lib/lib.go") {
		t.Fatalf("dep read_scope output: %q", out)
	}
	// Unknown dep lists the available names.
	out, isErr = Run(env, "read_scope", map[string]any{
		"path": "dep:other/lib.go", "startLine": 0.0, "endLine": 1.0,
	})
	if !isErr || !strings.Contains(out, "lib") {
		t.Fatalf("unknown dep output: %q", out)
	}
	// Sensitive files inside a dep root stay denied.
	if err := os.WriteFile(filepath.Join(depList[0].Path, ".env"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	out, isErr = Run(env, "read_scope", map[string]any{
		"path": "dep:lib/.env", "startLine": 0.0, "endLine": 0.0,
	})
	if !isErr || !strings.Contains(out, "拒绝") {
		t.Fatalf("sensitive dep file not denied: %q", out)
	}
	// Path escapes are denied.
	out, isErr = Run(env, "read_scope", map[string]any{
		"path": "dep:lib/../../etc/passwd", "startLine": 0.0, "endLine": 1.0,
	})
	if !isErr || !strings.Contains(out, "路径越界") {
		t.Fatalf("path escape not denied: %q", out)
	}
	// The 400-line cap applies to dep reads too.
	out, isErr = Run(env, "read_scope", map[string]any{
		"path": "dep:lib/lib.go", "startLine": 0.0, "endLine": 500.0,
	})
	if !isErr || !strings.Contains(out, "400") {
		t.Fatalf("line cap not applied: %q", out)
	}
}

func TestDepGetSymbols(t *testing.T) {
	depList, _ := testDeps(t)
	env := Env{Deps: depList}
	out, isErr := Run(env, "get_symbols", map[string]any{"path": "dep:lib/lib.go"})
	if isErr {
		t.Fatalf("dep get_symbols failed: %q", out)
	}
	if !strings.Contains(out, "DepOne") || !strings.Contains(out, "dep:lib/lib.go") {
		t.Fatalf("dep get_symbols output: %q", out)
	}
	if _, isErr = Run(env, "get_symbols", map[string]any{"path": "dep:lib/unknown.txt"}); !isErr {
		t.Fatal("unsupported dep file type should fail")
	}
}

func TestProjectInfoCountsDeps(t *testing.T) {
	env := testEnv(t)
	out, isErr := Run(env, "project_info", nil)
	if isErr {
		t.Fatalf("project_info failed: %q", out)
	}
	if !strings.Contains(out, "依赖源：1 个") {
		t.Fatalf("project_info output: %q", out)
	}
}

func TestSplitDepPath(t *testing.T) {
	cases := []struct {
		in        string
		name, rel string
		ok        bool
	}{
		{"dep:lib/src/a.ts", "lib", "src/a.ts", true},
		{"dep:lib/a.ts", "lib", "a.ts", true},
		{"src/a.ts", "", "", false},
		{"dep:", "", "", false},
		{"dep:lib/", "", "", false},
		{"dep:/a.ts", "", "", false},
	}
	for _, c := range cases {
		name, rel, ok := splitDepPath(c.in)
		if ok != c.ok || name != c.name || rel != c.rel {
			t.Fatalf("splitDepPath(%q) = (%q, %q, %v), want (%q, %q, %v)",
				c.in, name, rel, ok, c.name, c.rel, c.ok)
		}
	}
}
