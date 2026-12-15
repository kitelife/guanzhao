package mcpserver

import (
	"bufio"
	"crypto/sha1"
	"dev.guanzhao.app/internal/codetool"
	"dev.guanzhao.app/internal/deps"
	"dev.guanzhao.app/internal/index"
	"dev.guanzhao.app/internal/workspace"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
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
	depList := loadMCPDeps(workspace)
	depIdx := deps.NewSnapshotIndexManager(indexDir)

	reader := bufio.NewReaderSize(os.Stdin, 1<<20)
	writer := os.Stdout
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) > 0 {
			var req mcpRequest
			if json.Unmarshal(line, &req) == nil {
				if resp := handleMCPRequest(store, workspace, depList, depIdx, req); resp != nil {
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

// loadMCPDeps merges the launcher-provided dependency list (GUANZHAO_DEPS, a JSON
// array of {name, path}), the project's .guanzhao/deps.json, and sources inferred
// from go.mod requires mapped onto the module cache. Unlike the app, there is no
// trust dialog here: an MCP client runs at the user's own direction, and inferred
// sources can only point inside GOMODCACHE. Later additions win on name conflicts
// (project > app-provided > inferred).
func loadMCPDeps(workspace string) []deps.Dependency {
	merged := map[string]deps.Dependency{}
	order := []string{}
	add := func(name, path, scope string) {
		name = strings.TrimSpace(name)
		if err := deps.ValidateName(name); err != nil {
			return
		}
		path = deps.ExpandPath(path, workspace)
		if err := deps.ValidatePath(path); err != nil {
			return
		}
		if _, exists := merged[name]; !exists {
			order = append(order, name)
		}
		merged[name] = deps.Dependency{Name: name, Path: path, Scope: scope}
	}
	for _, dep := range deps.InferGoDeps(workspace) {
		add(dep.Name, dep.Path, dep.Scope)
	}
	for _, dep := range deps.LoadEnvConfig(os.Getenv("GUANZHAO_DEPS")) {
		add(dep.Name, dep.Path, "global")
	}
	if project, err := deps.ReadProjectConfig(workspace); err == nil {
		for _, dep := range project {
			add(dep.Name, dep.Path, "project")
		}
	}
	out := make([]deps.Dependency, 0, len(order))
	for _, name := range order {
		if len(out) >= deps.MaxDeps {
			break
		}
		out = append(out, merged[name])
	}
	return out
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

func handleMCPRequest(store *mcpIndex, workspace string, depList []deps.Dependency, depIdx *deps.IndexManager, req mcpRequest) map[string]any {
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
		text := callMCPTool(store, workspace, depList, depIdx, params.Name, params.Arguments)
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
			Description: "在当前代码库中检索代码（关键词 BM25 + 符号名命中），返回最相关的代码块，含路径与行号范围。指定 dep 参数可检索依赖源（本地代码库）。",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"query": map[string]any{"type": "string", "description": "检索关键词、符号名或问题描述"},
					"limit": map[string]any{"type": "integer", "minimum": 1, "maximum": 20, "description": "返回条数，默认 8"},
					"dep":   map[string]any{"type": "string", "description": "检索范围：缺省仅当前项目；填依赖名仅检索该依赖源；填 \"all\" 跨项目与全部依赖源合并检索（项目命中加权靠前）。可用依赖名见 list_deps。"},
				},
				"required": []string{"query"},
			},
		},
		{
			Name: "get_symbols", Title: "查询文件符号",
			Description: "列出指定文件的结构大纲（类/函数/方法及其行号范围）。path 支持依赖源路径 dep:<依赖名>/<相对路径>。",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"path": map[string]any{"type": "string", "description": "相对项目根的文件路径，或 dep:<依赖名>/<相对路径>"},
				},
				"required": []string{"path"},
			},
		},
		{
			Name: "read_scope", Title: "按范围精读代码",
			Description: "读取指定文件的行范围（闭区间，0-based）。单次最多 400 行。path 支持依赖源路径 dep:<依赖名>/<相对路径>。",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"path":      map[string]any{"type": "string", "description": "相对项目根的文件路径，或 dep:<依赖名>/<相对路径>"},
					"startLine": map[string]any{"type": "integer", "minimum": 0},
					"endLine":   map[string]any{"type": "integer", "minimum": 0},
				},
				"required": []string{"path", "startLine", "endLine"},
			},
		},
		{
			Name: "project_info", Title: "项目索引信息",
			Description: "返回当前代码库索引的统计信息（文件/符号/代码块数量）、git 仓库状态（分支/HEAD/未提交改动）与依赖源数量。",
			InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
		},
		{
			Name: "list_deps", Title: "依赖源列表",
			Description: "列出可用的依赖源（本地路径、git 版本信息）；依赖源代码可经 dep:<依赖名>/<相对路径> 读取。",
			InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
		},
	}
}

func callMCPTool(store *mcpIndex, workspace string, depList []deps.Dependency, depIdx *deps.IndexManager, name string, args map[string]any) string {
	text, _ := codetool.Run(codetool.Env{
		Index:  store.store,
		Root:   workspace,
		Deps:   depList,
		DepIdx: depIdx,
	}, name, args)
	return text
}
