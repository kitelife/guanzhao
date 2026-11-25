package mcpserver

import (
	"bufio"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"dev.guanzhao.app/desktop/internal/codetool"
	"dev.guanzhao.app/desktop/internal/index"
	"dev.guanzhao.app/desktop/internal/workspace"
	"os"
	"path/filepath"
)

const mcpEntryName = "guanzhao-code"

// ---------------------------------------------------------------- MCP server

type mcpRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type mcpTool struct {
	Name        string         `json:"name"`
	Title       string         `json:"title,omitempty"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

// Run runs as a stdio MCP server (launched by pi, sharing the read-only index snapshot
// with the main process).
func Run() {
	workspace := os.Getenv("GUANZHAO_WORKSPACE")
	if workspace == "" {
		workspace, _ = os.Getwd()
	}
	workspace, _ = filepath.Abs(workspace)
	indexDir := os.Getenv("GUANZHAO_INDEX_DIR")
	if indexDir == "" {
		indexDir = filepath.Join(workspace, ".guanzhao", "index")
	}
	store := loadMCPIndex(workspace, indexDir)

	reader := bufio.NewReaderSize(os.Stdin, 1<<20)
	writer := os.Stdout
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			var req mcpRequest
			if json.Unmarshal(line, &req) == nil {
				if resp := handleMCPRequest(store, workspace, req); resp != nil {
					data, _ := json.Marshal(resp)
					_, _ = writer.Write(append(data, '\n'))
				}
			}
		}
		if err != nil {
			return
		}
	}
}

// mcpIndex is a read-only index (loaded from a snapshot written by the main process).
type mcpIndex struct {
	store *index.Index
	root  string
}

func loadMCPIndex(root, indexDir string) *mcpIndex {
	sum := sha1.Sum([]byte(root))
	path := filepath.Join(indexDir, hex.EncodeToString(sum[:])[:16]+".json")
	return &mcpIndex{store: index.OpenSnapshot(workspace.New(), path), root: root}
}

func (m *mcpIndex) search(query string, limit int) []index.SearchHit {
	return m.store.Search(query, limit)
}

func handleMCPRequest(store *mcpIndex, workspace string, req mcpRequest) map[string]any {
	base := map[string]any{"jsonrpc": "2.0"}
	if len(req.ID) > 0 {
		base["id"] = req.ID
	}
	switch req.Method {
	case "initialize":
		version := "2024-11-05"
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &params)
		if params.ProtocolVersion != "" {
			version = params.ProtocolVersion
		}
		base["result"] = map[string]any{
			"protocolVersion": version,
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]any{"name": mcpEntryName, "version": "0.1.0"},
		}
		return base
	case "notifications/initialized", "initialized":
		return nil
	case "ping":
		base["result"] = map[string]any{}
		return base
	case "tools/list":
		base["result"] = map[string]any{"tools": mcpTools()}
		return base
	case "tools/call":
		var params struct {
			Name      string         `json:"name"`
			Arguments map[string]any `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			base["error"] = map[string]any{"code": -32602, "message": "invalid params"}
			return base
		}
		text := callMCPTool(store, workspace, params.Name, params.Arguments)
		base["result"] = map[string]any{"content": []map[string]any{{"type": "text", "text": text}}}
		return base
	}
	if len(req.ID) == 0 {
		return nil
	}
	base["error"] = map[string]any{"code": -32601, "message": "method not found: " + req.Method}
	return base
}

func mcpTools() []mcpTool {
	return []mcpTool{
		{
			Name: "search_code", Title: "搜索代码",
			Description: "在当前代码库中检索代码（关键词 BM25 + 符号名命中），返回最相关的代码块，含路径与行号范围。",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query": map[string]any{"type": "string", "description": "检索关键词、符号名或问题描述"},
					"limit": map[string]any{"type": "integer", "minimum": 1, "maximum": 20, "description": "返回条数，默认 8"},
				},
				"required": []string{"query"},
			},
		},
		{
			Name: "get_symbols", Title: "查询文件符号",
			Description: "列出指定文件的结构大纲（类/函数/方法及其行号范围）。",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"path": map[string]any{"type": "string", "description": "相对项目根的文件路径"},
				},
				"required": []string{"path"},
			},
		},
		{
			Name: "read_scope", Title: "按范围精读代码",
			Description: "读取指定文件的行范围（闭区间，0-based）。单次最多 400 行。",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"path":      map[string]any{"type": "string"},
					"startLine": map[string]any{"type": "integer", "minimum": 0},
					"endLine":   map[string]any{"type": "integer", "minimum": 0},
				},
				"required": []string{"path", "startLine", "endLine"},
			},
		},
		{
			Name: "project_info", Title: "项目索引信息",
			Description: "返回当前代码库索引的统计信息（文件/符号/代码块数量）。",
			InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
		},
	}
}

func callMCPTool(store *mcpIndex, workspace, name string, args map[string]any) string {
	text, _ := codetool.Run(store.store, workspace, name, args)
	return text
}
