package deps

import (
	"os"
	"path/filepath"
	"testing"

	"dev.guanzhao.app/internal/model"
)

func writeProjectConfig(t *testing.T, root string, deps []model.DependencyConfig) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(root, ".guanzhao"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := WriteProjectConfig(root, deps); err != nil {
		t.Fatal(err)
	}
}

func TestValidatePath(t *testing.T) {
	home, _ := os.UserHomeDir()
	dir := t.TempDir()
	file := filepath.Join(dir, "file.txt")
	if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	bad := []string{"", "/", home, file, filepath.Join(dir, "missing")}
	for _, path := range bad {
		if err := ValidatePath(path); err == nil {
			t.Fatalf("ValidatePath(%q) should fail", path)
		}
	}
	if err := ValidatePath(dir); err != nil {
		t.Fatalf("ValidatePath(dir) failed: %v", err)
	}
}

func TestValidateName(t *testing.T) {
	for _, name := range []string{"", "a/b", "a:b", "a\\b"} {
		if err := ValidateName(name); err == nil {
			t.Fatalf("ValidateName(%q) should fail", name)
		}
	}
	if err := ValidateName("mygo"); err != nil {
		t.Fatalf("ValidateName(mygo) failed: %v", err)
	}
}

func TestResolveMergesGlobalAndProject(t *testing.T) {
	dir := t.TempDir()
	globalDep := filepath.Join(dir, "global-lib")
	projectDep := filepath.Join(dir, "project-lib")
	shared := filepath.Join(dir, "shared-lib")
	for _, d := range []string{globalDep, projectDep, shared} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	root := filepath.Join(dir, "project")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	store := NewStore(t.TempDir(), func() []model.DependencyConfig {
		return []model.DependencyConfig{
			{Name: "global-lib", Path: globalDep},
			{Name: "shared", Path: shared},
		}
	})
	// No project config: global deps only.
	got := store.Resolve(root)
	if len(got) != 2 {
		t.Fatalf("global-only resolve: %+v", got)
	}
	// Project config (unconfirmed) is ignored until trusted.
	writeProjectConfig(t, root, []model.DependencyConfig{
		{Name: "project-lib", Path: projectDep},
		{Name: "shared", Path: shared},
	})
	if !store.NeedsTrust(root) {
		t.Fatal("NeedsTrust should be true before confirmation")
	}
	got = store.Resolve(root)
	if len(got) != 2 {
		t.Fatalf("untrusted project config should not merge: %+v", got)
	}
	// After trust: project overrides global on name conflict.
	if err := store.SetTrusted(root, true); err != nil {
		t.Fatal(err)
	}
	if store.NeedsTrust(root) {
		t.Fatal("NeedsTrust should be false after confirmation")
	}
	got = store.Resolve(root)
	if len(got) != 3 {
		t.Fatalf("merged resolve: %+v", got)
	}
	byName := map[string]Dependency{}
	for _, dep := range got {
		byName[dep.Name] = dep
	}
	if byName["project-lib"].Scope != "project" {
		t.Fatalf("project dep missing: %+v", byName)
	}
	if byName["shared"].Scope != "project" {
		t.Fatalf("project should override global for shared: %+v", byName)
	}
	if byName["global-lib"].Scope != "global" {
		t.Fatalf("global dep missing: %+v", byName)
	}
	// Relative project paths resolve against the project root.
	writeProjectConfig(t, root, []model.DependencyConfig{
		{Name: "project-lib", Path: "./sub/lib"},
	})
	if err := os.MkdirAll(filepath.Join(root, "sub", "lib"), 0o755); err != nil {
		t.Fatal(err)
	}
	got = store.Resolve(root)
	byName = map[string]Dependency{}
	for _, dep := range got {
		byName[dep.Name] = dep
	}
	if byName["project-lib"].Path != filepath.Join(root, "sub", "lib") {
		t.Fatalf("relative path not resolved: %+v", byName)
	}
	// Withdrawn trust disables the project config again.
	if err := store.SetTrusted(root, false); err != nil {
		t.Fatal(err)
	}
	if !store.NeedsTrust(root) {
		t.Fatal("NeedsTrust should return after withdrawal")
	}
}

func TestResolveDropsInvalidEntries(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	valid := filepath.Join(dir, "valid")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(valid, 0o755); err != nil {
		t.Fatal(err)
	}
	store := NewStore(t.TempDir(), nil)
	writeProjectConfig(t, root, []model.DependencyConfig{
		{Name: "valid", Path: valid},
		{Name: "bad-path", Path: filepath.Join(dir, "missing")},
		{Name: "bad/name", Path: valid},
	})
	if err := store.SetTrusted(root, true); err != nil {
		t.Fatal(err)
	}
	got := store.Resolve(root)
	if len(got) != 1 || got[0].Name != "valid" {
		t.Fatalf("invalid entries not dropped: %+v", got)
	}
}

func TestProjectViewReportsTrust(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "project")
	dep := filepath.Join(dir, "lib")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(dep, 0o755); err != nil {
		t.Fatal(err)
	}
	store := NewStore(t.TempDir(), nil)
	if view := store.ProjectView(root); view.NeedsTrust || view.Trusted || len(view.Deps) != 0 {
		t.Fatalf("empty project view: %+v", view)
	}
	writeProjectConfig(t, root, []model.DependencyConfig{{Name: "lib", Path: dep}})
	view := store.ProjectView(root)
	if !view.NeedsTrust || view.Trusted {
		t.Fatalf("untrusted view: %+v", view)
	}
	if len(view.Deps) != 1 || view.Deps[0].Name != "lib" || !view.Deps[0].Available {
		t.Fatalf("untrusted view deps: %+v", view.Deps)
	}
	if err := store.SetTrusted(root, true); err != nil {
		t.Fatal(err)
	}
	view = store.ProjectView(root)
	if view.NeedsTrust || !view.Trusted {
		t.Fatalf("trusted view: %+v", view)
	}
	if len(view.Deps) != 1 || view.Deps[0].Scope != "project" {
		t.Fatalf("trusted view deps: %+v", view.Deps)
	}
}

func TestLoadEnvConfig(t *testing.T) {
	if list := LoadEnvConfig(""); list != nil {
		t.Fatalf("empty env config: %+v", list)
	}
	list := LoadEnvConfig(`[{"name":"a","path":"/tmp/a"},{"name":"b","path":"/tmp/b"}]`)
	if len(list) != 2 || list[1].Name != "b" {
		t.Fatalf("env config: %+v", list)
	}
	if list := LoadEnvConfig(`not json`); list != nil {
		t.Fatalf("invalid env config: %+v", list)
	}
}
