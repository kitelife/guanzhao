package workspace

import (
	"context"
	"dev.guanzhao.app/internal/model"
	"dev.guanzhao.app/internal/symbols"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/egoist/mygo"
)

// MaxReadSize is the largest file read by the app or the read-only tools.
const MaxReadSize = 2 * 1024 * 1024

// MaxListPaths caps the @-mention path listing so a huge checkout cannot stall the UI.
const MaxListPaths = 20000

// Workspace is the service for project lifecycle, the file tree, and ignore rules.
type Workspace struct {
	mu     sync.RWMutex
	root   string
	ignore *IgnoreMatcher
	onOpen func(root string)
}

func New() *Workspace { return &Workspace{ignore: NewIgnoreMatcher("")} }

// SetOnOpen registers the callback run after a workspace is opened.
func (w *Workspace) SetOnOpen(fn func(root string)) {
	w.mu.Lock()
	w.onOpen = fn
	w.mu.Unlock()
}

// Root returns the current project root (empty when no workspace is open).
func (w *Workspace) Root() string {
	w.mu.RLock()
	defer w.mu.RUnlock()
	return w.root
}

// Open opens a project directory; when dir is empty it shows the system directory picker.
// A "cancelled" error means the user cancelled.
func (w *Workspace) Open(ctx context.Context, dir string) (model.OpenResult, error) {
	target := dir
	if target == "" {
		picked, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
			Parent:    mygo.CallerWindow(ctx),
			Title:     "打开项目目录",
			Directory: true,
		})
		if err != nil {
			return model.OpenResult{}, err
		}
		if len(picked) == 0 {
			return model.OpenResult{}, errors.New("cancelled")
		}
		target = picked[0]
	}
	abs, err := filepath.Abs(target)
	if err != nil {
		return model.OpenResult{}, err
	}
	stat, err := os.Stat(abs)
	if err != nil {
		return model.OpenResult{}, err
	}
	if !stat.IsDir() {
		return model.OpenResult{}, errors.New("不是目录: " + abs)
	}
	gitignore, _ := os.ReadFile(filepath.Join(abs, ".gitignore"))
	w.mu.Lock()
	w.root = abs
	w.ignore = NewIgnoreMatcher(string(gitignore))
	w.mu.Unlock()
	if w.onOpen != nil {
		w.onOpen(abs)
	}
	return model.OpenResult{RootPath: abs, Name: filepath.Base(abs)}, nil
}

// SetRoot sets the project root directly inside an MCP subprocess (no dialog).
func (w *Workspace) SetRoot(abs string) {
	gitignore, _ := os.ReadFile(filepath.Join(abs, ".gitignore"))
	w.mu.Lock()
	w.root = abs
	w.ignore = NewIgnoreMatcher(string(gitignore))
	w.mu.Unlock()
}

func (w *Workspace) match() (*IgnoreMatcher, string) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	return w.ignore, w.root
}

func (w *Workspace) resolve(rel string) (string, error) {
	root := w.Root()
	if root == "" {
		return "", errors.New("工作区未打开")
	}
	if rel == "" || rel == "." {
		return root, nil
	}
	abs := filepath.Join(root, filepath.FromSlash(rel))
	clean := filepath.Clean(abs)
	if clean != root && !strings.HasPrefix(clean, root+string(filepath.Separator)) {
		return "", errors.New("路径越界: " + rel)
	}
	return clean, nil
}

// Tree lazily lists a directory (current level only; recursive expansion is driven by
// the renderer on demand).
func (w *Workspace) Tree(rel string) ([]model.FileNode, error) {
	abs, err := w.resolve(rel)
	if err != nil {
		return nil, err
	}
	entries, err := os.ReadDir(abs)
	if err != nil {
		return nil, err
	}
	matcher, _ := w.match()
	nodes := make([]model.FileNode, 0, len(entries))
	for _, e := range entries {
		name := e.Name()
		childRel := name
		if rel != "" && rel != "." {
			childRel = rel + "/" + name
		}
		isDir := e.IsDir()
		if name == ".git" || name == ".gitignore" {
			continue
		}
		if matcher.IgnoresPath(childRel, isDir) {
			continue
		}
		node := model.FileNode{Name: name, Path: childRel, Kind: "file"}
		if isDir {
			node.Kind = "directory"
		} else {
			node.Language = symbols.LanguageIDByPath(name)
			if info, err := e.Info(); err == nil {
				node.Size = info.Size()
			}
		}
		nodes = append(nodes, node)
	}
	sort.Slice(nodes, func(i, j int) bool {
		if nodes[i].Kind != nodes[j].Kind {
			return nodes[i].Kind == "directory"
		}
		return strings.ToLower(nodes[i].Name) < strings.ToLower(nodes[j].Name)
	})
	return nodes, nil
}

// ReadFile reads file text; files over 2MB return only the first 2MB and are marked
// truncated.
func (w *Workspace) ReadFile(rel string) (model.TextDocument, error) {
	abs, err := w.resolve(rel)
	if err != nil {
		return model.TextDocument{}, err
	}
	stat, err := os.Stat(abs)
	if err != nil {
		return model.TextDocument{}, err
	}
	doc := model.TextDocument{Path: rel, Language: symbols.LanguageIDByPath(rel)}
	if stat.Size() > MaxReadSize {
		f, err := os.Open(abs)
		if err != nil {
			return model.TextDocument{}, err
		}
		defer f.Close()
		buf := make([]byte, MaxReadSize)
		n, _ := io.ReadFull(f, buf)
		doc.Text = strings.ToValidUTF8(string(buf[:n]), "")
		doc.Truncated = true
		return doc, nil
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		return model.TextDocument{}, err
	}
	doc.Text = string(data)
	return doc, nil
}

type FileMeta struct {
	Exists bool  `json:"exists"`
	Mtime  int64 `json:"mtime"`
	Size   int64 `json:"size"`
}

func (w *Workspace) FileMeta(rel string) FileMeta {
	abs, err := w.resolve(rel)
	if err != nil {
		return FileMeta{}
	}
	stat, err := os.Stat(abs)
	if err != nil || !stat.Mode().IsRegular() {
		return FileMeta{}
	}
	return FileMeta{Exists: true, Mtime: stat.ModTime().UnixMilli(), Size: stat.Size()}
}

type SourceFile struct {
	Path  string `json:"path"`
	Mtime int64  `json:"mtime"`
	Size  int64  `json:"size"`
}

// ListSourceFiles walks source files of registered languages (ignore rules apply).
func (w *Workspace) ListSourceFiles(cap int) ([]SourceFile, error) {
	root := w.Root()
	if root == "" {
		return nil, errors.New("工作区未打开")
	}
	matcher, _ := w.match()
	out := make([]SourceFile, 0, 512)
	var walk func(rel string)
	walk = func(rel string) {
		if len(out) >= cap {
			return
		}
		dir := root
		if rel != "" {
			dir = filepath.Join(root, filepath.FromSlash(rel))
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, e := range entries {
			if len(out) >= cap {
				return
			}
			name := e.Name()
			childRel := name
			if rel != "" {
				childRel = rel + "/" + name
			}
			isDir := e.IsDir()
			if matcher.IgnoresPath(childRel, isDir) {
				continue
			}
			if isDir {
				walk(childRel)
				continue
			}
			if symbols.LanguageByPath(name) == nil {
				continue
			}
			info, err := e.Info()
			if err != nil {
				continue
			}
			out = append(out, SourceFile{Path: childRel, Mtime: info.ModTime().UnixMilli(), Size: info.Size()})
		}
	}
	walk("")
	return out, nil
}

// ListPaths walks the project (ignore rules apply) and returns every file and directory
// path relative to the root, sorted alphabetically. Directories carry a trailing slash so
// the renderer can keep completing inside them (used by the composer's @-mention menu).
func (w *Workspace) ListPaths(limit int) ([]string, error) {
	root := w.Root()
	if root == "" {
		return nil, errors.New("工作区未打开")
	}
	if limit <= 0 || limit > MaxListPaths {
		limit = MaxListPaths
	}
	matcher, _ := w.match()
	out := make([]string, 0, 1024)
	var walk func(rel string)
	walk = func(rel string) {
		if len(out) >= limit {
			return
		}
		dir := root
		if rel != "" {
			dir = filepath.Join(root, filepath.FromSlash(rel))
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return
		}
		for _, e := range entries {
			if len(out) >= limit {
				return
			}
			name := e.Name()
			childRel := name
			if rel != "" {
				childRel = rel + "/" + name
			}
			isDir := e.IsDir()
			if name == ".git" || matcher.IgnoresPath(childRel, isDir) {
				continue
			}
			if isDir {
				out = append(out, childRel+"/")
				walk(childRel)
				continue
			}
			if !e.Type().IsRegular() {
				continue
			}
			out = append(out, childRel)
		}
	}
	walk("")
	sort.Strings(out)
	return out, nil
}

// Watch reports every create/write/remove/rename under the project root, including
// directories and non-source files. The batch is already debounced by the native watcher.
func (w *Workspace) Watch(ctx context.Context, onChange func([]model.FileChange)) (func(), error) {
	root := w.Root()
	if root == "" {
		return func() {}, nil
	}
	watchCtx, cancel := context.WithCancel(ctx)
	watcher, err := mygo.WatchFiles(watchCtx, root, mygo.FileWatchOptions{
		Recursive: true,
		Ignore: func(rel string, isDir bool) bool {
			if rel == "." || rel == "" {
				return false
			}
			if isDir && (rel == ".git" || strings.HasSuffix(rel, "/.git")) {
				return true
			}
			// Re-fetch the matcher every time so .gitignore changes take effect immediately
			matcher, _ := w.match()
			return matcher.IgnoresPath(rel, isDir)
		},
	})
	if err != nil {
		cancel()
		return func() {}, err
	}
	go func() {
		for {
			events, err := watcher.Next(watchCtx)
			if err != nil {
				return
			}
			changes := make([]model.FileChange, 0, len(events))
			for _, ev := range events {
				rel := path.Clean(ev.Path)
				if rel == "." || rel == "" {
					continue
				}
				if strings.HasSuffix(rel, ".gitignore") {
					if data, err := os.ReadFile(filepath.Join(root, ".gitignore")); err == nil {
						w.mu.Lock()
						w.ignore = NewIgnoreMatcher(string(data))
						w.mu.Unlock()
					}
				}
				oldPath := ""
				if ev.OldPath != "" {
					oldPath = path.Clean(ev.OldPath)
				}
				changes = append(changes, model.FileChange{
					Op:      string(ev.Op),
					Path:    rel,
					OldPath: oldPath,
					IsDir:   ev.IsDir,
				})
			}
			if len(changes) > 0 {
				onChange(changes)
			}
		}
	}()
	return func() {
		cancel()
		_ = watcher.Close()
	}, nil
}

// ---------------------------------------------------------------- sensitive path guard

var deniedSegments = map[string]bool{
	".git": true, ".ssh": true, ".gnupg": true, ".aws": true, "node_modules": true,
}

func isDeniedName(name string) bool {
	lower := strings.ToLower(name)
	if strings.HasPrefix(lower, ".env") {
		return true
	}
	if strings.HasPrefix(lower, "credentials") || strings.HasPrefix(lower, "secret") {
		return true
	}
	for _, suffix := range []string{".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"} {
		if strings.HasSuffix(lower, suffix) {
			return true
		}
	}
	return lower == "id_rsa" || lower == "id_ed25519" || lower == "id_ecdsa" ||
		lower == "id_rsa.pub" || lower == "id_ed25519.pub" || lower == "id_ecdsa.pub"
}

// ResolveInside joins rel onto root and rejects paths escaping the workspace.
func ResolveInside(root, rel string) (string, error) {
	abs := filepath.Join(root, filepath.FromSlash(rel))
	clean := filepath.Clean(abs)
	if clean != root && !strings.HasPrefix(clean, root+string(filepath.Separator)) {
		return "", errors.New("路径越界: " + rel)
	}
	return clean, nil
}

// AssertReadable rejects paths that may hold credentials or VCS internals.
func AssertReadable(rel string) error {
	for _, part := range strings.Split(rel, "/") {
		if part == "" {
			continue
		}
		if deniedSegments[strings.ToLower(part)] {
			return errors.New("拒绝读取敏感路径: " + rel)
		}
		if isDeniedName(part) {
			return errors.New("拒绝读取疑似凭据文件: " + rel)
		}
	}
	return nil
}
