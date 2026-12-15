package app

import (
	"dev.guanzhao.app/internal/gitinfo"
	"dev.guanzhao.app/internal/index"
	"dev.guanzhao.app/internal/symbols"
	"fmt"
	"sort"
	"strings"
	"time"
)

const (
	defaultContextBudget = 24_000
	minContextBudget     = 8_000
	maxContextBudget     = 120_000
)

// BudgetForWindow derives a budget from the model context window
// (half is reserved for the answer and tool results).
func BudgetForWindow(contextWindow int) int {
	if contextWindow <= 0 {
		return defaultContextBudget
	}
	budget := contextWindow / 2
	if budget < minContextBudget {
		return minContextBudget
	}
	if budget > maxContextBudget {
		return maxContextBudget
	}
	return budget
}

type contextSection struct {
	id       string
	title    string
	content  string
	priority int
}

type contextBuilder struct {
	index      *Index
	notes      *Notes
	ws         *Workspace
	disabled   map[string]bool
	docs       map[string]TextDocument
	symbolsFor map[string][]indexSymbol
}

func (a *App) newContextBuilder() *contextBuilder {
	disabled := map[string]bool{}
	for _, id := range a.prefs.DisabledProviders() {
		disabled[id] = true
	}
	return &contextBuilder{
		index: a.index, notes: a.notes, ws: a.workspace, disabled: disabled,
		docs: map[string]TextDocument{}, symbolsFor: map[string][]indexSymbol{},
	}
}

func (b *contextBuilder) doc(relPath string) (TextDocument, error) {
	if doc, ok := b.docs[relPath]; ok {
		return doc, nil
	}
	doc, err := b.ws.ReadFile(relPath)
	if err != nil {
		return TextDocument{}, err
	}
	b.docs[relPath] = doc
	return doc, nil
}

func (b *contextBuilder) symbols(relPath string) []indexSymbol {
	if list, ok := b.symbolsFor[relPath]; ok {
		return list
	}
	list := b.index.SymbolsInFile(relPath)
	b.symbolsFor[relPath] = list
	return list
}

// BuildContext assembles the question scope into LLM context
// (trims to budget, explicitly marking omissions).
func (a *App) BuildContext(scope AskScope, question string, budget int) (string, []string) {
	if budget <= 0 {
		budget = defaultContextBudget
	}
	b := a.newContextBuilder()
	sections := []contextSection{}
	add := func(list ...contextSection) { sections = append(sections, list...) }

	if !b.disabled["scope-code"] {
		add(b.scopeCode(scope)...)
	}
	if !b.disabled["git"] {
		add(b.gitSection()...)
	}
	if !b.disabled["symbol-structure"] {
		add(b.structure(scope)...)
	}
	if !b.disabled["repo-map"] && scope.Type == "project" {
		add(b.repoMap(question)...)
	}
	if !b.disabled["project-files"] && scope.Type == "project" && a.index.Stats().Files == 0 {
		add(b.projectFiles()...)
	}
	if !b.disabled["retrieval"] {
		add(b.retrieval(scope, question)...)
	}
	if !b.disabled["notes"] {
		add(b.notesSection(scope)...)
	}
	sort.SliceStable(sections, func(i, j int) bool { return sections[i].priority > sections[j].priority })
	parts := budgetSections(sections, budget)
	parts = append(parts, "## 用户问题\n\n"+question)
	ids := make([]string, 0, len(sections))
	for _, section := range sections {
		ids = append(ids, section.id)
	}
	return strings.Join(parts, "\n\n"), ids
}

func (b *contextBuilder) gitSection() []contextSection {
	info, ok := gitinfo.Info(b.ws.Root())
	if !ok {
		return nil
	}
	lines := []string{}
	if info.Detached {
		lines = append(lines, "- HEAD 游离于 "+info.CommitHash)
	} else if info.Branch != "" {
		lines = append(lines, "- 分支："+info.Branch+" @ "+info.CommitHash)
	}
	if info.CommitTitle != "" {
		lines = append(lines, "- HEAD 提交："+info.CommitTitle)
	}
	if info.RemoteURL != "" {
		lines = append(lines, "- 远程："+info.RemoteURL)
	}
	if info.Dirty != nil {
		if *info.Dirty {
			lines = append(lines, fmt.Sprintf("- ⚠️ 工作区有 %d 项未提交改动，读到的代码可能与 HEAD 提交不一致。", info.DirtyFiles))
		} else {
			lines = append(lines, "- 工作区干净，代码与 HEAD 提交一致。")
		}
	}
	if len(info.RecentCommits) > 1 {
		recent := make([]string, 0, len(info.RecentCommits))
		for _, commit := range info.RecentCommits {
			recent = append(recent, commit.Hash+" "+commit.Title)
		}
		lines = append(lines, "- 最近提交："+strings.Join(recent, " / "))
	}
	if len(lines) == 0 {
		return nil
	}
	return []contextSection{{id: "git", title: "Git 仓库状态", content: strings.Join(lines, "\n"), priority: 85}}
}

func (b *contextBuilder) scopeCode(scope AskScope) []contextSection {
	if scope.Type == "project" || scope.Path == "" {
		return nil
	}
	doc, err := b.doc(scope.Path)
	if err != nil {
		return nil
	}
	lines := strings.Split(doc.Text, "\n")
	lineCount := len(lines) - 1
	if lineCount < 0 {
		lineCount = 0
	}
	switch scope.Type {
	case "file":
		return []contextSection{{
			id: "scope:file", title: fmt.Sprintf("目标文件 `%s`", scope.Path),
			content: codeBlock(scope.Path, lines, 0, lineCount), priority: 100,
		}}
	case "block":
		if scope.Range == nil {
			return nil
		}
		start, end := scope.Range.Start.Line, scope.Range.End.Line
		out := []contextSection{{
			id: "scope:block", title: "目标代码块",
			content: codeBlock(scope.Path, lines, start, end), priority: 100,
		}}
		if enclosing := b.enclose(scope.Path, start); enclosing != nil {
			out[0].title = fmt.Sprintf("目标代码块（位于 %s `%s` 内）", enclosing.Kind, enclosing.Signature)
			out = append(out, contextSection{id: "scope:block-enclosing", title: "所属符号签名", content: fenced(enclosing.Signature), priority: 70})
		}
		return out
	}
	start, end, signature, kind := 0, lineCount, scope.Signature, scope.Type
	if scope.Range != nil {
		// The renderer's tree-sitter range is the most precise; prefer it.
		start, end = scope.Range.Start.Line, scope.Range.End.Line
		if sym := b.findSymbol(scope); sym != nil && signature == "" {
			signature = sym.Signature
		}
	} else if sym := b.findSymbol(scope); sym != nil {
		start, end = sym.StartLine, sym.EndLine
		if signature == "" {
			signature = sym.Signature
		}
		if sym.Kind != "" {
			kind = sym.Kind
		}
	} else if scope.Signature != "" {
		// Signature only, no range: fall back to the whole file so the model has something to analyze.
		return []contextSection{{
			id: "scope:fallback", title: "目标代码（未找到符号，回退为整个文件）",
			content: codeBlock(scope.Path, lines, 0, lineCount), priority: 100,
		}}
	}
	title := "目标函数"
	if scope.Type == "class" || symbols.IsClassKind(kind) {
		title = "目标类/结构"
	}
	if signature != "" {
		title = fmt.Sprintf("%s：`%s`", title, signature)
	}
	return []contextSection{{id: "scope:symbol", title: title, content: codeBlock(scope.Path, lines, start, end), priority: 100}}
}

func (b *contextBuilder) findSymbol(scope AskScope) *indexSymbol {
	if scope.SymbolID == "" {
		return nil
	}
	for _, s := range b.symbols(scope.Path) {
		if s.ID == scope.SymbolID {
			return &s
		}
	}
	// Renderer and Go symbol ids may differ: match by name + signature.
	if scope.Name != "" || scope.Signature != "" {
		for _, s := range b.symbols(scope.Path) {
			if scope.Name != "" && s.Name == scope.Name {
				return &s
			}
			if scope.Signature != "" && s.Signature == scope.Signature {
				return &s
			}
		}
	}
	return nil
}

func (b *contextBuilder) enclose(relPath string, line int) *indexSymbol {
	var best *indexSymbol
	for _, s := range b.symbols(relPath) {
		candidate := s
		if candidate.StartLine <= line && line <= candidate.EndLine {
			if best == nil || candidate.EndLine-candidate.StartLine < best.EndLine-best.StartLine {
				best = &candidate
			}
		}
	}
	return best
}

func (b *contextBuilder) structure(scope AskScope) []contextSection {
	if scope.Type != "function" || scope.Path == "" {
		return nil
	}
	sym := b.findSymbol(scope)
	if sym == nil {
		return nil
	}
	list := b.symbols(scope.Path)
	var parent *indexSymbol
	for _, s := range list {
		if s.ID == sym.ParentID {
			candidate := s
			parent = &candidate
			break
		}
	}
	if parent == nil || !symbols.IsClassKind(parent.Kind) {
		return nil
	}
	out := []contextSection{{id: "structure:parent", title: "所属类签名", content: fenced(parent.Signature), priority: 80}}
	siblings := []string{}
	for _, s := range list {
		if s.ParentID != parent.ID || s.ID == sym.ID {
			continue
		}
		if s.Kind != "method" && s.Kind != "function" {
			continue
		}
		siblings = append(siblings, "- `"+s.Signature+"`")
		if len(siblings) >= 12 {
			break
		}
	}
	if len(siblings) > 0 {
		out = append(out, contextSection{id: "structure:siblings", title: "同类其他方法（仅签名）", content: strings.Join(siblings, "\n"), priority: 60})
	}
	return out
}

func (b *contextBuilder) repoMap(question string) []contextSection {
	if b.index.Stats().Files == 0 {
		return nil
	}
	repoMap := b.index.BuildRepoMap(4000, question)
	return []contextSection{{id: "repomap", content: "```text\n" + repoMap + "\n```", priority: 100}}
}

func (b *contextBuilder) projectFiles() []contextSection {
	files := b.collectFiles("", 0, 400)
	if len(files) == 0 {
		return nil
	}
	return []contextSection{{
		id: "project-files", title: "项目结构（文件列表摘要）",
		content:  "```\n" + strings.Join(files, "\n") + "\n```\n\n> 索引尚未就绪，暂无 Repo Map 与语义检索结果。",
		priority: 80,
	}}
}

func (b *contextBuilder) collectFiles(relPath string, depth, cap int) []string {
	if depth > 4 || cap <= 0 {
		return nil
	}
	nodes, err := b.ws.Tree(relPath)
	if err != nil {
		return nil
	}
	out := []string{}
	budget := cap
	for _, node := range nodes {
		if budget <= 0 {
			break
		}
		indent := strings.Repeat("  ", depth)
		if node.Kind == "directory" {
			out = append(out, indent+node.Name+"/")
			sub := b.collectFiles(node.Path, depth+1, budget-1)
			budget -= len(sub)
			out = append(out, sub...)
		} else {
			out = append(out, indent+node.Name)
			budget--
		}
	}
	return out
}

func (b *contextBuilder) retrieval(scope AskScope, question string) []contextSection {
	if b.index.Stats().Chunks == 0 {
		return nil
	}
	project := scope.Type == "project"
	limit := 3
	if project {
		limit = 5
	}
	hits := b.index.SearchAsync(question, limit)
	if !project && scope.Path != "" {
		filtered := hits[:0]
		for _, hit := range hits {
			if hit.Path != scope.Path {
				filtered = append(filtered, hit)
			}
		}
		hits = filtered
	}
	if len(hits) == 0 {
		return nil
	}
	title := "问题相关的其他代码片段（混合检索）"
	if project {
		title = "与问题相关的代码片段（混合检索）"
	}
	return []contextSection{{id: "retrieval", title: title, content: formatHits(hits), priority: 70}}
}

func (b *contextBuilder) notesSection(scope AskScope) []contextSection {
	notes := b.pickNotes(scope)
	if len(notes) == 0 {
		return nil
	}
	lines := []string{}
	for _, note := range notes {
		loc := "〔项目级〕"
		if note.Anchor != nil {
			loc = fmt.Sprintf("[`%s:%d-%d`]", note.Anchor.Path, note.Anchor.StartLine+1, note.Anchor.EndLine+1)
		}
		tags := ""
		if len(note.Tags) > 0 {
			tagList := make([]string, 0, len(note.Tags))
			for _, tag := range note.Tags {
				tagList = append(tagList, "#"+tag)
			}
			tags = " " + strings.Join(tagList, " ")
		}
		body := truncateText(strings.TrimSpace(note.Body), 600)
		body = strings.ReplaceAll(body, "\n", "\n  ")
		if body == "" {
			body = "（无正文）"
		}
		lines = append(lines, fmt.Sprintf("- **%s** %s · %s%s\n  %s", note.Title, loc, time.UnixMilli(note.UpdatedAt).Format("2006-01-02"), tags, body))
	}
	return []contextSection{{id: "notes", title: "相关阅读笔记", content: strings.Join(lines, "\n"), priority: 65}}
}

func (b *contextBuilder) pickNotes(scope AskScope) []CodeNote {
	switch scope.Type {
	case "project":
		list, _ := b.notes.List("")
		if len(list) > 8 {
			list = list[:8]
		}
		return list
	case "file":
		list, _ := b.notes.List(scope.Path)
		if len(list) > 8 {
			list = list[:8]
		}
		return list
	case "block":
		if scope.Range == nil {
			return nil
		}
		list := b.notes.NotesForRange(scope.Path, scope.Range.Start.Line, scope.Range.End.Line)
		if len(list) > 8 {
			list = list[:8]
		}
		return list
	}
	sym := b.findSymbol(scope)
	if sym == nil {
		return nil
	}
	list := b.notes.NotesForRange(scope.Path, sym.StartLine, sym.EndLine)
	if len(list) > 8 {
		list = list[:8]
	}
	return list
}

func budgetSections(sections []contextSection, budget int) []string {
	kept := []string{}
	used := 0
	for i, section := range sections {
		text := renderSection(section)
		cost := index.EstimateTokens(text)
		if used+cost <= budget {
			kept = append(kept, text)
			used += cost
			continue
		}
		remaining := budget - used
		if remaining > 200 {
			truncated := truncateLines(section.content, remaining-120)
			kept = append(kept, renderSection(contextSection{
				title: section.title, content: truncated + "\n\n> …本节超预算，已省略剩余内容…",
			}))
		}
		kept = append(kept, fmt.Sprintf("> …上下文超预算，已省略其余 %d 个段落…", len(sections)-i))
		break
	}
	return kept
}

func renderSection(section contextSection) string {
	if section.title == "" {
		return section.content
	}
	return "## " + section.title + "\n\n" + section.content
}

func truncateLines(text string, budget int) string {
	lines := strings.Split(text, "\n")
	out := []string{}
	used, omitted := 0, 0
	for _, line := range lines {
		cost := index.EstimateTokens(line) + 1
		if used+cost > budget {
			omitted++
			continue
		}
		used += cost
		out = append(out, line)
	}
	if omitted > 0 {
		out = append(out, fmt.Sprintf("…省略 %d 行…", omitted))
	}
	return strings.Join(out, "\n")
}

func codeBlock(relPath string, lines []string, start, end int) string {
	if start < 0 {
		start = 0
	}
	if end >= len(lines) {
		end = len(lines) - 1
	}
	if end < start {
		return ""
	}
	slice := strings.Join(lines[start:end+1], "\n")
	return fmt.Sprintf("### [%s:%d-%d]\n\n```\n%s\n```", relPath, start+1, end+1, slice)
}

func fenced(code string) string { return "```\n" + code + "\n```" }

func formatHits(hits []SearchHit) string {
	parts := make([]string, 0, len(hits))
	for _, hit := range hits {
		name := ""
		if hit.Name != "" {
			name = " " + hit.Name
		}
		parts = append(parts, fmt.Sprintf("### [%s:%d-%d]%s\n```\n%s\n```", hit.Path, hit.StartLine+1, hit.EndLine+1, name, hit.Snippet))
	}
	return strings.Join(parts, "\n\n")
}

func truncateText(text string, max int) string {
	runes := []rune(text)
	if len(runes) <= max {
		return text
	}
	return string(runes[:max]) + "…"
}
