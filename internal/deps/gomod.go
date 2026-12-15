package deps

// Go module support: parse a project's go.mod requires, infer dependency
// sources from the local module cache (GOMODCACHE), and read a checkout's
// module path. Inferred sources are version-pinned directories inside the
// module cache only — they never point at arbitrary paths, so they bypass the
// project-config trust flow by construction.

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// GoModCacheDir returns the local module cache: $GOMODCACHE when set, else
// the default $HOME/go/pkg/mod (empty when the home dir is unknown).
func GoModCacheDir() string {
	if cache := strings.TrimSpace(os.Getenv("GOMODCACHE")); cache != "" {
		return cache
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, "go", "pkg", "mod")
}

// ParseGoRequires reads <root>/go.mod and returns module path → version for
// every require entry (direct and indirect). A missing or unparsable go.mod
// returns nil.
func ParseGoRequires(root string) map[string]string {
	if root == "" {
		return nil
	}
	data, err := os.ReadFile(filepath.Join(root, "go.mod"))
	if err != nil {
		return nil
	}
	out := map[string]string{}
	inBlock := false
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "//") {
			continue
		}
		if inBlock {
			if strings.HasSuffix(line, ")") {
				line = strings.TrimSuffix(strings.TrimSpace(line), ")")
				inBlock = false
			}
			fields := strings.Fields(line)
			if len(fields) >= 2 && isModulePath(fields[0]) && isVersion(fields[1]) {
				out[fields[0]] = fields[1]
			}
			continue
		}
		if strings.HasPrefix(line, "require (") {
			inBlock = true
			continue
		}
		if rest, ok := strings.CutPrefix(line, "require "); ok {
			fields := strings.Fields(rest)
			if len(fields) >= 2 && isModulePath(fields[0]) && isVersion(fields[1]) {
				out[fields[0]] = fields[1]
			}
		}
	}
	return out
}

// GoModulePath reads a dependency checkout's module path (empty when it has
// no go.mod or no module directive).
func GoModulePath(depRoot string) string {
	if depRoot == "" {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(depRoot, "go.mod"))
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if rest, ok := strings.CutPrefix(line, "module "); ok {
			module := strings.TrimSpace(rest)
			if isModulePath(module) {
				return module
			}
			return ""
		}
	}
	return ""
}

// InferGoDeps maps a project's go.mod requires onto module-cache checkouts
// ($GOMODCACHE/<module>@<version>). Only existing cache directories are
// returned; scope is "gomod". Names derive from the module path's last
// segment (with the parent segment as a disambiguator on collisions).
func InferGoDeps(root string) []Dependency {
	requires := ParseGoRequires(root)
	if len(requires) == 0 {
		return nil
	}
	cache := GoModCacheDir()
	if cache == "" {
		return nil
	}
	mods := make([]string, 0, len(requires))
	for mod := range requires {
		mods = append(mods, mod)
	}
	sort.Strings(mods)
	taken := map[string]bool{}
	out := []Dependency{}
	for _, mod := range mods {
		dir := filepath.Join(cache, mod+"@"+requires[mod])
		if info, err := os.Stat(dir); err != nil || !info.IsDir() {
			continue
		}
		name := inferGoName(mod, taken)
		if name == "" {
			continue
		}
		taken[name] = true
		out = append(out, Dependency{Name: name, Path: dir, Scope: "gomod"})
	}
	return out
}

// inferGoName derives a unique dependency name from a module path: the last
// path segment, skipping bare major-version segments (e.g. "foo/v2" → "foo");
// on collision the parent segment is prepended ("x-tools"), and an empty name
// means skip.
func inferGoName(module string, taken map[string]bool) string {
	segments := strings.Split(strings.Trim(module, "/"), "/")
	if len(segments) == 0 {
		return ""
	}
	base := segments[len(segments)-1]
	if isMajorSegment(base) && len(segments) >= 2 {
		base = segments[len(segments)-2]
	}
	if !isModulePath(base) || taken[base] {
		if len(segments) >= 2 {
			parent := segments[len(segments)-2]
			if isMajorSegment(segments[len(segments)-1]) && len(segments) >= 3 {
				parent = segments[len(segments)-3]
			}
			joined := parent + "-" + base
			if isModulePath(joined) && !taken[joined] {
				return joined
			}
		}
		return ""
	}
	return base
}

func isMajorSegment(segment string) bool {
	if len(segment) < 2 || segment[0] != 'v' {
		return false
	}
	for _, r := range segment[1:] {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func isModulePath(s string) bool {
	if s == "" || strings.ContainsAny(s, " \t") {
		return false
	}
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case r == '.' || r == '-' || r == '_' || r == '~' || r == '/' || r == '+' || r == ':':
		default:
			return false
		}
	}
	return true
}

func isVersion(s string) bool {
	return strings.HasPrefix(s, "v") && len(s) > 1 && !strings.ContainsAny(s, " \t")
}
