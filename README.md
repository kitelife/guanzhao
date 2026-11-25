# 观照 · 代码辅助阅读工具

针对**项目 / 文件 / 类 / 函数 / 代码块**向大模型提问的桌面应用。
设计文档见 [`docs/代码辅助阅读工具-设计文档.md`](docs/代码辅助阅读工具-设计文档.md)。

## 技术栈

- **Electron 45 + TypeScript + React 19**（electron-vite 6 / Vite 8）
- **Monaco Editor**：只读代码视图（高亮/折叠/minimap）
- **tree-sitter（web-tree-sitter 0.25.10 + tree-sitter-wasms）**：多语言符号提取、大纲、作用域定位
- **[Pi](https://github.com/earendil-works/pi)**（`@earendil-works/pi-coding-agent`）：agent/chat 底座
  （统一多 Provider LLM API、agent loop、会话持久化，经 `RpcClient` 以 RPC 子进程集成）

## 目录结构

```
apps/desktop/          Electron 应用（main / preload / renderer）
packages/protocol/     共享领域类型与 IPC 契约（zod）
packages/lang-registry/ 语言注册表（附录 A 的代码化，新增语言 = 加一条数据）
packages/treesitter/   统一符号提取（跨语言）
packages/shared/       工具函数（token 估算 / 截断 / id）
docs/                  设计文档
```

## 开发

要求 Node ≥ 22.19。

```bash
pnpm install          # Electron 二进制可选：ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install
pnpm dev              # 启动开发模式
pnpm typecheck        # 全仓类型检查
pnpm build            # 构建
pnpm test             # 测试（tree-sitter 冒烟）
```

### 对话能力（Pi）

提问走 Pi agent：首次使用需安装并配置 Pi（`pi` CLI 会被 `@earendil-works/pi-coding-agent` 一并提供，
但 provider 凭证需自行配置）：

```bash
curl -fsSL https://pi.dev/install.sh | sh   # 或使用包内 CLI
pi  # 在任意目录运行 /login 连接订阅或 API key
```

未配置 provider 时提问会返回错误提示，阅读/大纲/高亮功能不受影响。

### 向量检索（可选）

设置页「向量检索（Embedding）」启用后，后台会把代码块发送到 OpenAI 兼容的
`POST <endpoint>/embeddings` 做向量化：

- 默认 `http://localhost:11434/v1` + `nomic-embed-text`（Ollama，可全离线）；
- OpenAI 等云端：填 `https://api.openai.com/v1` + `text-embedding-3-small` 与 API Key；
- 启用前请确认隐私边界：整库代码块会外发给该端点（本地 Ollama 除外）。

向量存 SQLite（Float32 BLOB），检索时在内存做余弦相似度并与 FTS5 结果 RRF 融合；
内存索引受 chunk 数（20 万）与元素总量（约 6000 万 float）双重上限约束，超限截断/退回词法检索。
也可用设置页「测试连接」验证端点后手动「重建向量索引」。

## 已实现（M1–M4）

- 打开项目目录、文件树（.gitignore / 内置忽略规则过滤）
- Monaco 只读代码视图（多语言高亮）
- tree-sitter 结构大纲（类/接口/结构体/枚举/函数/方法，含嵌套）
- 作用域提问：自动（选区 → 代码块 / 光标 → 函数 / 否则 → 文件）/ 当前文件 / 整个项目
- Pi 集成：RPC 子进程（`RpcClient`）、流式回答、工具执行展示、`[path:start-end]` 引用**跳转到行并高亮**
- ContextBuilder：作用域上下文组装 + token 预算截断（显式标注省略）；回答规范经 pi
  `--append-system-prompt` 注入（prompt-spec.ts 随应用分发）
- **LSP 管理器**（vscode-jsonrpc）：悬停、定义跳转（Ctrl+Click）、查找引用、**诊断**（编辑器
  markers + 问题面板）；注册语言自动对接对应 language server（PATH 检测，缺失静默降级）
- **语义索引**（`node:sqlite` + FTS5）：符号表 + 代码块 + BM25/符号名混合检索，打开项目后台构建、
  mtime 增量更新
- **Repo Map**：符号引用图 + 查询聚焦排序的项目签名级摘要，支撑项目级提问
- **MCP 只读工具桥**：`search_code` / `get_symbols` / `read_scope` / `project_info`
  以 stdio MCP server 注册进 pi（`~/.pi/agent/mcp.json`），agent 可主动检索与精读代码
- **会话持久化**：会话/问答索引落 SQLite（`guanzhao.db`），历史会话浏览；消息真相源在 pi JSONL
- **设置页**：language server 状态检测 / 一键安装（npm、go、rustup）/ 复制安装命令；pi 配置状态；
  索引重建
- **打包**：electron-builder 配置（macOS dmg / Windows nsis / Linux AppImage），`pnpm dist` 先构建
  未签名包
- **笔记/标注**：选中代码 / 光标所在函数 / AI 回答一键存为笔记，落盘项目侧
  `.guanzhao/notes.json`（随代码库共享）；右侧「笔记」标签页浏览/编辑/删除，Monaco 行号槽标记，
  点击跳转锚点。
- **插件化 ContextProvider**：ContextBuilder 改为「编排器 + Provider 注册表」，内置
  `scope-code` / `symbol-structure` / `repo-map` / `project-files` / `retrieval` / `notes`；
  设置页可逐项启停，
  偏好持久化到 `userData/preferences.json`，超预算仍显式标注省略。新增上下文来源只需实现
  `ContextProvider` 并注册。
- **pi 会话隔离与完整回放**：每次新对话通过 `newSession` 获得干净上下文（多轮自动复用，
  历史会话按路径 `switchSession`）；记录 pi JSONL 路径，历史面板解析 JSONL 完整回放
  （文本/思考/工具调用与结果/压缩摘要 + token 用量），文件缺失时回退索引快照；
  历史会话可「继续此会话」恢复 pi 上下文后接着提问。
- **向量检索增强（可选）**：设置页启用 OpenAI 兼容 `/embeddings`（默认本地 Ollama
  `http://localhost:11434/v1` + `nomic-embed-text`）；chunk 向量以 Float32 BLOB 存 SQLite，
  内存余弦召回与词法结果 RRF 融合；模型变更自动增量重算，端点不可用时静默降级词法检索。
  API Key 经 safeStorage 加密；MCP `search_code` 仍走词法（不持有查询 embedding 凭证）。

## 规划中

多根工作区、Web 版（CodeMirror 轻量内核复用）、代码签名与自动更新。

## 版本约束备忘

- `web-tree-sitter` 锁定 **0.25.10**：`tree-sitter-wasms` 0.1.13 的 grammar ABI 与 0.26+ 的
  dylink 格式不兼容（`Language.load` 抛空错误）；升级 grammar 来源前不要动这个版本。
- `node:sqlite`（Node ≥ 22.13 内置，含 FTS5）为索引存储；Electron 45 内嵌 Node 满足。
- LSP 集成测试用 npm 安装的 `typescript-language-server` 与 `pyright`（devDependencies），
  真实进程端到端验证 hover/definition/references。
- 向量列 `chunk.embedding` 为 Float32 小端 BLOB；进程内余弦索引上限 20 万 chunk（超出退回词法）。
  未引入 `sqlite-vec`，避免平台二进制分发负担。
