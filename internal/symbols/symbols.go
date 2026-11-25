package symbols

// Lightweight symbol extraction: the Go side has no tree-sitter (pure Go, no cgo
// constraint), so the index derives class/function/method-level symbols from per-language
// declaration regexes plus brace/indent scanning; the renderer's tree-sitter still owns the
// precise outline, and the two are aligned by line ranges.

import (
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"dev.guanzhao.app/desktop/internal/model"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

type symRule struct {
	kind string
	re   *regexp.Regexp
}

var classKinds = map[string]bool{"class": true, "interface": true, "struct": true, "enum": true}

// IsClassKind reports whether a symbol kind denotes a class-like container.
func IsClassKind(kind string) bool { return classKinds[kind] }

func mustRule(kind, expr string) symRule {
	return symRule{kind: kind, re: regexp.MustCompile(expr)}
}

var tsRules = []symRule{
	mustRule("class", `^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\s+(?P<name>[A-Za-z_$][\w$]*)`),
	mustRule("interface", `^\s*(?:export\s+)?(?:declare\s+)?interface\s+(?P<name>[A-Za-z_$][\w$]*)`),
	mustRule("enum", `^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+(?P<name>[A-Za-z_$][\w$]*)`),
	mustRule("block", `^\s*(?:export\s+)?type\s+(?P<name>[A-Za-z_$][\w$]*)\s*=`),
	mustRule("function", `^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(?P<name>[A-Za-z_$][\w$]*)`),
	mustRule("function", `^\s*(?:export\s+)?(?:const|let|var)\s+(?P<name>[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)`),
	mustRule("method", `^\s{2,}(?:(?:public|private|protected|static|async|readonly|override|get|set)\s+)*(?P<name>[A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^;{}]*\)\s*(?::\s*[^{]+)?\s*\{`),
}

var goRules = []symRule{
	mustRule("function", `^func\s+(?:\((?P<recv>[^)]*)\)\s*)?(?P<name>\w+)\s*[\(\[]`),
	mustRule("struct", `^type\s+(?P<name>\w+)\s+struct\b`),
	mustRule("interface", `^type\s+(?P<name>\w+)\s+interface\b`),
}

var pyRules = []symRule{
	mustRule("class", `^\s*class\s+(?P<name>\w+)`),
	mustRule("function", `^\s*(?:async\s+)?def\s+(?P<name>\w+)`),
}

var rustRules = []symRule{
	mustRule("function", `^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+(?P<name>\w+)`),
	mustRule("struct", `^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+(?P<name>\w+)`),
	mustRule("enum", `^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+(?P<name>\w+)`),
	mustRule("interface", `^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+(?P<name>\w+)`),
	mustRule("block", `^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(?P<name>\w+)`),
}

var javaLikeRules = []symRule{
	mustRule("class", `^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:public|private|protected|internal|abstract|final|sealed|open|data|static|inner|value|non-sealed\s+)*(?:class|object|record)\s+(?P<name>\w+)`),
	mustRule("interface", `^\s*(?:public|private|protected|internal|sealed|abstract\s+)*(?:interface|trait)\s+(?P<name>\w+)`),
	mustRule("enum", `^\s*(?:public|private|protected|internal\s+)*enum\s+(?P<name>\w+)`),
	mustRule("method", `^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:public|private|protected|internal|static|final|abstract|synchronized|native|default|override|suspend|open|operator|infix|inline|tailrec)\s+)*(?:fun\s+)?(?P<name>[A-Za-z_]\w*)\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?::\s*[^{]+)?\s*\{`),
}

var cLikeRules = []symRule{
	mustRule("class", `^\s*(?:typedef\s+)?(?:class|struct|union)\s+(?P<name>[A-Za-z_]\w*)\s*(?::[^{;]+)?\s*\{?`),
	mustRule("enum", `^\s*(?:typedef\s+)?enum(?:\s+class)?\s+(?P<name>[A-Za-z_]\w*)`),
	mustRule("function", `^\s*(?:template\s*<[^>]*>\s*)?(?:static\s+|inline\s+|virtual\s+|extern\s+|constexpr\s+|explicit\s+)*[A-Za-z_][\w:<>,*&\s]*?\b(?P<name>[A-Za-z_]\w*)\s*\([^;{}]*\)\s*(?:const\s*)?(?:noexcept\s*)?\{`),
}

var rubyRules = []symRule{
	mustRule("class", `^\s*(?:class)\s+(?P<name>[A-Z]\w*(?:::\w+)*)`),
	mustRule("interface", `^\s*(?:module)\s+(?P<name>[A-Z]\w*(?:::\w+)*)`),
	mustRule("function", `^\s*def\s+(?P<name>[\w.?!=\[\]]+)`),
}

var phpRules = []symRule{
	mustRule("class", `^\s*(?:(?:final|abstract|readonly)\s+)*class\s+(?P<name>\w+)`),
	mustRule("interface", `^\s*(?:interface|trait)\s+(?P<name>\w+)`),
	mustRule("enum", `^\s*enum\s+(?P<name>\w+)`),
	mustRule("function", `^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+(?P<name>\w+)`),
}

var swiftRules = []symRule{
	mustRule("class", `^\s*(?:public|private|internal|fileprivate|open|final|indirect\s+)*(?:class|struct|actor)\s+(?P<name>\w+)`),
	mustRule("interface", `^\s*(?:public|private|internal|fileprivate|open\s+)*(?:protocol|extension)\s+(?P<name>\w+)`),
	mustRule("enum", `^\s*(?:public|private|internal|fileprivate\s+)*enum\s+(?P<name>\w+)`),
	mustRule("function", `^\s*(?:@\w+\s*)*(?:public|private|internal|fileprivate|open|static|class|override|mutating|nonmutating|convenience\s+)*func\s+(?P<name>\w+)`),
}

func rulesFor(langID string) ([]symRule, bool) {
	switch langID {
	case "typescript", "javascript":
		return tsRules, true
	case "go":
		return goRules, true
	case "python":
		return pyRules, false
	case "rust":
		return rustRules, true
	case "java", "kotlin":
		return javaLikeRules, true
	case "c", "cpp":
		return cLikeRules, true
	case "ruby":
		return rubyRules, false
	case "php":
		return phpRules, true
	case "swift":
		return swiftRules, true
	default:
		return nil, true
	}
}

type candidate struct {
	kind      string
	name      string
	signature string
	line      int
	column    int
	startLine int
	endLine   int
}

// ExtractSymbols extracts a symbol tree using per-language rules (heuristics covering
// common declaration forms).
func ExtractSymbols(relPath, text, langID string) []model.SymbolNode {
	rules, braces := rulesFor(langID)
	if len(rules) == 0 {
		return nil
	}
	lines := strings.Split(text, "\n")
	cands := make([]candidate, 0, 128)
	for i := 0; i < len(lines); i++ {
		line := lines[i]
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "#") ||
			strings.HasPrefix(trimmed, "*") || strings.HasPrefix(trimmed, "/*") {
			continue
		}
		for _, rule := range rules {
			m := rule.re.FindStringSubmatchIndex(line)
			if m == nil {
				continue
			}
			name := submatch(line, m, rule.re, "name")
			if name == "" || isControlKeyword(name) {
				continue
			}
			col := 0
			if idx := strings.Index(line, name); idx >= 0 {
				col = utf8.RuneCountInString(line[:idx])
			}
			start, end := declarationEnd(lines, i, langID, braces)
			if braces {
				start = withLeadingComments(lines, start)
			}
			sig := firstLineSignature(line)
			cands = append(cands, candidate{
				kind: rule.kind, name: name, signature: sig,
				line: i, column: col, startLine: start, endLine: end,
			})
			break
		}
	}
	if len(cands) == 0 {
		return nil
	}
	sort.SliceStable(cands, func(i, j int) bool {
		if cands[i].startLine != cands[j].startLine {
			return cands[i].startLine < cands[j].startLine
		}
		return cands[i].endLine > cands[j].endLine
	})
	// Rebuild nesting by containment (cands are already sorted by ascending start,
	// then descending end)
	var buildLevel func(i, parentStart, parentEnd int, insideClass bool) ([]model.SymbolNode, int)
	buildLevel = func(i, parentStart, parentEnd int, insideClass bool) ([]model.SymbolNode, int) {
		out := []model.SymbolNode{}
		for i < len(cands) {
			c := cands[i]
			if c.startLine < parentStart || c.endLine > parentEnd {
				break
			}
			if c.startLine == parentStart && c.endLine == parentEnd {
				break
			}
			node := model.SymbolNode{
				ID:        SymbolID(relPath, c.startLine, c.endLine),
				Kind:      c.kind,
				Name:      c.name,
				Signature: c.signature,
				Range:     model.Range{Start: model.Position{Line: c.line, Column: c.column}, End: model.Position{Line: c.line, Column: c.column + utf8.RuneCountInString(c.name)}},
				FullRange: model.Range{Start: model.Position{Line: c.startLine}, End: model.Position{Line: c.endLine}},
				Children:  []model.SymbolNode{},
				Language:  langID,
			}
			if insideClass && (node.Kind == "function" || node.Kind == "method") {
				node.Kind = "method"
			}
			i++
			node.Children, i = buildLevel(i, c.startLine, c.endLine, classKinds[c.kind])
			out = append(out, node)
		}
		return out, i
	}
	roots, _ := buildLevel(0, -1, 1<<30, false)
	return roots
}

func submatch(line string, m []int, re *regexp.Regexp, group string) string {
	idx := re.SubexpIndex(group)
	if idx < 0 {
		return ""
	}
	start, end := m[2*idx], m[2*idx+1]
	if start < 0 || end < 0 || end > len(line) {
		return ""
	}
	return line[start:end]
}

func isControlKeyword(name string) bool {
	switch name {
	case "if", "for", "while", "switch", "catch", "return", "new", "else", "do", "try", "using", "sizeof", "typeof", "delete", "throw", "case", "default", "function":
		return true
	}
	return false
}

func firstLineSignature(line string) string {
	sig := strings.TrimSpace(line)
	sig = strings.TrimSuffix(sig, "{")
	sig = strings.TrimSpace(sig)
	if utf8.RuneCountInString(sig) > 120 {
		runes := []rune(sig)
		sig = string(runes[:117]) + "..."
	}
	return sig
}

// withLeadingComments extends the symbol range to include contiguous comment lines
// directly above it.
func withLeadingComments(lines []string, start int) int {
	first := start
	for first > 0 {
		prev := strings.TrimSpace(lines[first-1])
		if prev == "" {
			break
		}
		if strings.HasPrefix(prev, "//") || strings.HasPrefix(prev, "/*") || strings.HasPrefix(prev, "*") ||
			strings.HasPrefix(prev, "*/") || strings.HasPrefix(prev, "#") || strings.HasPrefix(prev, "@") {
			first--
			continue
		}
		break
	}
	return first
}

// declarationEnd computes the declaration's end line: brace matching for brace
// languages, indentation for Python/Ruby.
func declarationEnd(lines []string, decl int, langID string, braces bool) (int, int) {
	if langID == "python" {
		indent := leadingSpaces(lines[decl])
		for i := decl + 1; i < len(lines); i++ {
			if strings.TrimSpace(lines[i]) == "" {
				continue
			}
			if leadingSpaces(lines[i]) <= indent {
				return decl, i - 1
			}
		}
		return decl, len(lines) - 1
	}
	if langID == "ruby" {
		indent := leadingSpaces(lines[decl])
		for i := decl + 1; i < len(lines); i++ {
			trimmed := strings.TrimSpace(lines[i])
			if trimmed == "end" && leadingSpaces(lines[i]) <= indent {
				return decl, i
			}
		}
		return decl, len(lines) - 1
	}
	if !braces {
		return decl, decl
	}
	openLine, openCol := -1, -1
	for i := decl; i < len(lines) && i < decl+8; i++ {
		line := lines[i]
		from := 0
		if i == decl {
			from = strings.Index(line, "(")
			if from < 0 {
				from = 0
			}
		}
		if idx := strings.Index(line[from:], "{"); idx >= 0 {
			openLine, openCol = i, from+idx
			break
		}
		if strings.HasSuffix(strings.TrimSpace(line), ";") && !strings.Contains(line, "{") {
			return decl, decl
		}
	}
	if openLine < 0 {
		return decl, decl
	}
	depth := 0
	for i := openLine; i < len(lines); i++ {
		line := lines[i]
		from := 0
		if i == openLine {
			from = openCol
		}
		inString := byte(0)
		escaped := false
		for j := from; j < len(line); j++ {
			c := line[j]
			if inString != 0 {
				if escaped {
					escaped = false
					continue
				}
				if c == '\\' {
					escaped = true
					continue
				}
				if c == inString {
					inString = 0
				}
				continue
			}
			switch c {
			case '"', '\'', '`':
				inString = c
			case '/':
				if j+1 < len(line) && line[j+1] == '/' {
					j = len(line)
				} else if j+1 < len(line) && line[j+1] == '*' {
					// Multi-line block comment: simplified handling, skip to end of line
					j = len(line)
				}
			case '{':
				depth++
			case '}':
				depth--
				if depth == 0 {
					return decl, i
				}
			}
		}
	}
	return decl, len(lines) - 1
}

func leadingSpaces(line string) int {
	n := 0
	for _, r := range line {
		if r == ' ' {
			n++
		} else if r == '\t' {
			n += 4
		} else {
			break
		}
	}
	return n
}

func SymbolID(relPath string, startLine, endLine int) string {
	sum := sha1.Sum([]byte(fmt.Sprintf("%s:%d-%d", relPath, startLine, endLine)))
	return hex.EncodeToString(sum[:])[:16]
}
