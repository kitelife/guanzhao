<div align="center">
  <img src="resources/icon.png" width="120" alt="观照" />

  <h1>观照 · Guanzhao</h1>

  <p><strong>把陌生的代码库，读成一本看得懂的书。</strong></p>

  <p>一款把「读代码」当作正事的桌面阅读器：左侧读代码，右侧问 AI。<br>
  项目、文件、类、函数、代码块，都可以成为提问的起点；回答里的每个引用，都能跳回源码。</p>

  <p>
    <img src="https://img.shields.io/badge/macOS-Desktop-1F2933?logo=apple&logoColor=white" alt="macOS">
    <img src="https://img.shields.io/badge/Go-1.27-00ADD8?logo=go&logoColor=white" alt="Go 1.27">
    <img src="https://img.shields.io/badge/mygo-0.10-2F6F73" alt="mygo 0.10">
    <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white" alt="React 19">
    <img src="https://img.shields.io/badge/Monaco-0.58-4B6A88" alt="Monaco 0.58">
    <img src="https://img.shields.io/badge/tree--sitter-0.25-3E7C59" alt="tree-sitter 0.25">
    <br>
    <a href="https://github.com/kitelife/guanzhao/actions/workflows/build-macos.yml"><img src="https://github.com/kitelife/guanzhao/actions/workflows/build-macos.yml/badge.svg" alt="Build macOS"></a>
  </p>

  <p>
    <a href="docs/代码辅助阅读工具-设计文档.md"><strong>设计文档</strong></a>
    ·
    <a href="#本地开发">本地开发</a>
    ·
    <a href="#打包与分发">打包与分发</a>
  </p>
</div>

---

## 为什么是观照

IDE 擅长编辑、运行与调试，但面对一个陌生仓库，「看懂」仍然是最贵的一步。

通用对话工具擅长回答问题，但离开代码结构、符号关系与项目全貌，回答往往只能泛泛而谈。

观照只做一件事：把**你正在看的这段代码**，连同它所在的文件、类、函数与项目结构一起交给模型；再把模型的回答，精确地指回源码。

> 名字取自「观照」——先观其形，再照其意。阅读不是替换，而是理解。

## 核心特性

### 以作用域为提问单位

| 作用域 | 触发方式 | 模型看到的上下文 |
| --- | --- | --- |
| **自动** | 有选区问选区；光标在函数内问该函数；否则问当前文件 | 目标代码 + 精确符号结构 |
| **当前文件** | 在作用域下拉框中选择 | 整文件 + 文件大纲 |
| **整个项目** | 在作用域下拉框中选择 | Repo Map + 混合检索命中的代码片段 |

- `ContextBuilder` 按优先级组装上下文：目标代码 → 符号结构 → Repo Map → 混合检索 → 笔记，并按当前模型的上下文窗口动态裁剪；超出预算的部分会**显式标注省略**，而不是悄悄截断
- 选区提问时，渲染进程会把 tree-sitter 解析出的精确 `range / signature / name` 一并交给 Go 侧，避免只靠正则猜结构
- 没有账号体系，没有遥测。只有在你触发提问时，选中的代码与上下文才会发送给你自己配置的模型服务

### 回答，可以走回代码

- 流式输出：文本、思考内容、工具调用与 token 用量都实时呈现
- 回答中的 `[path:start-end]` 引用可点击，直接定位并高亮源码位置
- 每轮回答都可以中止；生成过程中还可以补充指令（steer），不必重新提问
- Markdown + GFM + KaTeX 渲染，代码块自带高亮

### 模型会自己去找代码

- 内置四个**只读**代码工具：`search_code`、`get_symbols`、`read_scope`、`project_info`
- 默认最多 16 轮工具调用（设置页可调 1–50），工具结果回填后继续生成
- 工具面保持只读：不能写文件、不能执行命令，阅读工具的边界清晰可控

### 项目级理解，不靠猜

- **语义索引（纯 Go）**：符号表 + 代码块 + 倒排检索（BM25、符号名加权、CJK 二元组）；打开项目后后台构建，原生文件监听增量更新
- **Repo Map**：按符号引用度与查询聚焦排序的签名级项目摘要，用很小的 token 成本给出项目全貌
- **混合检索**：词法检索 + 向量检索，经 RRF 融合排序
- **快照落盘**：索引与向量写入 `userData/index/<hash>.json`，重启后直接复用

### 语言服务，可选但顺手

- 悬停提示、定义跳转（`Cmd/Ctrl+Click`）、转到实现、查找引用、诊断信息（编辑器 markers + 问题面板）
- 惰性启动、崩溃指数退避、空闲回收；切换项目时自动重建
- 不捆绑 language server 二进制：沿用 `PATH` 检测，设置页提供一键安装；未安装时静默降级，阅读不受影响
- 已接入 TypeScript / JavaScript、Python、Rust、Go、Java、C / C++、Kotlin、Protobuf、PHP、Swift；C / C++ 优先使用 clice（未安装时自动回退 clangd）；Protobuf 使用 `buf lsp serve`；Markdown 与 JSON 作为普通文本 / 结构化文件浏览

### 笔记、会话与阅读体验

- **大纲与面包屑**：渲染进程用 tree-sitter 精确解析类 / 接口 / 结构体 / 枚举 / 函数 / 方法（含嵌套）；编辑器上方显示当前文件路径面包屑，点击任一目录段可下拉浏览同级目录并跳转
- **笔记与标注**：写入 `<项目根>/.guanzhao/notes.json`，随代码库一起共享；行号槽标记，点击即达
- **会话**：按项目归档，完整转录（文本 / 思考 / 工具调用 / 用量）落 `userData/sessions/<id>.jsonl`；历史会话可回放、可「继续此会话」，不再需要的会话可删除
- **阅读状态**：按项目记住打开过的标签、当前文件与各标签滚动位置，写入 `userData/reading-state.json`；下次启动自动回到上次阅读的位置
- **多项目**：标题栏中间是项目标签条，可同时挂多个项目一键切换；每个项目的阅读状态独立保存，切换即恢复各自的标签与滚动位置
- **外观与标签页**：亮色 / 暗色主题一键切换；编辑器按打开顺序排列文件标签，标签栏布局可选「单行滚动 / 多行换行」；Monaco 只读视图支持高亮、折叠与 minimap；侧栏、编辑器、提问与笔记三列可分别设置字体与字号，中英文回退字体独立选择
- **快捷键**：关闭标签 / 关闭全部标签 / 打开设置可在设置 → 快捷键中自定义绑定
- **通知中心**：错误、警告与提示统一进标题栏铃铛，toast 即时反馈；取消类请求（切换文档、请求过期）不计为故障
- **托盘与窗口**：菜单栏托盘常驻，关闭窗口隐藏到托盘、点击唤回、右键退出；自绘标题栏（hiddenInset）整合项目标签与通知入口

### 集成终端

- **跟着项目走**：每个项目一个独立 Shell，打开时从项目根目录启动；切换项目即切换到该项目的终端，关闭项目标签时一并结束其 Shell
- **默认收起**：标题栏的终端按钮与「视图 → 终端」（``Cmd/Ctrl + ` ``）随时开关；面板停靠在代码区底部，不占用右侧「提问 / 笔记」列，高度可拖动并记住
- **页面内渲染**：Shell、PTY 与终端状态由 mygo 官方终端插件负责（Ghostty 的 `libghostty-vt`），通过 `Mirror` 把 VT 帧交给页面内的 xterm.js 渲染；终端就是 WebView 布局的一部分，不再依赖第二个原生窗口
- **完整终端能力**：256 色 / 真彩色、鼠标上报、超链接、回滚缓冲、输入法与宽字符；每个项目保留独立的 xterm 实例，切回项目时历史仍在
- **可配置**：设置 → 终端可调整 Shell、字体与字号、光标形状、回滚缓冲、选中即复制与 zsh 提示符集成；显示相关设置对运行中的终端即时生效

### 单二进制，无外部运行时

- 基于 [mygo](https://github.com/egoist/mygo)（Go + 系统 WebView），纯 Go、无 cgo；不内嵌 Chromium / Node，也不依赖 pi CLI
- macOS `.app` 约 **59MB**（含 tree-sitter 语法、Monaco 前端与终端插件的 libghostty-vt）
- 模型接入由应用自带的 Go 客户端完成：Anthropic Messages API 与 OpenAI 兼容 Chat Completions
- 应用二进制同时是一个 stdio **MCP server**（`观照 mcp`），可把只读代码工具复用到其它 MCP 客户端

## 快速上手

1. **打开一个项目**：选择本地目录，左侧出现文件树（自动过滤 `.gitignore` 与内置忽略规则）；标题栏的项目标签条可以同时挂多个项目，点标签即切换。
2. **开始阅读**：点击文件，在 Monaco 只读视图中查看代码；顶部标签按打开顺序保留多个文件，切换时回到上次的滚动位置；路径面包屑可快速跳到同级目录。
3. **对准一段代码提问**：把光标放进函数里，或直接划选一段代码，在右侧输入问题；作用域选「自动」时，输入框上方会预览将要提问的选区 / 函数。
4. **顺着回答往下读**：点击回答中的引用跳到源码；在同一张卡片里继续追问，或中止当前回答。
5. **留下自己的想法**：在笔记面板为代码段添加标注，笔记会写进项目里的 `.guanzhao/notes.json`。
6. **回头再看**：打开历史会话，回放完整过程，或从上次的上下文继续。

首次使用前，请先到 **设置 → 模型与对话** 配置一个 Provider。

## 配置模型

| 字段 | 说明 |
| --- | --- |
| **接口类型** | `anthropic`（Messages API）或 `openai`（Chat Completions 兼容） |
| **Endpoint** | 留空使用官方地址；Ollama 填 `http://localhost:11434/v1`，LM Studio 等同理 |
| **模型** | 例如 `claude-sonnet-4-5` / `gpt-4.1-mini` / `qwen2.5-coder` |
| **上下文窗口** | tokens；用于提问上下文的预算计算（默认 128k） |
| **API Key** | 存系统钥匙串；纯本地 Ollama 可留空 |

- 「测试连接」会发送一个最小流式请求，确认端点、模型与凭证可用
- 设置页「对话行为」可调整工具调用轮次上限（默认 16，范围 1–50）
- 偏好保存在 `~/Library/Application Support/观照/preferences.json`；密钥优先写入系统钥匙串，不可用时回退为 0600 权限的文件字段
- 纯 UI 偏好（快捷键绑定、标签栏布局、标题栏项目标签列表）存 WebView `localStorage`，不进 preferences.json

## 向量检索（可选）

设置页「向量检索（Embedding）」默认关闭。启用后，后台把代码块发送到 OpenAI 兼容的 `POST <endpoint>/embeddings`，并把向量与索引一起写入快照；检索时词法与向量结果经 RRF 融合，端点不可用时静默降级为词法检索。

三种 Provider：

- **managed-local（推荐）**：按需下载 llama.cpp `llama-server` 运行时到 `userData/components/embedding/`，仅监听 `127.0.0.1`，懒启动、健康检查、崩溃退避、空闲退出；默认模型 `Qwen3-Embedding-0.6B`（Q8_0，MRL 截断 512 维），可全离线
- **ollama**：检测到本机 Ollama 即用，例如 `nomic-embed-text`，不代为安装
- **remote**：任意 OpenAI 兼容的 Embedding 网关或云端 API

首次启用 managed-local 需要确认下载体积；也支持手动放置运行时与模型文件进行离线导入。完整选型与取舍见 [ADR-7](docs/adr/ADR-7-embedding-runtime-and-model.md)。

## 本地开发

要求：**Go ≥ 1.27.3**、**Bun ≥ 1.4**（前端工具链与 workspace 脚本）。

```bash
bun install           # 首次安装（mygo-cli / mygo-runtime / Vite / Monaco / tree-sitter）
bun run dev           # mygo dev：启动 Vite + 构建并运行开发版应用（Go 改动自动重启）
bun run typecheck     # 渲染端 tsc + go vet
bun run test          # Go 单元/集成测试（索引、符号、忽略规则、LLM 流式、工具循环、回放）
bun run build         # mygo build：前端嵌入二进制 → build/darwin-arm64/观照.app
```

- `public/wasm/` 由 `scripts/sync-wasm.mjs` 在 dev / build 前生成，不入库
- 受限环境（无 `hdiutil` 权限）可加 `-skip-dmg` 只出 `.app`
- 也可直接运行 `bun node_modules/mygo-cli/bin/mygo.js dev` 调试

## 项目结构

根目录即应用目录（单应用，mygo 官方模板布局）：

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
  notes/                 阅读笔记/标注存储
  prefs/                 preferences.json + 系统钥匙串
  codetool/              只读代码工具（search_code / get_symbols / read_scope / project_info）
  mcpserver/             stdio MCP server
  reading/               阅读状态持久化（打开标签 / 当前文件 / 滚动位置，按项目）
  fonts/                 系统字体枚举（设置页字体选择器）
  ids/                   UUIDv4 生成（笔记 / 会话共用）
  app/                   应用装配、绑定门面、对话编排、上下文构建、设置服务
ui/                      React UI（Monaco、对话、大纲、笔记、设置）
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

- 前端由 `mygo build` 编译并嵌入单个 Go 可执行文件，最终打成 `.app` 与 `.dmg`
- Go 侧不依赖 cgo，因此可在任意一台机器上交叉编译 arm64 / amd64 / universal；签名与 DMG 制作需要 macOS 工具链
- UI 层使用 React 19、Vite 8、TypeScript 与 Zustand；对话渲染基于 react-markdown + KaTeX

## 打包与分发

```bash
bun run build                                          # → build/darwin-arm64/观照.app（≈59MB）
bun node_modules/mygo-cli/bin/mygo.js build -skip-dmg  # 受限环境只出 .app
bun node_modules/mygo-cli/bin/mygo.js build -platform darwin/universal
```

- 产物架构默认本机架构；`-platform linux/amd64`、`-platform windows/amd64` 也可交叉编译（纯 Go，无 cgo）
- CI 由 [`.github/workflows/build-macos.yml`](.github/workflows/build-macos.yml) 负责：推送 `main` 或版本标签（`v1.0.0` / `1.0.0`）时，在 `macos-15` 上构建双架构 dmg；标签构建会自动创建 GitHub Release
- 当前构建使用 ad-hoc 签名，尚未做 Apple 公证。正式分发需在 `mygo.config.ts` 配置 `macos.signingIdentity` 与 `macos.notarize`，详见 mygo 文档 `docs/distribution.md`

## 工程备忘

<details>
<summary>与 Electron 版的关键差异</summary>

- **对话底座从 pi 换成 Go 客户端**：不再需要安装 pi / Node；多轮上下文、工具循环、转录与回放均由应用自身实现
- **索引不依赖 SQLite**：原 `node:sqlite` + FTS5 换成 Go 内存倒排索引 + JSON 快照（原子 rename，写入按 3s 防抖）。索引整体常驻内存，超大项目（数万文件）的快照体积与重建时间会明显高于 SQLite 版；后续可下沉到纯 Go 的嵌入式存储，接口不变
- **符号提取有两套**：渲染端 tree-sitter 负责 UI 精确大纲；Go 侧用「声明正则 + 括号/缩进扫描」生成索引用符号（纯 Go 无 cgo）
- **API Key 迁移**：Electron 的 `safeStorage` 密文无法解密，升级后需在设置页重新填写一次
- **旧 pi 会话**：此前 pi 写的 JSONL 不再解析；历史面板对旧会话退回索引快照（仅问题/回答，无工具调用与用量回放）
- **tree-sitter 在浏览器**：`web-tree-sitter` 的 wasm 与语法从 `public/wasm` 加载；生产 CSP 需允许 `'wasm-unsafe-eval'`

</details>

<details>
<summary>版本约束与实现约定</summary>

- `web-tree-sitter` 锁定 **0.25.10**：`tree-sitter-wasms` 0.1.13 的 grammar ABI 与 0.26+ 的 dylink 格式不兼容；升级 grammar 来源前不要动这个版本
- `tree-sitter-wasms` 0.1.13 缺少 `markdown` 语法：该语言降级为整块文本索引（`scripts/sync-wasm.mjs` 会跳过缺失语法）
- OpenAI 兼容端点按 `<base>/v1/chat/completions` 拼接（base 已含 `/v1` 或 `/chat/completions` 时不会重复）；Anthropic 按 `<base>/v1/messages`
- LSP 沿用 PATH 检测（`typescript-language-server` / Python 优先 `ty`，回退 `pyright` 等），未安装时静默降级
- 单文件超过 2MB 不进索引；全项目索引安全上限 5 万文件
- 新增语言 = 在 `packages/lang-registry` 加一条数据，核心代码零改动

</details>

## 更多文档

- [代码辅助阅读工具 · 技术设计文档](docs/代码辅助阅读工具-设计文档.md) — 目标、选型、模块设计与里程碑
- [ADR-7：语义检索的本地 Embedding 运行时与模型选型](docs/adr/ADR-7-embedding-runtime-and-model.md) — 为什么用 llama.cpp sidecar 与 Qwen3-Embedding

## 致谢

站在这些项目之上：[mygo](https://github.com/egoist/mygo)、[React](https://react.dev/)、[Vite](https://vite.dev/)、[Monaco Editor](https://github.com/microsoft/monaco-editor)、[tree-sitter](https://github.com/tree-sitter/tree-sitter)、[KaTeX](https://katex.org/)、[react-markdown](https://github.com/remarkjs/react-markdown)、[Zustand](https://zustand.docs.pmnd.rs/)、[Radix UI](https://www.radix-ui.com/)。

如果它让你少花一点时间读懂一个陌生项目，欢迎点个 Star ⭐。
