package codetool

// Read-only code tools: the chat tool loop and the MCP server share the same implementation.

import (
	"dev.guanzhao.app/internal/deps"
	"dev.guanzhao.app/internal/gitinfo"
	"dev.guanzhao.app/internal/index"
	"dev.guanzhao.app/internal/llm"
	"dev.guanzhao.app/internal/model"
	"dev.guanzhao.app/internal/symbols"
	"dev.guanzhao.app/internal/workspace"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
)

// DepPathPrefix marks a path inside a configured dependency source:
// "dep:<name>/<rel-path>" resolves against the dependency's local root.
const DepPathPrefix = "dep:"

// Env is the read-only tool context: the project index and root, plus the
// merged dependency sources and their lazily built lexical indexes.
type Env struct {
	Index  *index.Index
	Root   string
	Deps   []deps.Dependency
	DepIdx *deps.IndexManager
}

func Specs() []llm.ToolSpec {
	return []llm.ToolSpec{
		{
			Name: "search_code",
			Description: "在当前代码库中检索代码（关键词 BM25 + 符号名命中），返回最相关的代码块，" +
				"含路径与行号范围。用于主动查找相关实现。指定 dep 参数可检索依赖源（本地代码库）。",
			Schema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query": map[string]any{"type": "string", "description": "检索关键词、符号名或问题描述"},
					"limit": map[string]any{
						"type": "integer", "minimum": 1, "maximum": 20,
						"description": "返回条数，默认 8",
					},
					"dep": map[string]any{
						"type":        "string",
						"description": "检索范围：缺省仅当前项目；填依赖名仅检索该依赖源；填 \"all\" 跨项目与全部依赖源合并检索（项目命中加权靠前）。可用依赖名见 list_deps。",
					},
				},
				"required": []string{"query"},
			},
		},
		{
			Name: "get_symbols",
			Description: "列出指定文件的结构大纲（类/函数/方法及其行号范围），" +
				"用于了解文件组织或定位代码。path 支持依赖源路径 dep:<依赖名>/<相对路径>。",
			Schema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"path": map[string]any{"type": "string", "description": "相对项目根的文件路径，或 dep:<依赖名>/<相对路径>"},
				},
				"required": []string{"path"},
			},
		},
		{
			Name: "read_scope",
			Description: "读取指定文件的行范围（闭区间，0-based），配合 search_code/get_symbols " +
				"的行号使用。单次最多 400 行。path 支持依赖源路径 dep:<依赖名>/<相对路径>。",
			Schema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"path":      map[string]any{"type": "string", "description": "相对项目根的文件路径，或 dep:<依赖名>/<相对路径>"},
					"startLine": map[string]any{"type": "integer", "minimum": 0, "description": "起始行（0-based）"},
					"endLine":   map[string]any{"type": "integer", "minimum": 0, "description": "结束行（0-based，含）"},
				},
				"required": []string{"path", "startLine", "endLine"},
			},
		},
		{
			Name:        "project_info",
			Description: "返回当前代码库索引的统计信息（文件/符号/代码块数量）、git 仓库状态（分支/HEAD/未提交改动）与依赖源数量，用于判断索引是否就绪、确认代码版本。",
			Schema:      map[string]any{"type": "object", "properties": map[string]any{}},
		},
		{
			Name: "list_deps",
			Description: "列出可用的依赖源（本地路径、git 版本信息、索引状态）。依赖源代码可经 " +
				"dep:<依赖名>/<相对路径> 用 get_symbols/read_scope 读取，或由 search_code 传 dep 参数检索。" +
				"回答依赖库内部行为前先查看。",
			Schema: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
	}
}

const noIndexMessage = "当前没有可用的代码索引。请基于已有上下文回答。"

// Run executes a read-only tool and returns the result text and whether it failed.
func Run(env Env, name string, args map[string]any) (string, bool) {
	switch name {
	case "search_code":
		query, _ := args["query"].(string)
		limit := 8
		if n, ok := args["limit"].(float64); ok && n >= 1 && n <= 20 {
			limit = int(n)
		}
		if strings.TrimSpace(query) == "" {
			return "缺少 query 参数。", true
		}
		dep, _ := args["dep"].(string)
		switch strings.TrimSpace(dep) {
		case "":
			return searchProject(env.Index, query, limit)
		case "all":
			return searchAll(env, query, limit)
		default:
			return searchDep(env, strings.TrimSpace(dep), query, limit)
		}
	case "get_symbols":
		rel, _ := args["path"].(string)
		if rel == "" {
			return "缺少 path 参数。", true
		}
		if depName, depRel, ok := splitDepPath(rel); ok {
			return depSymbols(env.Deps, depName, depRel)
		}
		if env.Index == nil {
			return noIndexMessage, false
		}
		symbols := env.Index.SymbolsInFile(rel)
		if len(symbols) == 0 {
			return "文件 " + rel + " 无已索引符号（可能未索引或不支持该语言）。", false
		}
		lines := []string{"## " + rel + " 符号", ""}
		for _, symbol := range symbols {
			lines = append(lines, fmt.Sprintf("- [%s] %s — %s (L%d-%d)",
				symbol.Kind, symbol.Signature, symbol.Name, symbol.StartLine+1, symbol.EndLine+1))
		}
		return strings.Join(lines, "\n"), false
	case "read_scope":
		rel, _ := args["path"].(string)
		start := intArg(args["startLine"])
		end := intArg(args["endLine"])
		if rel == "" {
			return "缺少 path 参数。", true
		}
		if end < start {
			return "endLine 需大于等于 startLine。", true
		}
		if end-start > 400 {
			return "范围超过 400 行，请缩小范围或分次读取。", true
		}
		if depName, depRel, ok := splitDepPath(rel); ok {
			return depReadScope(env.Deps, depName, depRel, start, end)
		}
		if err := workspace.AssertReadable(rel); err != nil {
			return err.Error(), true
		}
		if env.Root == "" {
			return "工作区未打开。", true
		}
		abs, err := workspace.ResolveInside(env.Root, rel)
		if err != nil {
			return err.Error(), true
		}
		info, err := os.Stat(abs)
		if err != nil || !info.Mode().IsRegular() {
			return rel + " 不是文件。", true
		}
		if info.Size() > workspace.MaxReadSize {
			return "文件超过 2MB，请先用 search_code 定位更精确的范围。", true
		}
		data, err := os.ReadFile(abs)
		if err != nil {
			return err.Error(), true
		}
		lines := strings.Split(string(data), "\n")
		if start >= len(lines) {
			return "起始行超出文件末尾。", true
		}
		if end >= len(lines) {
			end = len(lines) - 1
		}
		return fmt.Sprintf("### [%s:%d-%d]\n\n```\n%s\n```",
			rel, start+1, end+1, strings.Join(lines[start:end+1], "\n")), false
	case "project_info":
		if env.Index == nil && len(env.Deps) == 0 {
			return noIndexMessage, false
		}
		info := "项目根：" + env.Root
		if env.Index != nil {
			stats := env.Index.Stats()
			info += fmt.Sprintf("\n项目索引：%d 个文件 / %d 个符号 / %d 个代码块。",
				stats.Files, stats.Symbols, stats.Chunks)
		}
		if len(env.Deps) > 0 {
			info += fmt.Sprintf("\n依赖源：%d 个（用 list_deps 查看详情，以 dep:<依赖名>/<相对路径> 读取）。", len(env.Deps))
		}
		if git, ok := gitinfo.Info(env.Root); ok {
			line := "Git："
			if git.Detached {
				line += "HEAD 游离于 " + git.CommitHash
			} else {
				line += "分支 " + git.Branch + " @ " + git.CommitHash
			}
			if git.CommitTitle != "" {
				line += "「" + git.CommitTitle + "」"
			}
			if git.Dirty != nil && *git.Dirty {
				line += fmt.Sprintf("（%d 项未提交改动，代码可能与 HEAD 不一致）", git.DirtyFiles)
			}
			info += "\n" + line
		}
		return info, false
	case "list_deps":
		return listDeps(env), false
	}
	return "未知工具：" + name, true
}

// ---------------------------------------------------------------- search_code

// rankedHit is one search hit with merge metadata (dep path prefix, origin
// label, and the weighted score used for cross-index ranking).
type rankedHit struct {
	hit    index.SearchHit
	score  float64
	prefix string
	origin string
}

func formatRanked(hits []rankedHit, note string) string {
	parts := make([]string, 0, len(hits))
	for i, item := range hits {
		hit := item.hit
		hitName := ""
		if hit.Name != "" {
			hitName = " " + hit.Name
		}
		signature := ""
		if hit.Signature != "" {
			signature = "`" + hit.Signature + "`\n"
		}
		header := fmt.Sprintf("### %d. [%s%s:%d-%d]%s",
			i+1, item.prefix, hit.Path, hit.StartLine+1, hit.EndLine+1, hitName)
		if item.origin != "" {
			header += " · " + item.origin
		}
		parts = append(parts, header+"\n"+signature+"```\n"+hit.Snippet+"\n```")
	}
	out := strings.Join(parts, "\n\n")
	if note != "" {
		out += "\n\n" + note
	}
	return out
}

func searchProject(idx *index.Index, query string, limit int) (string, bool) {
	if idx == nil || idx.Stats().Chunks == 0 {
		return noIndexMessage, false
	}
	hits := idx.Search(query, limit)
	if len(hits) == 0 {
		return "未找到与「" + query + "」相关的代码。", false
	}
	ranked := make([]rankedHit, 0, len(hits))
	for _, hit := range hits {
		ranked = append(ranked, rankedHit{hit: hit})
	}
	return formatRanked(ranked, ""), false
}

// searchDep searches one dependency source only.
func searchDep(env Env, depName, query string, limit int) (string, bool) {
	dep, ok := findDep(env.Deps, depName)
	if !ok {
		return unknownDepMessage(env.Deps, depName), true
	}
	idx := env.DepIdx.IndexOf(dep.Path)
	if idx == nil {
		return depEmptyIndexMessage(env.DepIdx, depName, false), false
	}
	stats := idx.Stats()
	if stats.Chunks == 0 {
		return depEmptyIndexMessage(env.DepIdx, depName, stats.Building), false
	}
	hits := idx.Search(query, limit)
	if len(hits) == 0 {
		return "未找到与「" + query + "」相关的代码（依赖 " + depName + "）。", false
	}
	prefix := DepPathPrefix + depName + "/"
	ranked := make([]rankedHit, 0, len(hits))
	for _, hit := range hits {
		ranked = append(ranked, rankedHit{hit: hit, prefix: prefix})
	}
	note := ""
	if stats.Building {
		note = "注：该依赖索引仍在增量构建中，结果可能不完整。"
	}
	return formatRanked(ranked, note), false
}

// searchAll merges project and dependency hits; project hits are weighted 1.5x
// so same-score matches from the project rank first.
func searchAll(env Env, query string, limit int) (string, bool) {
	list := []rankedHit{}
	building := []string{}
	if env.Index != nil && env.Index.Stats().Chunks > 0 {
		for _, hit := range env.Index.Search(query, limit) {
			list = append(list, rankedHit{hit: hit, score: hit.Score * 1.5, origin: "项目"})
		}
	}
	for _, dep := range env.Deps {
		idx := env.DepIdx.IndexOf(dep.Path)
		if idx == nil {
			continue
		}
		stats := idx.Stats()
		if stats.Chunks == 0 {
			if stats.Building {
				building = append(building, dep.Name)
			}
			continue
		}
		for _, hit := range idx.Search(query, limit) {
			list = append(list, rankedHit{
				hit: hit, score: hit.Score,
				prefix: DepPathPrefix + dep.Name + "/", origin: dep.Name,
			})
		}
	}
	if len(list) == 0 {
		msg := "未找到与「" + query + "」相关的代码。"
		if len(building) > 0 {
			msg += "（依赖 " + strings.Join(building, "、") + " 的索引仍在构建中，结果可能不完整，可稍后重试）"
		}
		return msg, false
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].score > list[j].score })
	if len(list) > limit {
		list = list[:limit]
	}
	note := ""
	if len(building) > 0 {
		note = "注：依赖 " + strings.Join(building, "、") + " 的索引仍在构建中，结果可能不完整。"
	}
	return formatRanked(list, note), false
}

func depEmptyIndexMessage(m *deps.IndexManager, depName string, building bool) string {
	if building {
		return "依赖「" + depName + "」的索引正在后台构建，请稍后重试；期间可用 get_symbols / read_scope 直读。"
	}
	if m.ReadOnly() {
		return "依赖「" + depName + "」没有可用的索引快照（应用侧尚未构建）；可用 get_symbols / read_scope 直读。"
	}
	return "依赖「" + depName + "」的索引为空（未发现可索引的源文件）。"
}

// ---------------------------------------------------------------- dep paths

// splitDepPath splits "dep:<name>/<rel>" into its parts.
func splitDepPath(path string) (name, rel string, ok bool) {
	if !strings.HasPrefix(path, DepPathPrefix) {
		return "", "", false
	}
	rest := path[len(DepPathPrefix):]
	i := strings.IndexByte(rest, '/')
	if i <= 0 || i == len(rest)-1 {
		return "", "", false
	}
	return rest[:i], rest[i+1:], true
}

func findDep(depList []deps.Dependency, name string) (deps.Dependency, bool) {
	for _, dep := range depList {
		if dep.Name == name {
			return dep, true
		}
	}
	return deps.Dependency{}, false
}

// readDepFile reads a file inside a dependency root with the same guards as
// project reads (sensitive paths, workspace escape, 2MB cap).
func readDepFile(depList []deps.Dependency, depName, rel string) (string, string, bool) {
	dep, ok := findDep(depList, depName)
	if !ok {
		return "", unknownDepMessage(depList, depName), true
	}
	if err := workspace.AssertReadable(rel); err != nil {
		return "", err.Error(), true
	}
	abs, err := workspace.ResolveInside(dep.Path, rel)
	if err != nil {
		return "", err.Error(), true
	}
	info, err := os.Stat(abs)
	if err != nil || !info.Mode().IsRegular() {
		return "", "dep:" + depName + "/" + rel + " 不是文件。", true
	}
	if info.Size() > workspace.MaxReadSize {
		return "", "文件超过 2MB，请先用 get_symbols 定位更精确的范围。", true
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		return "", err.Error(), true
	}
	return string(data), "", false
}

func depReadScope(depList []deps.Dependency, depName, rel string, start, end int) (string, bool) {
	text, errMsg, isErr := readDepFile(depList, depName, rel)
	if isErr {
		return errMsg, true
	}
	lines := strings.Split(text, "\n")
	if start >= len(lines) {
		return "起始行超出文件末尾。", true
	}
	if end >= len(lines) {
		end = len(lines) - 1
	}
	display := DepPathPrefix + depName + "/" + rel
	return fmt.Sprintf("### [%s:%d-%d]\n\n```\n%s\n```",
		display, start+1, end+1, strings.Join(lines[start:end+1], "\n")), false
}

func depSymbols(depList []deps.Dependency, depName, rel string) (string, bool) {
	entry := symbols.LanguageByPath(rel)
	if entry == nil {
		return "不支持的文件类型：" + rel, true
	}
	text, errMsg, isErr := readDepFile(depList, depName, rel)
	if isErr {
		return errMsg, true
	}
	nodes := symbols.ExtractSymbols(rel, text, entry.ID)
	if len(nodes) == 0 {
		return "文件 " + rel + " 未识别到符号。", false
	}
	display := DepPathPrefix + depName + "/" + rel
	lines := []string{"## " + display + " 符号", ""}
	var add func(node model.SymbolNode, indent string)
	add = func(node model.SymbolNode, indent string) {
		lines = append(lines, fmt.Sprintf("%s- [%s] %s — %s (L%d-%d)", indent,
			node.Kind, node.Signature, node.Name, node.FullRange.Start.Line+1, node.FullRange.End.Line+1))
		for _, child := range node.Children {
			add(child, indent+"  ")
		}
	}
	for _, node := range nodes {
		add(node, "")
	}
	return strings.Join(lines, "\n"), false
}

func unknownDepMessage(depList []deps.Dependency, name string) string {
	if len(depList) == 0 {
		return "未配置任何依赖源（" + name + " 不存在）。"
	}
	names := make([]string, 0, len(depList))
	for _, dep := range depList {
		names = append(names, dep.Name)
	}
	return "未知依赖「" + name + "」，可用依赖源：" + strings.Join(names, "、") + "。"
}

// gitHead reads a dependency checkout's HEAD commit short hash (empty when not a git repo).
func gitHead(root string) string {
	return gitinfo.HeadShort(root)
}

func listDeps(env Env) string {
	if len(env.Deps) == 0 {
		return "未配置依赖源。可在设置 → 依赖源中配置，或在项目 .guanzhao/deps.json 中声明；Go 项目的 module cache 依赖会自动推断。"
	}
	requires := deps.ParseGoRequires(env.Root)
	lines := []string{fmt.Sprintf("## 依赖源（%d 个）", len(env.Deps)), ""}
	for _, dep := range env.Deps {
		entry := fmt.Sprintf("- **%s** `%s` [%s]", dep.Name, dep.Path, dep.Scope)
		info, err := os.Stat(dep.Path)
		if err != nil || !info.IsDir() {
			entry += " ⚠️ 路径不可用"
			lines = append(lines, entry)
			continue
		}
		if stats, ok := env.DepIdx.StatsOf(dep.Path); ok {
			switch {
			case stats.Chunks > 0:
				entry += fmt.Sprintf(" 索引：%d 文件 / %d 符号 / %d 代码块", stats.Files, stats.Symbols, stats.Chunks)
				if stats.Building {
					entry += "（增量构建中）"
				}
			case stats.Building:
				entry += " 索引：后台构建中"
			default:
				entry += " 索引：空"
			}
		} else if env.DepIdx.ReadOnly() {
			entry += " 无索引快照（get_symbols / read_scope 可直读）"
		} else {
			entry += " 索引：未构建（首次检索时自动构建）"
		}
		if head := gitHead(dep.Path); head != "" {
			entry += " git:" + head
		}
		if drift := depDriftInfo(dep, requires); drift != "" {
			entry += "\n  " + drift
		}
		lines = append(lines, entry)
	}
	lines = append(lines, "",
		"读取方式：get_symbols / read_scope 的 path 使用 `dep:<依赖名>/<相对路径>`；"+
			"search_code 传 dep 参数检索依赖源（依赖名或 \"all\"）。")
	return strings.Join(lines, "\n")
}

// depDriftInfo compares the project's required version (go.mod) against the
// dependency's local checkout. Module-cache sources are version-pinned by
// path (exact match); user checkouts are checked via git tags (an annotated
// tag is resolved through the git binary when needed).
func depDriftInfo(dep deps.Dependency, requires map[string]string) string {
	if len(requires) == 0 {
		return ""
	}
	modulePath := deps.GoModulePath(dep.Path)
	if modulePath == "" {
		return ""
	}
	version, ok := requires[modulePath]
	if !ok {
		return ""
	}
	if dep.Scope == "gomod" || strings.HasSuffix(dep.Path, "@"+version) {
		return "版本：require " + version + " · module cache 精确匹配。"
	}
	head := gitHead(dep.Path)
	if head == "" {
		return "版本：require " + version + " · 本地无 git 信息，无法核对（注意版本漂移）。"
	}
	tagHash := gitTagHash(dep.Path, version)
	switch {
	case tagHash == "":
		return "版本：require " + version + " · ⚠️ 本地 HEAD " + head + " 缺少 tag " + version + "（版本漂移）。"
	case gitHashMatches(dep.Path, tagHash, head):
		return "版本：require " + version + " · tag 匹配。"
	default:
		return "版本：require " + version + " · ⚠️ HEAD " + head + " ≠ tag " + version + "（版本漂移）。"
	}
}

// gitTagHash reads a tag's object hash from .git/refs/tags or packed-refs
// (empty when the tag is absent).
func gitTagHash(root, tag string) string {
	if data, err := os.ReadFile(filepath.Join(root, ".git", "refs", "tags", tag)); err == nil {
		return strings.TrimSpace(string(data))
	}
	packed, err := os.ReadFile(filepath.Join(root, ".git", "packed-refs"))
	if err != nil {
		return ""
	}
	prefix := " refs/tags/" + tag
	for _, line := range strings.Split(string(packed), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasSuffix(line, prefix) {
			return strings.Fields(line)[0]
		}
	}
	return ""
}

// gitHashMatches reports whether a full hash refers to the same commit as a
// short hash; annotated tags are resolved through the git binary first.
func gitHashMatches(root, fullHash, headShort string) bool {
	if strings.HasPrefix(fullHash, headShort) {
		return true
	}
	git, err := exec.LookPath("git")
	if err != nil {
		return false
	}
	out, err := exec.Command(git, "-C", root, "rev-parse", "--short", fullHash+"^{commit}").Output()
	if err != nil {
		return false
	}
	resolved := strings.TrimSpace(string(out))
	return resolved != "" && (resolved == headShort || strings.HasPrefix(resolved, headShort) || strings.HasPrefix(headShort, resolved))
}

func intArg(value any) int {
	if n, ok := value.(float64); ok {
		return int(n)
	}
	return 0
}
