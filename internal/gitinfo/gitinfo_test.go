package gitinfo

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const testHash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

// makeRepo builds a fake .git whose HEAD resolves to testHash.
func makeRepo(t *testing.T, head string) string {
	t.Helper()
	root := t.TempDir()
	git := filepath.Join(root, ".git")
	if err := os.MkdirAll(filepath.Join(git, "refs", "heads"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(git, "HEAD"), []byte(head), 0o644); err != nil {
		t.Fatal(err)
	}
	if strings.HasPrefix(head, "ref: ") {
		name := strings.TrimSpace(strings.TrimPrefix(head, "ref: "))
		refFile := filepath.Join(git, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(refFile), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(refFile, []byte(testHash+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

func TestInfoTier1(t *testing.T) {
	tests := []struct {
		name       string
		head       string
		branch     string
		detached   bool
		commitHash string
	}{
		{"分支 HEAD", "ref: refs/heads/main\n", "main", false, testHash[:7]},
		{"嵌套分支名", "ref: refs/heads/feature/x\n", "feature/x", false, testHash[:7]},
		{"游离 HEAD", testHash + "\n", "", true, testHash[:7]},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			root := makeRepo(t, tt.head)
			info, ok := Info(root)
			if !ok {
				t.Fatal("应识别为 git 仓库")
			}
			if info.Branch != tt.branch || info.Detached != tt.detached || info.CommitHash != tt.commitHash {
				t.Fatalf("got branch=%q detached=%v hash=%q", info.Branch, info.Detached, info.CommitHash)
			}
		})
	}
}

func TestInfoPackedRefs(t *testing.T) {
	root := t.TempDir()
	git := filepath.Join(root, ".git")
	if err := os.MkdirAll(filepath.Join(git, "refs", "heads"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(git, "HEAD"), []byte("ref: refs/heads/dev\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	packed := "# pack-refs with: peeled fully-peeled sorted\n" +
		testHash + " refs/heads/dev\n" +
		"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb refs/heads/other\n"
	if err := os.WriteFile(filepath.Join(git, "packed-refs"), []byte(packed), 0o644); err != nil {
		t.Fatal(err)
	}
	info, ok := Info(root)
	if !ok {
		t.Fatal("应识别为 git 仓库")
	}
	if info.Branch != "dev" || info.CommitHash != testHash[:7] {
		t.Fatalf("packed-refs 解析：branch=%q hash=%q", info.Branch, info.CommitHash)
	}
}

func TestInfoRemoteURL(t *testing.T) {
	root := makeRepo(t, "ref: refs/heads/main\n")
	config := "[core]\n\trepositoryformatversion = 0\n" +
		"[remote \"origin\"]\n\turl = git@github.com:user/repo.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n" +
		"[remote \"upstream\"]\n\turl = https://example.com/other/repo.git\n"
	if err := os.WriteFile(filepath.Join(root, ".git", "config"), []byte(config), 0o644); err != nil {
		t.Fatal(err)
	}
	info, _ := Info(root)
	if info.RemoteURL != "git@github.com:user/repo.git" {
		t.Fatalf("origin url: %q", info.RemoteURL)
	}
}

func TestInfoNotARepo(t *testing.T) {
	if _, ok := Info(""); ok {
		t.Fatal("空根目录不应识别为 git 仓库")
	}
	if _, ok := Info(t.TempDir()); ok {
		t.Fatal("普通目录不应识别为 git 仓库")
	}
}

func TestInfoWorktreePointer(t *testing.T) {
	// A linked worktree keeps .git as a "gitdir: <path>" pointer file.
	main := makeRepo(t, "ref: refs/heads/main\n")
	work := t.TempDir()
	gitDir := filepath.Join(main, ".git", "worktrees", "wt")
	if err := os.MkdirAll(filepath.Join(gitDir, "refs", "heads"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(gitDir, "HEAD"), []byte("ref: refs/heads/wt\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(gitDir, "refs", "heads", "wt"), []byte(testHash+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	pointer := "gitdir: " + gitDir + "\n"
	if err := os.WriteFile(filepath.Join(work, ".git"), []byte(pointer), 0o644); err != nil {
		t.Fatal(err)
	}
	info, ok := Info(work)
	if !ok {
		t.Fatal("worktree 应识别为 git 仓库")
	}
	if info.Branch != "wt" || info.CommitHash != testHash[:7] {
		t.Fatalf("worktree 解析：branch=%q hash=%q", info.Branch, info.CommitHash)
	}
}

func TestInfoWithRealGit(t *testing.T) {
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("PATH 中没有 git，跳过 tier-2 测试")
	}
	root := t.TempDir()
	run := func(args ...string) string {
		t.Helper()
		cmd := exec.Command(git, args...)
		cmd.Dir = root
		cmd.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
		return string(out)
	}
	run("init", "--initial-branch=main")
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", ".")
	run("commit", "-m", "首次提交")
	info, ok := Info(root)
	if !ok {
		t.Fatal("应识别为 git 仓库")
	}
	if info.Branch != "main" {
		t.Fatalf("branch: %q", info.Branch)
	}
	if info.CommitTitle != "首次提交" {
		t.Fatalf("commit title: %q", info.CommitTitle)
	}
	if info.Dirty == nil || *info.Dirty {
		t.Fatalf("工作区应为干净：dirty=%v", info.Dirty)
	}
	if len(info.RecentCommits) != 1 || info.RecentCommits[0].Title != "首次提交" {
		t.Fatalf("recent commits: %+v", info.RecentCommits)
	}
	if err := os.WriteFile(filepath.Join(root, "b.txt"), []byte("b\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	info, _ = Info(root)
	if info.Dirty == nil || !*info.Dirty || info.DirtyFiles != 1 {
		t.Fatalf("工作区应有 1 项改动：dirty=%v files=%d", info.Dirty, info.DirtyFiles)
	}
}

func TestHeadShort(t *testing.T) {
	if got := HeadShort(makeRepo(t, "ref: refs/heads/main\n")); got != testHash[:7] {
		t.Fatalf("HeadShort: %q", got)
	}
	if got := HeadShort(t.TempDir()); got != "" {
		t.Fatalf("非 git 目录应返回空: %q", got)
	}
}
