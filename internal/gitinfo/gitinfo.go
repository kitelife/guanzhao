package gitinfo

// Git repository info for the opened project. Tier-1 fields (branch, HEAD hash,
// remote URL) come from reading .git files directly — no git binary required;
// tier-2 fields (commit titles, dirty state) shell out to git when available
// and degrade silently otherwise.

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"dev.guanzhao.app/internal/model"
)

// gitTimeout bounds each git subcommand so a huge repo cannot stall the caller.
const gitTimeout = 3 * time.Second

// Info reads the git repository state at root; ok is false when root is empty
// or not a git work tree. The result is safe to cache per project switch.
func Info(root string) (model.GitRepoInfo, bool) {
	gitDir, ok := resolveGitDir(root)
	if !ok {
		return model.GitRepoInfo{}, false
	}
	info := model.GitRepoInfo{}
	head, err := os.ReadFile(filepath.Join(gitDir, "HEAD"))
	if err != nil {
		return model.GitRepoInfo{}, false
	}
	ref := strings.TrimSpace(string(head))
	if name, isRef := strings.CutPrefix(ref, "ref: "); isRef {
		info.Branch = strings.TrimPrefix(name, "refs/heads/")
		info.CommitHash = shortHash(resolveRef(gitDir, name))
	} else {
		info.Detached = true
		info.CommitHash = shortHash(ref)
	}
	info.RemoteURL = remoteOriginURL(filepath.Join(gitDir, "config"))
	fillFromGit(root, &info)
	return info, true
}

// HeadShort returns the HEAD commit short hash of the repo at root
// (empty when root is not a git work tree).
func HeadShort(root string) string {
	gitDir, ok := resolveGitDir(root)
	if !ok {
		return ""
	}
	head, err := os.ReadFile(filepath.Join(gitDir, "HEAD"))
	if err != nil {
		return ""
	}
	ref := strings.TrimSpace(string(head))
	if name, isRef := strings.CutPrefix(ref, "ref: "); isRef {
		return shortHash(resolveRef(gitDir, name))
	}
	return shortHash(ref)
}

// resolveGitDir locates the .git directory (worktrees and submodules keep it
// behind a "gitdir: <path>" pointer file).
func resolveGitDir(root string) (string, bool) {
	if root == "" {
		return "", false
	}
	dot := filepath.Join(root, ".git")
	if stat, err := os.Stat(dot); err == nil {
		if stat.IsDir() {
			return dot, true
		}
		data, err := os.ReadFile(dot)
		if err != nil {
			return "", false
		}
		if dir, ok := strings.CutPrefix(strings.TrimSpace(string(data)), "gitdir: "); ok {
			if !filepath.IsAbs(dir) {
				dir = filepath.Join(root, dir)
			}
			if st, err := os.Stat(dir); err == nil && st.IsDir() {
				return dir, true
			}
		}
	}
	return "", false
}

// resolveRef reads a ref's commit hash from .git/refs or packed-refs
// (empty when the ref cannot be resolved).
func resolveRef(gitDir, refName string) string {
	if data, err := os.ReadFile(filepath.Join(gitDir, filepath.FromSlash(refName))); err == nil {
		return strings.TrimSpace(string(data))
	}
	packed, err := os.ReadFile(filepath.Join(gitDir, "packed-refs"))
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(packed), "\n") {
		line = strings.TrimSpace(line)
		if hash, rest, ok := strings.Cut(line, " "); ok && strings.TrimSpace(rest) == refName {
			return hash
		}
	}
	return ""
}

// remoteOriginURL extracts remote "origin"'s URL from the git config file
// (empty when unset or the config is missing).
func remoteOriginURL(configPath string) string {
	data, err := os.ReadFile(configPath)
	if err != nil {
		return ""
	}
	inOrigin := false
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			inOrigin = line == `[remote "origin"]`
			continue
		}
		if inOrigin {
			if key, value, ok := strings.Cut(line, "="); ok && strings.EqualFold(strings.TrimSpace(key), "url") {
				return strings.TrimSpace(value)
			}
		}
	}
	return ""
}

// fillFromGit fills tier-2 fields through the git binary (no-op without git).
func fillFromGit(root string, info *model.GitRepoInfo) {
	git, err := exec.LookPath("git")
	if err != nil {
		return
	}
	if out, ok := runGit(git, root, "status", "--porcelain"); ok {
		files := 0
		for _, line := range strings.Split(out, "\n") {
			if strings.TrimSpace(line) != "" {
				files++
			}
		}
		dirty := files > 0
		info.Dirty = &dirty
		info.DirtyFiles = files
	}
	if out, ok := runGit(git, root, "log", "-5", "--pretty=%h%x1f%s"); ok {
		commits := []model.GitCommit{}
		for _, line := range strings.Split(strings.TrimRight(out, "\n"), "\n") {
			hash, title, found := strings.Cut(line, "\x1f")
			if !found || strings.TrimSpace(hash) == "" {
				continue
			}
			commits = append(commits, model.GitCommit{Hash: strings.TrimSpace(hash), Title: title})
		}
		if len(commits) > 0 {
			info.CommitTitle = commits[0].Title
			info.RecentCommits = commits
		}
	}
}

func runGit(git, root string, args ...string) (string, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), gitTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, git, append([]string{"-C", root}, args...)...)
	out, err := cmd.Output()
	if err != nil {
		return "", false
	}
	return string(out), true
}

// shortHash truncates to the usual 7-char abbreviation.
func shortHash(hash string) string {
	hash = strings.TrimSpace(hash)
	if len(hash) > 7 {
		return hash[:7]
	}
	return hash
}
