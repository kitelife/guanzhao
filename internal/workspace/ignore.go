package workspace

import (
	"regexp"
	"strings"
)

// BuiltinIgnores apply regardless of .gitignore.
var BuiltinIgnores = []string{
	"node_modules/", ".git/", "dist/", "out/", "release/", "build/", "target/",
	".guanzhao/", ".clice/", "__pycache__/", ".venv/", "*.min.js", "*.map",
}

type ignorePattern struct {
	negate  bool
	dirOnly bool
	re      *regexp.Regexp
}

// IgnoreMatcher is a simplified gitignore implementation: supports # comments, ! negation,
// leading / anchoring, trailing / for directories only, * ? ** and character classes.
type IgnoreMatcher struct {
	patterns []ignorePattern
}

func NewIgnoreMatcher(gitignore string) *IgnoreMatcher {
	m := &IgnoreMatcher{}
	for _, p := range BuiltinIgnores {
		m.add(p)
	}
	for _, line := range strings.Split(gitignore, "\n") {
		line = strings.TrimRight(line, "\r")
		if strings.TrimSpace(line) == "" || strings.HasPrefix(strings.TrimSpace(line), "#") {
			continue
		}
		m.add(strings.TrimSpace(line))
	}
	return m
}

func (m *IgnoreMatcher) add(raw string) {
	pat := raw
	p := ignorePattern{}
	if strings.HasPrefix(pat, "!") {
		p.negate = true
		pat = pat[1:]
	}
	if strings.HasSuffix(pat, "/") {
		p.dirOnly = true
		pat = strings.TrimSuffix(pat, "/")
	}
	anchored := strings.Contains(pat, "/")
	pat = strings.TrimPrefix(pat, "/")
	if pat == "" {
		return
	}
	expr := globToRegex(pat, anchored)
	re, err := regexp.Compile(expr)
	if err != nil {
		return
	}
	p.re = re
	m.patterns = append(m.patterns, p)
}

// Ignores reports whether a path (relative to the project root, '/' separated) is ignored;
// directory patterns (`dist/`) also apply to files beneath them.
func (m *IgnoreMatcher) Ignores(rel string, isDir bool) bool {
	if m == nil || rel == "" {
		return false
	}
	type candidate struct {
		path  string
		isDir bool
	}
	candidates := []candidate{{rel, isDir}}
	parts := strings.Split(rel, "/")
	for i := 1; i < len(parts); i++ {
		candidates = append(candidates, candidate{strings.Join(parts[:i], "/"), true})
	}
	ignored := false
	for _, p := range m.patterns {
		for _, c := range candidates {
			if p.dirOnly && !c.isDir {
				continue
			}
			if p.re.MatchString(c.path) {
				ignored = !p.negate
			}
		}
	}
	return ignored
}

// IgnoresPath is equivalent to Ignores (kept for the semantics of older call sites).
func (m *IgnoreMatcher) IgnoresPath(rel string, isDir bool) bool {
	return m.Ignores(rel, isDir)
}

// globToRegex converts a gitignore glob into a regex matching the entire relative path.
func globToRegex(pat string, anchored bool) string {
	var b strings.Builder
	if anchored {
		b.WriteString("^")
	} else {
		// Unanchored patterns match paths with the same name at any depth
		b.WriteString("(^|.*/)")
	}
	for i := 0; i < len(pat); i++ {
		c := pat[i]
		switch c {
		case '*':
			if i+1 < len(pat) && pat[i+1] == '*' {
				i++
				if i+1 < len(pat) && pat[i+1] == '/' {
					i++
					b.WriteString("(?:.*/)?")
				} else {
					b.WriteString(".*")
				}
			} else {
				b.WriteString("[^/]*")
			}
		case '?':
			b.WriteString("[^/]")
		case '[':
			j := i + 1
			if j < len(pat) && (pat[j] == '!' || pat[j] == '^') {
				j++
			}
			if j < len(pat) && pat[j] == ']' {
				j++
			}
			for j < len(pat) && pat[j] != ']' {
				j++
			}
			if j < len(pat) {
				class := pat[i+1 : j]
				class = strings.ReplaceAll(class, "!", "^")
				b.WriteString("[" + class + "]")
				i = j
			} else {
				b.WriteString(`\[`)
			}
		case '.':
			b.WriteString(`\.`)
		case '+', '(', ')', '|', '^', '$', '{', '}', '\\':
			b.WriteString(`\` + string(c))
		default:
			b.WriteByte(c)
		}
	}
	b.WriteString("$")
	return b.String()
}
