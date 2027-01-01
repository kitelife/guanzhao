<div align="center">
  <img src="resources/icon.png" width="112" alt="观照" />

  <h1>观照 · Guanzhao</h1>

  <p><strong>把陌生的代码库，读成一本看得懂的书。</strong></p>

  <p>一款只做「读懂代码」这一件事的 macOS 桌面应用。<br>
  左边读代码，右边问 AI —— 从整个项目、单个文件、类、函数到任意一段选区，<br>
  都能成为提问的起点；回答里的每个引用，都能一键跳回源码。</p>

  <p>
    <img src="https://img.shields.io/badge/macOS-13%2B-1F2933?logo=apple&logoColor=white" alt="macOS 13+">
    <img src="https://img.shields.io/github/v/release/kitelife/guanzhao?color=2F6F73&label=release" alt="Release">
    <img src="https://img.shields.io/badge/Go-1.27-00ADD8?logo=go&logoColor=white" alt="Go 1.27">
    <img src="https://img.shields.io/badge/mygo-0.10-2F6F73" alt="mygo 0.10">
    <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white" alt="React 19">
    <img src="https://img.shields.io/badge/Monaco-0.58-4B6A88" alt="Monaco 0.58">
    <img src="https://img.shields.io/badge/tree--sitter-0.25-3E7C59" alt="tree-sitter 0.25">
    <br>
    <a href="https://github.com/kitelife/guanzhao/actions/workflows/build-macos.yml"><img src="https://github.com/kitelife/guanzhao/actions/workflows/build-macos.yml/badge.svg" alt="Build macOS"></a>
  </p>

  <p>
    <a href="https://github.com/kitelife/guanzhao/releases/latest"><strong>下载 macOS 版</strong></a>
    ·
    <a href="#快速开始">快速开始</a>
    ·
    <a href="#本地开发">本地开发</a>
    ·
    <a href="docs/代码辅助阅读工具-设计文档.md">设计文档</a>
  </p>
</div>

---

## 你是否也经历过这些时刻

- 刚接手一个项目，打开 IDE 看到几千个文件，不知道该从哪读起；
- 把一段代码贴给 AI，它答得头头是道，却不知道这段代码在仓库里的位置和上下文；
- 追问「这个函数被谁调用」「这个依赖库为什么这样表现」，只能自己一层层翻。

IDE 擅长编辑、运行与调试，但面对陌生仓库，**「看懂」仍然是最贵的一步**。

观照只做一件事：把**你正在看的代码**，连同它所在的文件、类、函数与项目结构一起交给模型；再把模型的回答，精确地指回源码。

> 名字取自「观照」——先观其形，再照其意。阅读不是替换，而是理解。

## 它有什么不一样

### 1. 以作用域为提问单位

不必手动拼上下文，也不用整文件粘贴。

| 作用域 | 触发方式 | 模型看到的上下文 |
| --- | --- | --- |
| **自动** | 有选区问选区；光标在函数内问该函数；否则问当前文件 | 目标代码 + 精确符号结构 |
| **当前文件** | 在作用域下拉框中选择 | 整文件 + 文件大纲 |
| **整个项目** | 在作用域下拉框中选择 | Repo Map + 混合检索命中的代码片段 |

- 提问前就能看到将发送的代码范围，心里有数；
- 输入框里键 `@` 可直接引用项目文件，自动补全路径；
- 上下文按当前模型的窗口大小动态裁剪，被省略的部分**显式标注**，而不是悄悄截断；
- 选区提问时，渲染进程把 tree-sitter 解析出的精确范围、签名与名称一并交给 Go 侧，不靠正则猜结构。

### 2. 回答，可以走回代码

- 流式输出文本、思考过程、工具调用与 token 用量；
- 回答中的 `[path:start-end]` 引用可点击，直接定位并高亮源码；
- 生成过程中可随时中止，也可以直接补充指令（steer），不必重新提问；
- Markdown、GFM、KaTeX 与 Mermaid 完整渲染，代码块自带高亮。

### 3. 模型会自己去找代码

- 内置**只读**代码工具：`search_code`、`get_symbols`、`read_scope`、`project_info`、`list_deps`；
- 默认最多 16 轮工具调用（设置页可调 1–50），工具结果回填后继续生成；
- 工具面保持只读：不能写文件、不能执行命令，边界清晰可控。

### 4. 带着项目全貌回答，也能读依赖源码

- **语义索引（纯 Go）**：符号表 + 代码块 + 倒排检索（BM25、符号名加权、CJK 二元组）；打开项目后后台构建，原生文件监听增量更新；
- **Repo Map**：按符号引用度与查询聚焦排序的签名级项目摘要，用很小的 token 成本给出全貌；
- **混合检索**：词法检索 + 向量检索，经 RRF 融合排序；
- **依赖源码可读**：为项目配置依赖库本地路径后，模型可用 `dep:<name>/...` 检索并精读依赖源码；Go 项目还会比对 `go.mod` 与实际 checkout，提示版本漂移；
- **快照落盘**：索引与向量写入 `userData/index/<hash>.json`，重启直接复用；
- **本地向量检索（可选）**：内置 llama.cpp sidecar 运行 `Qwen3-Embedding-0.6B`，也可接 Ollama 或任意 OpenAI 兼容端点，全离线可用。

### 5. 像一个顺手的阅读器，而不只是聊天框

- **大纲与面包屑**：tree-sitter 精确解析类 / 接口 / 结构体 / 枚举 / 函数 / 方法（含嵌套）；路径面包屑可跳转同级目录；
- **Monaco 只读视图**：语法高亮、折叠、minimap，亮色 / 暗色主题一键切换；
- **笔记与标注**：写入 `<项目根>/.guanzhao/notes.json`，可随代码库一起共享；行号槽标记，点击即达；
- **会话**：按项目归档完整转录（文本 / 思考 / 工具调用 / 用量）到 `userData/sessions/<id>.jsonl`，可回放、可继续、可删除；
- **阅读状态**：按项目记住打开的标签、当前文件与各标签滚动位置，下次启动直接回到上次的位置；
- **多项目**：标题栏项目标签条同时挂多个项目，一键切换，各自的阅读状态与对话上下文相互独立；
- **集成终端**：每个项目一个独立 Shell，停靠在代码区底部，支持 256 色 / 真彩色、鼠标上报、超链接、回滚缓冲、输入法与宽字符；
- **语言服务**：悬停提示、定义跳转、转到实现、查找引用、诊断信息；沿用 `PATH` 检测，设置页可一键安装，未安装时静默降级、不影响阅读；
  - 已支持 TypeScript / JavaScript、Python、Rust、Go、Java、C / C++、Kotlin、Protobuf、PHP、Swift、Shell；Python 优先 `ty`（回退 `pyright`），C / C++ 优先 `clice`（回退 `clangd`），Protobuf 使用 `buf lsp serve`；
- **可定制**：侧栏 / 编辑器 / 提问与笔记三列可分别设置字体与字号；标签栏布局、快捷键、终端外观都可调；
- **通知中心**：错误、警告与提示统一收进标题栏铃铛，toast 即时反馈。

### 6. 轻、干净、属于你自己

- 基于 [mygo](https://github.com/egoist/mygo)（Go + 系统 WebView），纯 Go、无 cgo；不内嵌 Chromium / Node；
- macOS `.app` 约 **59MB**；
- 自带 Go LLM 客户端，直连 Anthropic Messages API 与任意 OpenAI 兼容服务（Claude、GPT、Ollama、LM Studio…）；
- 没有账号体系，没有遥测。只有在你触发提问时，选中的代码与上下文才会发送给你自己配置的模型服务；
- API Key 存系统钥匙串；
- 应用二进制本身还是一个 stdio **MCP server**（`观照 mcp`），可把只读代码工具复用到其它 MCP 客户端。

## 快速开始

### 安装

从 [Releases](https://github.com/kitelife/guanzhao/releases/latest) 下载对应架构的 `.dmg`（Apple Silicon / Intel），拖入「应用程序」即可。

> 当前构建使用 ad-hoc 签名，尚未做 Apple 公证。若首次打开被 Gatekeeper 拦截，请右键点击应用选择「打开」。

### 三步上手

1. **打开一个项目**：选择本地目录，左侧出现文件树（自动过滤 `.gitignore` 与内置忽略规则）。
2. **配置模型**：进入 **设置 → 模型与对话**，填入 Provider、Endpoint、模型与 API Key，点「测试连接」确认可用。
3. **对准一段代码提问**：把光标放进函数里，或划选一段代码，在右侧输入问题；点击回答里的引用即可跳回源码。

### 配置模型

| 字段 | 说明 |
| --- | --- |
| **接口类型** | `anthropic`（Messages API）或 `openai`（Chat Completions 兼容） |
| **Endpoint** | 留空使用官方地址；Ollama 填 `http://localhost:11434/v1`，LM Studio 等同理 |
| **模型** | 例如 `claude-sonnet-4-5` / `gpt-4.1-mini` / `qwen2.5-coder` |
| **上下文窗口** | tokens；用于提问上下文的预算计算（默认 128k） |
| **API Key** | 存系统钥匙串；纯本地 Ollama 可留空 |

- 「测试连接」会发送一个最小流式请求，确认端点、模型与凭证可用；
- 设置页「对话行为」可调整工具调用轮次上限（默认 16，范围 1–50）与最大输出 Token；
- 偏好保存在 `~/Library/Application Support/观照/preferences.json`；密钥优先写入系统钥匙串，不可用时回退为 0600 权限的文件字段；
- 纯 UI 偏好（快捷键绑定、标签栏布局、项目标签列表）存 WebView `localStorage`，不进 `preferences.json`。

## 本地开发

要求：**Go ≥ 1.27.3**、**Bun ≥ 1.4**（前端工具链与 workspace 脚本）。

```bash
bun install           # 首次安装（mygo-cli / mygo-runtime / Vite / Monaco / tree-sitter）
bun run dev           # mygo dev：启动 Vite + 构建并运行开发版应用（Go 改动自动重启）
bun run typecheck     # 渲染端 tsc + go vet
bun run test          # Go 单元/集成测试（索引、符号、忽略规则、LLM 流式、工具循环、回放）
bun run build         # mygo build：前端嵌入二进制 → build/darwin-arm64/观照.app
```

- `public/wasm/` 由 `scripts/sync-wasm.mjs` 在 dev / build 前生成，不入库；
- 受限环境（无 `hdiutil` 权限）可加 `-skip-dmg` 只出 `.app`；
- 也可直接运行 `bun node_modules/mygo-cli/bin/mygo.js dev` 调试。

### 项目结构

```text
main.go                  mygo 入口（绑定服务；可选 `mcp` 子命令）
internal/
  model/                 跨层 DTO（JSON 契约，对应 packages/protocol）
  workspace/             项目生命周期、文件树、忽略规则、敏感路径守卫
  symbols/               语言注册表 + 启发式符号提取
  index/                 符号/分块倒排索引、Repo Map、混合检索与快照
  embedding/             OpenAI 兼容 Embedding 客户端
  embedlocal/            本地 embedding 运行时下载/启动/健康检查
  llm/                   Anthropic / OpenAI 兼容流式客户端
  lsp/                   手写 JSON-RPC LSP 客户端与会话管理
  deps/                  依赖源码配置、信任与依赖索引管理
  notes/                 阅读笔记/标注存储
  prefs/                 preferences.json + 系统钥匙串
  codetool/              只读代码工具（search_code / get_symbols / read_scope / project_info / list_deps）
  mcpserver/             stdio MCP server
  reading/               阅读状态持久化（打开标签 / 当前文件 / 滚动位置，按项目）
  fonts/                 系统字体枚举（设置页字体选择器）
  ids/                   UUIDv4 生成（笔记 / 会话共用）
  app/                   应用装配、绑定门面、对话编排、上下文构建、设置服务
ui/                      React UI（Monaco、对话、大纲、笔记、设置、终端）
  src/api/bridge.ts      window.guanzhao ← mygo 生成的类型化客户端
  src/lib/               theme / fonts / system-fonts / tree-sitter 大纲 / ask-scope / shortcuts / projects / tab-layout / errors
  src/markdown/          react-markdown 渲染、KaTeX、SVG、embed 插件
  src/stores/app.ts      Zustand 应用状态
  src/components/        chat / code / files / notes / layout / settings
  src/mygo.ts            `mygo generate` 产物（勿手改）
public/wasm/             tree-sitter 运行时与语法（构建前生成，不入库）
resources/               应用图标
packages/protocol/       共享领域类型（zod）
packages/lang-registry/  语言注册表（新增语言 = 加一条数据）
packages/shared/         工具函数（token 估算 / 截断 / id）
docs/                    设计文档与 ADR
```

分层约定：`internal/model` 只放 DTO，不依赖任何内部包；`workspace / symbols / index / …` 是独立领域包；`app` 负责装配与绑定，其 `aliases.go` 保留绑定层类型词汇，因此 `mygo generate` 生成的 TypeScript 名称保持稳定。

## 架构

```text
┌──────────────────────┐    类型化绑定 / 事件    ┌───────────────────────────┐
│ React UI (ui/)       │ ◄────────────────────► │ internal/app (Go)         │
│ Monaco · 大纲 · 对话  │                        │ 装配 · 对话编排 · 上下文    │
└──────────┬───────────┘                        └─────────────┬─────────────┘
           │                                                  │
           │           mygo（系统 WebView + 原生窗口）          │
           └──────────────────────┬───────────────────────────┘
                                  │
        ┌─────────────┬───────────┼────────────┬──────────────┐
        ▼             ▼           ▼            ▼              ▼
   tree-sitter    LSP 子进程   语义索引      LLM API     embedding
   （渲染进程）  gopls / ...   Repo Map   Anthropic /    sidecar
                                           OpenAI 兼容
```

- 前端由 `mygo build` 编译并嵌入单个 Go 可执行文件，最终打成 `.app` 与 `.dmg`；
- Go 侧不依赖 cgo，因此可在任意一台机器上交叉编译 arm64 / amd64 / universal；签名与 DMG 制作需要 macOS 工具链；
- UI 层使用 React 19、Vite 8、TypeScript 与 Zustand；对话渲染基于 react-markdown + KaTeX。

## 打包与分发

```bash
bun run build                                          # → build/darwin-arm64/观照.app（≈59MB）
bun node_modules/mygo-cli/bin/mygo.js build -skip-dmg  # 受限环境只出 .app
bun node_modules/mygo-cli/bin/mygo.js build -platform darwin/universal
```

- 产物架构默认本机架构；`-platform linux/amd64`、`-platform windows/amd64` 也可交叉编译（纯 Go，无 cgo）；
- CI 由 [`.github/workflows/build-macos.yml`](.github/workflows/build-macos.yml) 负责：推送 `main` 或版本标签（`v1.0.0` / `1.0.0`）时，在 `macos-15` 上构建双架构 dmg；标签构建会自动创建 GitHub Release；
- 当前构建使用 ad-hoc 签名，尚未做 Apple 公证。正式分发需在 `mygo.config.ts` 配置 `macos.signingIdentity` 与 `macos.notarize`，详见 mygo 文档 `docs/distribution.md`。

## 向量检索（可选）

设置页「向量检索（Embedding）」默认关闭。启用后，后台把代码块发送到 OpenAI 兼容的 `POST <endpoint>/embeddings`，并把向量与索引一起写入快照；检索时词法与向量结果经 RRF 融合，端点不可用时静默降级为词法检索。

三种 Provider：

- **managed-local（推荐）**：按需下载 llama.cpp `llama-server` 运行时到 `userData/components/embedding/`，仅监听 `127.0.0.1`，懒启动、健康检查、崩溃退避、空闲退出；默认模型 `Qwen3-Embedding-0.6B`（Q8_0，MRL 截断 512 维），可全离线；
- **ollama**：检测到本机 Ollama 即用，例如 `nomic-embed-text`，不代为安装；
- **remote**：任意 OpenAI 兼容的 Embedding 网关或云端 API。

首次启用 managed-local 需要确认下载体积；也支持手动放置运行时与模型文件进行离线导入。完整选型与取舍见 [ADR-7](docs/adr/ADR-7-embedding-runtime-and-model.md)。

## 工程备忘

<details>
<summary>与 Electron 版的关键差异</summary>

- **对话底座从 pi 换成 Go 客户端**：不再需要安装 pi / Node；多轮上下文、工具循环、转录与回放均由应用自身实现；
- **索引不依赖 SQLite**：原 `node:sqlite` + FTS5 换成 Go 内存倒排索引 + JSON 快照（原子 rename，写入按 3s 防抖）。索引整体常驻内存，超大项目（数万文件）的快照体积与重建时间会明显高于 SQLite 版；后续可下沉到纯 Go 的嵌入式存储，接口不变；
- **符号提取有两套**：渲染端 tree-sitter 负责 UI 精确大纲；Go 侧用「声明正则 + 括号/缩进扫描」生成索引用符号（纯 Go 无 cgo）；
- **API Key 迁移**：Electron 的 `safeStorage` 密文无法解密，升级后需在设置页重新填写一次；
- **旧 pi 会话**：此前 pi 写的 JSONL 不再解析；历史面板对旧会话退回索引快照（仅问题/回答，无工具调用与用量回放）；
- **tree-sitter 在浏览器**：`web-tree-sitter` 的 wasm 与语法从 `public/wasm` 加载；生产 CSP 需允许 `'wasm-unsafe-eval'`。

</details>

<details>
<summary>版本约束与实现约定</summary>

- `web-tree-sitter` 锁定 **0.25.10**：`tree-sitter-wasms` 0.1.13 的 grammar ABI 与 0.26+ 的 dylink 格式不兼容；升级 grammar 来源前不要动这个版本；
- `tree-sitter-wasms` 0.1.13 缺少 `markdown` 语法：该语言降级为整块文本索引（`scripts/sync-wasm.mjs` 会跳过缺失语法）；
- OpenAI 兼容端点按 `<base>/v1/chat/completions` 拼接（base 已含 `/v1` 或 `/chat/completions` 时不会重复）；Anthropic 按 `<base>/v1/messages`；
- LSP 沿用 PATH 检测（`typescript-language-server` / Python 优先 `ty`，回退 `pyright` 等），未安装时静默降级；
- 单文件超过 2MB 不进索引；全项目索引安全上限 5 万文件；
- 新增语言 = 在 `packages/lang-registry` 加一条数据，核心代码零改动。

</details>

## 更多文档

- [代码辅助阅读工具 · 技术设计文档](docs/代码辅助阅读工具-设计文档.md) — 目标、选型、模块设计与里程碑
- [依赖源码阅读支持 · 方案设计](docs/依赖源码阅读支持-方案设计.md) — 依赖源配置、信任模型、索引与版本漂移
- [ADR-7：语义检索的本地 Embedding 运行时与模型选型](docs/adr/ADR-7-embedding-runtime-and-model.md) — 为什么用 llama.cpp sidecar 与 Qwen3-Embedding

## 致谢

站在这些项目之上：[mygo](https://github.com/egoist/mygo)、[React](https://react.dev/)、[Vite](https://vite.dev/)、[Monaco Editor](https://github.com/microsoft/monaco-editor)、[tree-sitter](https://github.com/tree-sitter/tree-sitter)、[KaTeX](https://katex.org/)、[react-markdown](https://github.com/remarkjs/react-markdown)、[Zustand](https://zustand.docs.pmnd.rs/)、[Radix UI](https://www.radix-ui.com/)、[xterm.js](https://xtermjs.org/)。

如果它让你少花一点时间读懂一个陌生项目，欢迎点个 Star ⭐。
