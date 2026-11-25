# 观照 · 代码辅助阅读工具

针对**项目 / 文件 / 类 / 函数 / 代码块**向大模型提问的桌面应用。
设计文档见 [`docs/代码辅助阅读工具-设计文档.md`](docs/代码辅助阅读工具-设计文档.md)。

## 技术栈

- **[mygo](https://github.com/egoist/mygo)**（Go，纯 Go 无 cgo）：窗口、菜单、文件系统、
  文件监听、系统钥匙串、LSP 子进程 —— 单二进制、系统 WebView，不内嵌 Chromium/Node。
- **Go 后端 + React 19 / TypeScript 前端**（Vite 8）：前后端通过 mygo 的**类型化绑定**
  （`mygo generate` 生成 `src/renderer/src/mygo.ts`）通信；`window.guanzhao` 契约由
  `src/renderer/src/bridge.ts` 适配，React 组件保持原样。
- **Monaco Editor**：只读代码视图（高亮/折叠/minimap）。
- **tree-sitter（web-tree-sitter 0.25.10 + tree-sitter-wasms）**：运行在**渲染进程**，
  负责精确大纲与光标作用域；索引侧的符号由 Go 侧启发式提取。
- **Go 原生 LLM 客户端**：直接对接 **Anthropic Messages API** 与 **OpenAI 兼容
  Chat Completions**（OpenAI / Ollama / LM Studio / 各类网关），流式文本 + 工具调用；
  **不依赖外部 pi / Node / CLI**。模型、端点与 API Key 在设置页配置，密钥存系统钥匙串。

> 从 Electron 迁移而来：原 Electron 安装包约 400MB（asar 156MB + Chromium/Node）；
> 现在 macOS `.app` 约 **49MB**（含 25MB tree-sitter 语法与 Monaco 前端），无原生依赖、
> 无外部运行时依赖。

## 目录结构

```
apps/desktop/
  main.go                  mygo 入口（绑定服务；可选 `mcp` 子命令）
  go.mod                   module dev.guanzhao.app/desktop（带域名，供 mygo generate 解析文档）
  internal/
    model/                 跨层 DTO（JSON 契约，对应 packages/protocol）
    workspace/             项目生命周期、文件树、忽略规则、敏感路径守卫
    symbols/               语言注册表 + 启发式符号提取
    index/                 符号/分块倒排索引、Repo Map、混合检索（词法 + 向量）与快照
    embedding/             OpenAI 兼容 Embedding 客户端 + 托管本地 llama.cpp sidecar 适配
    embedlocal/            本地 embedding 运行时下载/启动/健康检查
    llm/                   Anthropic Messages / OpenAI 兼容 Chat Completions 流式客户端
    lsp/                   手写 JSON-RPC LSP 客户端与会话管理
    notes/                 阅读笔记/标注存储
    prefs/                 preferences.json + 系统钥匙串（失败回退 0600 文件）
    fonts/                 系统字体枚举（CoreText / 扫描）
    codetool/              只读代码工具（search_code/get_symbols/read_scope/project_info）
    mcpserver/             stdio MCP server（复用 codetool 与索引快照）
    app/                   应用层：装配、绑定门面、对话编排、上下文构建、设置服务
  src/renderer/            React UI（Monaco、对话、大纲、设置）
    src/api/bridge.ts      window.guanzhao ← mygo 生成的类型化客户端
    src/lib/               theme / fonts / system-fonts / tree-sitter 大纲
    src/markdown/          react-markdown 渲染、KaTeX、SVG、embed 插件
    src/stores/app.ts      Zustand 应用状态
    src/components/        chat / code / files / notes / layout / settings
    src/mygo.ts            `mygo generate` 产物（勿手改）
  public/wasm/             tree-sitter 运行时与语法（由 scripts/sync-wasm.mjs 生成）
  resources/               应用图标
  mygo.config.ts           mygo 配置（名称/标识/前端构建/输出目录）
packages/protocol/         共享领域类型（zod）
packages/lang-registry/    语言注册表（新增语言 = 加一条数据）
packages/shared/           工具函数（token 估算 / 截断 / id；浏览器可用）
docs/                      设计文档与 ADR
```

分层约定：`internal/model` 只放 DTO，不依赖任何内部包；`workspace/symbols/index/…`
是独立领域包；`app` 负责装配与绑定，其 `aliases.go` 保留绑定层类型词汇，因此
`mygo generate` 生成的 TypeScript 名称不变。

## 开发

要求：**Go ≥ 1.27.3**、**Bun ≥ 1.4**（前端工具链与 workspace 脚本）。

```bash
bun install           # 首次安装（mygo-cli / mygo-runtime / Vite / Monaco / tree-sitter）
bun run dev           # mygo dev：启动 Vite + 构建并运行开发版应用（Go 改动自动重启）
bun run typecheck     # 渲染端 tsc + go vet
bun run test          # Go 单元/集成测试（索引、符号、忽略规则、LLM 流式、工具循环、回放）
bun run build         # mygo build：前端嵌入二进制 → build/darwin-arm64/观照.app
```

`mygo build` 在 macOS 上会继续生成 dmg；受限环境（无 `hdiutil` 权限）可加
`-skip-dmg` 只出 `.app`。开发调试可直接在 `apps/desktop` 里运行
`bun node_modules/mygo-cli/bin/mygo.js dev`。

> `public/wasm/` 由 `scripts/sync-wasm.mjs` 在 dev/build 前生成，不入库。

### 对话能力（模型配置）

首次使用打开 设置 → **模型（对话）**：

| 字段 | 说明 |
|---|---|
| 接口类型 | `anthropic`（Messages API）或 `openai`（Chat Completions 兼容） |
| Endpoint | 留空使用官方地址；Ollama 填 `http://localhost:11434/v1` |
| 模型 | 例如 `claude-sonnet-4-5` / `gpt-4.1-mini` / `qwen2.5-coder` |
| 上下文窗口 | tokens；用于提问上下文预算（默认 128k） |
| API Key | 存系统钥匙串；本地 Ollama 可留空 |

设置页「对话行为」还可调整工具调用轮次上限（默认 16，范围 1–50）。

「测试连接」会发一个最小流式请求。提问流程：

1. `ContextBuilder` 按作用域组装上下文（目标代码、符号结构、Repo Map、混合检索、笔记），
   按模型窗口裁剪并显式标注省略；
2. Go 客户端流式请求模型，文本增量经事件推给渲染端；
3. 模型可调用只读工具 `search_code` / `get_symbols` / `read_scope` / `project_info`
   （最多 16 轮，可在设置页调整），结果回填后继续生成；
4. 会话按项目归档，完整转录（文本/思考/工具调用/用量）落
   `userData/sessions/<id>.jsonl`，历史会话可回放并「继续此会话」。

### 向量检索（可选）

设置页「向量检索（Embedding）」启用后，后台把代码块发送到 OpenAI 兼容的
`POST <endpoint>/embeddings`：

- 默认 `http://localhost:11434/v1` + `nomic-embed-text`（Ollama，可全离线）；
- API Key 存系统钥匙串（不可用时退化为 0600 权限的 `preferences.json` 字段）；
- 向量与索引一起写入 `userData/index/<hash>.json` 快照；词法 + 向量 RRF 融合；
  端点不可用时静默降级为词法检索。

## 已实现

- **亮色 / 暗色主题**（默认亮色）：顶栏一键切换、设置页可选，偏好持久化；Monaco 与原生窗口外观同步
- 打开项目目录、文件树（.gitignore / 内置忽略规则过滤）、Monaco 只读代码视图
- 渲染进程 tree-sitter 结构大纲（类/接口/结构体/枚举/函数/方法，含嵌套）
- 作用域提问：自动（选区 → 代码块 / 光标 → 函数 / 否则 → 文件）/ 当前文件 / 整个项目
- **Go 原生对话**：Anthropic / OpenAI 兼容流式、思考内容存档、工具执行展示、
  `[path:start-end]` 引用跳转并高亮、中止（abort）与生成中补充指令（steer）
- ContextBuilder：作用域代码、符号结构、Repo Map、项目文件树、混合检索、笔记；
  设置页可逐项启停；按模型窗口动态预算，超预算显式标注省略
- **LSP**（Go 实现的 JSON-RPC 客户端）：悬停、定义跳转（Cmd/Ctrl+Click 走应用打开流程）、
  查找引用、诊断（编辑器 markers + 问题面板）；惰性启动、崩溃退避、空闲回收、切换项目重建
- **语义索引**（纯 Go）：符号表 + 代码块 + 倒排检索（BM25 + 符号名加权 + CJK 二元组）；
  打开项目后台构建、原生文件监听增量更新；快照落盘（`userData/index`）
- **Repo Map**：符号引用度 + 查询聚焦排序的签名级项目摘要
- **会话持久化与完整回放**：转录 JSONL 为真相源；历史会话可回放并继续
- **笔记/标注**：`<项目根>/.guanzhao/notes.json`，随代码库共享；行号槽标记与跳转
- **设置页**：模型配置/测试、language server 检测与一键安装、索引重建、
  ContextProvider 启停、向量配置
- **可选**：应用二进制支持 `观照 mcp`（stdio MCP server），供其它 MCP 客户端使用只读代码工具

## 迁移备忘（与 Electron 版的关键差异）

- **对话底座从 pi 换成 Go 客户端**：不再需要安装 pi / Node；多轮上下文、工具循环、
  转录与回放均由应用自身实现。支持 Anthropic Messages API 与 OpenAI 兼容接口。
- **索引不依赖 SQLite**：原 `node:sqlite` + FTS5 换成 Go 内存倒排索引 + JSON 快照
  （原子 rename，写入按 3s 防抖）。索引整体常驻内存，超大项目（数万文件）的快照体积与
  重建时间会明显高于 SQLite 版；后续可下沉到纯 Go 的嵌入式 KV/存储，接口不变。
- **符号提取有两套**：渲染端 tree-sitter 负责 UI 精确大纲；Go 侧用「声明正则 + 括号/缩进
  扫描」生成索引用符号（纯 Go 无 cgo）。作用域提问时渲染端把精确的
  `range/signature/name` 随 `AskScope` 发给 Go，Go 优先使用。
- **API Key 迁移**：Electron 的 `safeStorage` 密文无法解密，升级后需在设置页重新填写一次。
- **旧 pi 会话**：此前 pi 写的 JSONL 不再解析；历史面板对旧会话退回索引快照（仅问题/回答，
  无工具调用与用量回放）。新会话的转录完整保存在 `userData/sessions`。
- **tree-sitter 在浏览器**：`web-tree-sitter` 的 wasm 与语法从 `public/wasm` 加载；
  生产 CSP 需允许 `'wasm-unsafe-eval'`。

## 版本约束备忘

- `web-tree-sitter` 锁定 **0.25.10**：`tree-sitter-wasms` 0.1.13 的 grammar ABI 与 0.26+
  的 dylink 格式不兼容；升级 grammar 来源前不要动这个版本。
- `tree-sitter-wasms` 0.1.13 缺少 `markdown` 语法：该语言降级为整块文本索引
  （`scripts/sync-wasm.mjs` 会跳过缺失语法）。
- OpenAI 兼容端点按 `<base>/v1/chat/completions` 拼接（base 已含 `/v1` 或
  `/chat/completions` 时不会重复）；Anthropic 按 `<base>/v1/messages`。
- LSP 沿用 PATH 检测（`typescript-language-server` / `pyright` 等），未安装时静默降级。
- 单文件超过 2MB 不进索引；全项目索引安全上限 5 万文件。

## 打包

```bash
cd apps/desktop
bun run build                    # → build/darwin-arm64/观照.app（≈49MB）
bun node_modules/mygo-cli/bin/mygo.js build -skip-dmg   # 受限环境只出 .app
```

- 产物架构默认本机架构；`-platform darwin/universal` 出通用包，`-platform linux/amd64`
  `-platform windows/amd64` 可跨平台编译（纯 Go，无 cgo）。
- 正式分发需配置 `macos.signingIdentity` 与公证（见 mygo 文档
  `docs/distribution.md`）；当前为 ad-hoc 签名。
