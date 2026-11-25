package app

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const pathOutputMarker = "__GUANZHAO_PATH__"

// InitPathEnv merges the login shell's PATH into the process PATH. GUI launches on
// macOS inherit launchd's minimal PATH, which does not include Homebrew, cargo, nvm,
// or other toolchains added by shell rc files; without this, language servers
// installed by the user are reported as missing. The process PATH keeps its order
// (so terminal launches and virtualenvs are unaffected) and only missing entries
// are appended.
func InitPathEnv() {
	if runtime.GOOS == "windows" {
		return
	}
	loginPath := loginShellPath()
	sources := make([]string, 0, 2)
	if loginPath != "" {
		sources = append(sources, loginPath)
	}
	sources = append(sources, strings.Join(defaultBinDirs(), string(os.PathListSeparator)))
	merged := mergePath(os.Getenv("PATH"), sources...)
	if merged != "" && merged != os.Getenv("PATH") {
		_ = os.Setenv("PATH", merged)
	}
}

// loginShellPath asks the user's login shell for its PATH. Interactive login shells
// load rc files where most toolchains add their bin dirs.
func loginShellPath() string {
	shell := os.Getenv("SHELL")
	if shell == "" {
		shell = "/bin/zsh"
		if _, err := os.Stat(shell); err != nil {
			shell = "/bin/sh"
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	script := `printf '%s' "` + pathOutputMarker + `${PATH}` + pathOutputMarker + `"`
	out, err := exec.CommandContext(ctx, shell, "-ilc", script).Output()
	if err != nil {
		return ""
	}
	return parseMarkedPath(string(out))
}

// parseMarkedPath extracts the PATH value between markers, ignoring messages that
// shell rc files print to stdout.
func parseMarkedPath(out string) string {
	start := strings.Index(out, pathOutputMarker)
	if start < 0 {
		return ""
	}
	rest := out[start+len(pathOutputMarker):]
	end := strings.Index(rest, pathOutputMarker)
	if end < 0 {
		return ""
	}
	path := strings.TrimSpace(rest[:end])
	if path == "" {
		return ""
	}
	return path
}

// defaultBinDirs covers the common install locations when the shell probe fails.
func defaultBinDirs() []string {
	home, _ := os.UserHomeDir()
	candidates := []string{"/opt/homebrew/bin", "/usr/local/bin"}
	if home != "" {
		candidates = append(candidates,
			filepath.Join(home, ".local", "bin"),
			filepath.Join(home, ".cargo", "bin"),
			filepath.Join(home, "go", "bin"),
		)
	}
	dirs := make([]string, 0, len(candidates))
	for _, dir := range candidates {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			dirs = append(dirs, dir)
		}
	}
	return dirs
}

// mergePath appends the entries of sources that are not already in current.
func mergePath(current string, sources ...string) string {
	seen := map[string]bool{}
	out := make([]string, 0, 32)
	add := func(path string) {
		for _, dir := range strings.Split(path, string(os.PathListSeparator)) {
			dir = strings.TrimSpace(dir)
			if dir == "" || seen[dir] {
				continue
			}
			seen[dir] = true
			out = append(out, dir)
		}
	}
	add(current)
	for _, source := range sources {
		add(source)
	}
	return strings.Join(out, string(os.PathListSeparator))
}
