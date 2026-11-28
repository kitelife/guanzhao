package workspace

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"dev.guanzhao.app/internal/model"
)

const (
	searchMaxFileSize = 1 << 20
	searchMaxFiles    = 20000
	searchSniffBytes  = 8000
)

// SearchText finds literal keyword hits under dir (project root when dir is empty).
// Paths in the result are project-relative; line/column are zero-based.
func (w *Workspace) SearchText(
	ctx context.Context,
	dir string,
	query string,
	caseSensitive bool,
	maxResults int,
) (model.TextSearchResult, error) {
	result := model.TextSearchResult{Matches: []model.TextSearchMatch{}}
	query = strings.TrimSpace(query)
	if query == "" {
		return result, nil
	}
	if maxResults <= 0 || maxResults > 5000 {
		maxResults = 500
	}

	baseAbs, err := w.resolve(dir)
	if err != nil {
		return result, err
	}
	stat, err := os.Stat(baseAbs)
	if err != nil {
		return result, err
	}
	if !stat.IsDir() {
		return result, nil
	}

	root := w.Root()
	matcher, _ := w.match()
	needle := query
	if !caseSensitive {
		needle = strings.ToLower(query)
	}

	var walk func(rel string) bool
	walk = func(rel string) bool {
		if err := ctx.Err(); err != nil {
			return false
		}
		abs := root
		if rel != "" {
			abs = filepath.Join(root, filepath.FromSlash(rel))
		}
		entries, err := os.ReadDir(abs)
		if err != nil {
			return true
		}
		for _, entry := range entries {
			if err := ctx.Err(); err != nil {
				return false
			}
			name := entry.Name()
			childRel := name
			if rel != "" {
				childRel = rel + "/" + name
			}
			isDir := entry.IsDir()
			if name == ".git" || matcher.IgnoresPath(childRel, isDir) {
				continue
			}
			if entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			if isDir {
				if !walk(childRel) {
					return false
				}
				continue
			}
			if isDeniedName(name) || AssertReadable(childRel) != nil {
				continue
			}
			info, err := entry.Info()
			if err != nil || !info.Mode().IsRegular() || info.Size() > searchMaxFileSize {
				continue
			}
			data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(childRel)))
			if err != nil {
				continue
			}
			sniff := data
			if len(sniff) > searchSniffBytes {
				sniff = sniff[:searchSniffBytes]
			}
			if bytes.IndexByte(sniff, 0) >= 0 {
				continue
			}
			result.Files++
			if result.Files > searchMaxFiles {
				result.Truncated = true
				return false
			}
			text := string(data)
			for lineNo, line := range strings.Split(text, "\n") {
				line = strings.TrimRight(line, "\r")
				hay := line
				if !caseSensitive {
					hay = strings.ToLower(line)
				}
				idx := strings.Index(hay, needle)
				if idx < 0 {
					continue
				}
				result.Matches = append(result.Matches, model.TextSearchMatch{
					Path:   childRel,
					Line:   lineNo,
					Column: utf8.RuneCountInString(line[:idx]),
					Text:   line,
				})
				if len(result.Matches) >= maxResults {
					result.Truncated = true
					return false
				}
			}
		}
		return true
	}

	baseRel := ""
	if dir != "" && dir != "." {
		baseRel = strings.TrimSuffix(filepath.ToSlash(dir), "/")
	}
	walk(baseRel)
	if err := ctx.Err(); err != nil {
		return model.TextSearchResult{Matches: []model.TextSearchMatch{}}, err
	}
	return result, nil
}
