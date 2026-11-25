package app

// Read-only code tools: the chat tool loop and the MCP server share the same implementation.

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func codeToolSpecs() []ToolSpec {
	return []ToolSpec{
		{
			Name: "search_code",
			Description: "在当前代码库中检索代码（关键词 BM25 + 符号名命中），返回最相关的代码块，" +
				"含路径与行号范围。用于主动查找相关实现。",
			Schema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query": map[string]any{"type": "string", "description": "检索关键词、符号名或问题描述"},
					"limit": map[string]any{
						"type": "integer", "minimum": 1, "maximum": 20,
						"description": "返回条数，默认 8",
					},
				},
				"required": []string{"query"},
			},
		},
		{
			Name: "get_symbols",
			Description: "列出指定文件的结构大纲（类/函数/方法及其行号范围），" +
				"用于了解文件组织或定位代码。",
			Schema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"path": map[string]any{"type": "string", "description": "相对项目根的文件路径"},
				},
				"required": []string{"path"},
			},
		},
		{
			Name: "read_scope",
			Description: "读取指定文件的行范围（闭区间，0-based），配合 search_code/get_symbols " +
				"的行号使用。单次最多 400 行。",
			Schema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"path":      map[string]any{"type": "string", "description": "相对项目根的文件路径"},
					"startLine": map[string]any{"type": "integer", "minimum": 0, "description": "起始行（0-based）"},
					"endLine":   map[string]any{"type": "integer", "minimum": 0, "description": "结束行（0-based，含）"},
				},
				"required": []string{"path", "startLine", "endLine"},
			},
		},
		{
			Name:        "project_info",
			Description: "返回当前代码库索引的统计信息（文件/符号/代码块数量），用于判断索引是否就绪。",
			Schema:      map[string]any{"type": "object", "properties": map[string]any{}},
		},
	}
}

const noIndexMessage = "当前没有可用的代码索引。请基于已有上下文回答。"

// runCodeTool executes a read-only tool and returns the result text and whether it failed.
func runCodeTool(index *Index, workspace, name string, args map[string]any) (string, bool) {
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
		if index == nil || index.Stats().Chunks == 0 {
			return noIndexMessage, false
		}
		hits := index.Search(query, limit)
		if len(hits) == 0 {
			return "未找到与「" + query + "」相关的代码。", false
		}
		parts := make([]string, 0, len(hits))
		for i, hit := range hits {
			hitName := ""
			if hit.Name != "" {
				hitName = " " + hit.Name
			}
			signature := ""
			if hit.Signature != "" {
				signature = "`" + hit.Signature + "`\n"
			}
			parts = append(parts, fmt.Sprintf("### %d. [%s:%d-%d]%s\n%s\n```\n%s\n```",
				i+1, hit.Path, hit.StartLine+1, hit.EndLine+1, hitName, signature, hit.Snippet))
		}
		return strings.Join(parts, "\n\n"), false
	case "get_symbols":
		rel, _ := args["path"].(string)
		if rel == "" {
			return "缺少 path 参数。", true
		}
		if index == nil {
			return noIndexMessage, false
		}
		symbols := index.symbolsInFile(rel)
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
		if err := assertReadable(rel); err != nil {
			return err.Error(), true
		}
		if workspace == "" {
			return "工作区未打开。", true
		}
		abs, err := resolveInside(workspace, rel)
		if err != nil {
			return err.Error(), true
		}
		info, err := os.Stat(abs)
		if err != nil || !info.Mode().IsRegular() {
			return rel + " 不是文件。", true
		}
		if info.Size() > maxReadSize {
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
		if index == nil {
			return noIndexMessage, false
		}
		stats := index.Stats()
		return fmt.Sprintf("项目根：%s\n项目索引：%d 个文件 / %d 个符号 / %d 个代码块。",
			workspace, stats.Files, stats.Symbols, stats.Chunks), false
	}
	return "未知工具：" + name, true
}

func intArg(value any) int {
	if n, ok := value.(float64); ok {
		return int(n)
	}
	return 0
}

func resolveInside(root, rel string) (string, error) {
	abs := filepath.Join(root, filepath.FromSlash(rel))
	clean := filepath.Clean(abs)
	if clean != root && !strings.HasPrefix(clean, root+string(filepath.Separator)) {
		return "", errors.New("路径越界: " + rel)
	}
	return clean, nil
}
