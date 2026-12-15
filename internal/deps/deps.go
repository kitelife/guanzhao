package deps

// Dependency sources: app-level (preferences.json) and project-level
// (<root>/.guanzhao/deps.json) configs merge into the "dep:<name>/..." path
// namespace exposed to the read-only tools. Project-level configs require a
// one-time trust confirmation (per project root) before they take effect.

import (
	"crypto/sha1"
	"dev.guanzhao.app/internal/model"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// ProjectConfigFile is the project-level dependency config, relative to the project root.
const ProjectConfigFile = ".guanzhao/deps.json"

// MaxDeps caps the merged dependency list (global + project).
const MaxDeps = 64

// MaxNameLen caps a dependency name.
const MaxNameLen = 64

type projectConfigFile struct {
	Dependencies []model.DependencyConfig `json:"dependencies"`
}

type trustFile struct {
	Trusted map[string]bool `json:"trusted"`
}

// Store resolves the merged dependency list for a project root and records
// per-project trust decisions.
type Store struct {
	mu       sync.Mutex
	userData string
	// global returns the app-level dependency config (from preferences).
	global func() []model.DependencyConfig
}

// NewStore creates the store; global may be nil (no app-level deps).
func NewStore(userData string, global func() []model.DependencyConfig) *Store {
	return &Store{userData: userData, global: global}
}

// ValidateName checks a dependency name (non-empty, no '/' or ':', bounded length).
func ValidateName(name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return errors.New("依赖名不能为空")
	}
	if len(name) > MaxNameLen {
		return fmt.Errorf("依赖名不能超过 %d 个字符", MaxNameLen)
	}
	if strings.ContainsAny(name, "/:") || strings.Contains(name, "\\") {
		return errors.New("依赖名不能包含 / : \\")
	}
	return nil
}

// ExpandPath expands a leading ~ and makes the path absolute against base
// (empty base keeps relative paths as-is).
func ExpandPath(path, base string) string {
	path = strings.TrimSpace(path)
	if path == "" {
		return ""
	}
	if path == "~" {
		if home, err := os.UserHomeDir(); err == nil {
			return home
		}
		return path
	}
	if strings.HasPrefix(path, "~/") || strings.HasPrefix(path, "~\\") {
		if home, err := os.UserHomeDir(); err == nil {
			path = filepath.Join(home, path[2:])
		}
	}
	if !filepath.IsAbs(path) && base != "" {
		path = filepath.Join(base, path)
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return path
	}
	return abs
}

// ValidatePath checks that a dependency root is an existing directory that is
// neither the filesystem root nor the user's home directory itself.
func ValidatePath(path string) error {
	if path == "" {
		return errors.New("依赖路径不能为空")
	}
	if filepath.Clean(path) == string(filepath.Separator) || filepath.Clean(path) == "/" {
		return errors.New("依赖路径不能是文件系统根目录")
	}
	if home, err := os.UserHomeDir(); err == nil && filepath.Clean(path) == filepath.Clean(home) {
		return errors.New("依赖路径不能是用户主目录本身")
	}
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("依赖路径不可访问: %v", err)
	}
	if !info.IsDir() {
		return errors.New("依赖路径必须是目录")
	}
	return nil
}

// Validate checks one dependency entry (name and root path).
func Validate(dep model.DependencyConfig) error {
	if err := ValidateName(dep.Name); err != nil {
		return err
	}
	return ValidatePath(dep.Path)
}

// ReadProjectConfig reads <root>/.guanzhao/deps.json; relative paths resolve
// against the project root. A missing file returns (nil, nil).
func ReadProjectConfig(root string) ([]model.DependencyConfig, error) {
	if root == "" {
		return nil, nil
	}
	data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(ProjectConfigFile)))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var parsed projectConfigFile
	if err := json.Unmarshal(data, &parsed); err != nil {
		return nil, fmt.Errorf("%s 格式错误: %v", ProjectConfigFile, err)
	}
	out := make([]model.DependencyConfig, 0, len(parsed.Dependencies))
	for _, dep := range parsed.Dependencies {
		dep.Name = strings.TrimSpace(dep.Name)
		dep.Path = ExpandPath(dep.Path, root)
		out = append(out, dep)
	}
	return out, nil
}

// WriteProjectConfig writes <root>/.guanzhao/deps.json (paths stored as given).
func WriteProjectConfig(root string, list []model.DependencyConfig) error {
	if root == "" {
		return errors.New("工作区未打开")
	}
	if len(list) > MaxDeps {
		return fmt.Errorf("依赖数量不能超过 %d 个", MaxDeps)
	}
	payload, err := json.MarshalIndent(projectConfigFile{Dependencies: list}, "", "  ")
	if err != nil {
		return err
	}
	file := filepath.Join(root, filepath.FromSlash(ProjectConfigFile))
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	tmp := file + ".tmp"
	if err := os.WriteFile(tmp, append(payload, '\n'), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, file)
}

func trustPath(userData string) string {
	return filepath.Join(userData, "trusted-deps.json")
}

func rootKey(root string) string {
	sum := sha1.Sum([]byte(root))
	return hex.EncodeToString(sum[:])[:16]
}

func (s *Store) loadTrustLocked() map[string]bool {
	trusted := map[string]bool{}
	if s.userData == "" {
		return trusted
	}
	data, err := os.ReadFile(trustPath(s.userData))
	if err != nil {
		return trusted
	}
	var parsed trustFile
	if json.Unmarshal(data, &parsed) == nil && parsed.Trusted != nil {
		return parsed.Trusted
	}
	return trusted
}

func (s *Store) saveTrustLocked(trusted map[string]bool) {
	if s.userData == "" {
		return
	}
	payload, err := json.MarshalIndent(trustFile{Trusted: trusted}, "", "  ")
	if err != nil {
		return
	}
	file := trustPath(s.userData)
	_ = os.MkdirAll(filepath.Dir(file), 0o755)
	tmp := file + ".tmp"
	if os.WriteFile(tmp, append(payload, '\n'), 0o644) == nil {
		_ = os.Rename(tmp, file)
	}
}

// Trusted reports whether the project's deps.json has been confirmed.
func (s *Store) Trusted(root string) bool {
	if root == "" {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadTrustLocked()[rootKey(root)]
}

// SetTrusted records (or withdraws, when trusted is false) the confirmation of
// a project's deps.json.
func (s *Store) SetTrusted(root string, trusted bool) error {
	if root == "" {
		return errors.New("工作区未打开")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	all := s.loadTrustLocked()
	if trusted {
		all[rootKey(root)] = true
	} else {
		delete(all, rootKey(root))
	}
	s.saveTrustLocked(all)
	return nil
}

// HasProjectConfig reports whether the project carries a deps.json.
func HasProjectConfig(root string) bool {
	if root == "" {
		return false
	}
	_, err := os.Stat(filepath.Join(root, filepath.FromSlash(ProjectConfigFile)))
	return err == nil
}

// NeedsTrust reports whether the project's deps.json exists but is unconfirmed.
func (s *Store) NeedsTrust(root string) bool {
	if !HasProjectConfig(root) {
		return false
	}
	return !s.Trusted(root)
}

// ProjectView returns the current project's dependency configuration state for
// the settings page / trust dialog.
func (s *Store) ProjectView(root string) model.ProjectDepsView {
	view := model.ProjectDepsView{RootPath: root, Deps: []model.DependencyView{}}
	project, err := ReadProjectConfig(root)
	if err != nil {
		return view
	}
	view.NeedsTrust = s.NeedsTrust(root)
	view.Trusted = s.Trusted(root)
	if view.NeedsTrust {
		// Unconfirmed configs are listed for review but stay inactive.
		for _, dep := range project {
			view.Deps = append(view.Deps, model.DependencyView{
				Name: dep.Name, Path: dep.Path, Scope: "project", Available: dirExists(dep.Path),
			})
		}
		return view
	}
	for _, dep := range s.Resolve(root) {
		view.Deps = append(view.Deps, model.DependencyView{
			Name: dep.Name, Path: dep.Path, Scope: dep.Scope, Available: dirExists(dep.Path),
		})
	}
	return view
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

// Dependency is one merged dependency source (Scope is "global" or "project").
type Dependency struct {
	Name  string
	Path  string
	Scope string
}

// Resolve merges global and project configs for a project root: project entries
// override global entries with the same name; unconfirmed project configs are
// ignored. Invalid entries (bad name/path) are dropped. Go projects also get
// sources inferred from go.mod requires mapped onto the module cache — these
// bypass the trust flow because they can only point at version-pinned
// directories inside GOMODCACHE, never at arbitrary paths. Configured names
// always win over inferred ones.
func (s *Store) Resolve(root string) []Dependency {
	s.mu.Lock()
	globalFn := s.global
	s.mu.Unlock()

	merged := map[string]Dependency{}
	order := []string{}
	add := func(dep model.DependencyConfig, scope string) {
		name := strings.TrimSpace(dep.Name)
		if err := ValidateName(name); err != nil {
			return
		}
		path := ExpandPath(dep.Path, root)
		if err := ValidatePath(path); err != nil {
			return
		}
		if _, exists := merged[name]; !exists {
			order = append(order, name)
		}
		merged[name] = Dependency{Name: name, Path: path, Scope: scope}
	}

	if globalFn != nil {
		for _, dep := range globalFn() {
			add(dep, "global")
		}
	}
	if root != "" && !s.NeedsTrust(root) {
		if project, err := ReadProjectConfig(root); err == nil {
			for _, dep := range project {
				add(dep, "project")
			}
		}
	}
	if root != "" {
		for _, dep := range InferGoDeps(root) {
			if _, exists := merged[dep.Name]; !exists && len(order) < MaxDeps {
				order = append(order, dep.Name)
				merged[dep.Name] = dep
			}
		}
	}
	out := make([]Dependency, 0, len(order))
	for _, name := range order {
		if len(out) >= MaxDeps {
			break
		}
		out = append(out, merged[name])
	}
	return out
}

// LoadEnvConfig parses a GUANZHAO_DEPS-style JSON array (used by the MCP
// subprocess to receive the app's merged dependency list).
func LoadEnvConfig(raw string) []model.DependencyConfig {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var list []model.DependencyConfig
	if json.Unmarshal([]byte(raw), &list) != nil {
		return nil
	}
	return list
}
