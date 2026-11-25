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

要求 Node ≥ 22.19（推荐 22 LTS）。

```bash
pnpm install          # 首次安装（Electron 二进制在首次 dev 时自动下载）
pnpm dev              # 启动开发模式
pnpm typecheck        # 全仓类型检查
pnpm test             # 测试
pnpm build            # 构建（末尾校验 preload 契约）
```

> **换机器 / 换 CPU 架构（含在容器或虚拟机里装过的 node_modules）必须重装依赖**：
> `rollup` / `rolldown` / `esbuild` 都是平台相关的原生包，直接复用会报
> "Cannot find module @rollup/rollup-darwin-arm64" 或 "installed esbuild for another platform"。
>
> ```bash
> rm -rf node_modules apps/*/node_modules packages/*/node_modules
> pnpm install
> ```
>
> Electron 45 起没有 postinstall，二进制由 `pnpm dev` 前置脚本
> `apps/desktop/scripts/ensure-electron.mjs` 检查并自动下载；也可手动执行
> `node apps/desktop/node_modules/electron/install.js`。国内网络可设
> `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 后重试。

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
内存索引受 chunk 数（5 万）与元素总量（约 1600 万 float，≈64MB）双重上限约束，超出只覆盖最近的 chunk。
也可用设置页「测试连接」验证端点后手动「重建向量索引」。

## 已实现（M1–M4）

- 打开项目目录、文件树（.gitignore / 内置忽略规则过滤）
- Monaco 只读代码视图（多语言高亮）
- tree-sitter 结构大纲（类/接口/结构体/枚举/函数/方法，含嵌套）
- 作用域提问：自动（选区 → 代码块 / 光标 → 函数 / 否则 → 文件）/ 当前文件 / 整个项目
- Pi 集成：RPC 子进程（`RpcClient`）、流式回答、工具执行展示、`[path:start-end]` 引用**跳转到行并高亮**
- ContextBuilder：作用域上下文组装 + token 预算截断（显式标注省略）；回答规范经 pi
  `--append-system-prompt` 注入（prompt-spec.ts 随应用分发）
- **LSP 管理器**（vscode-jsonrpc）：悬停、定义跳转（Ctrl+Click，走应用自己的打开流程，
  支持跨文件）、查找引用（右键菜单 → 右侧「引用」面板）、**诊断**（编辑器 markers + 问题面板）；
  惰性启动 + 空闲 10 分钟回收 + 崩溃指数退避重启；文件内容变化时发送 didChange；
  注册语言自动对接对应 language server（PATH 检测，缺失静默降级）
- **语义索引**（`node:sqlite` + FTS5）：符号表 + 代码块 + BM25/符号名混合检索，打开项目后台构建、
  **`fs.watch` 增量更新（新增/修改重建、删除清理，mtime 未变跳过）**
- **中文检索**：FTS 写入时追加 CJK 二元组（bigram），中文提问可命中中文注释/字符串
  （FTS 格式版本变更会自动清空一次索引并重建）
- **Repo Map**：符号引用度（FTS 计数，非全表扫描）+ 查询聚焦排序的项目签名级摘要（含嵌套方法），
  按索引 revision 缓存，支撑项目级提问
- **MCP 只读工具桥**：`search_code` / `get_symbols` / `read_scope` / `project_info`
  以 stdio MCP server 注册进 pi；**pi 工具面收敛为只读**（`--tools read,grep,find,ls`
  + `--exclude-tools bash,powershell,edit,write,codemode`），子进程 cwd 固定为项目根；
  索引库位置经 pi 子进程环境变量下发，避免多项目互相覆盖全局 mcp 配置
- **会话持久化**：会话/问答索引落 SQLite（`guanzhao.db`），历史会话浏览；消息真相源在 pi JSONL
- **设置页**：language server 状态检测 / 一键安装（npm、go、rustup）/ 复制安装命令；pi 配置状态；
  索引重建
- **打包**：electron-builder 配置（macOS dmg / Windows nsis / Linux AppImage），自带图标，
  `pnpm dist` 出未签名 `.app`、`pnpm dist:platform` 出 dmg；末尾自动校验 asar 里的
  preload / MCP server / pi CLI / tree-sitter wasm 是否齐全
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

- `tree-sitter-wasms` 是 `@guanzhao/treesitter` 的依赖、被打进主进程 bundle；bundle 的解析根
  变成 `out/main`（打包后 `app.asar/out/main`），因此 wasm 目录按「require.resolve → 逐级向上
  找 node_modules/.pnpm → app.asar/node_modules」解析；个别语法缺失（如 0.1.13 没有
  `markdown`）只会让该文件降级为无符号索引，不再中断整体索引。
- `web-tree-sitter` 锁定 **0.25.10**：`tree-sitter-wasms` 0.1.13 的 grammar ABI 与 0.26+ 的
  dylink 格式不兼容（`Language.load` 抛空错误）；升级 grammar 来源前不要动这个版本。
- `node:sqlite`（Node ≥ 22.13 内置，含 FTS5）为索引存储；Electron 45 内嵌 Node 满足。
- LSP 集成测试用 npm 安装的 `typescript-language-server` 与 `pyright`（devDependencies），
  真实进程端到端验证 hover/definition/references。
- 索引构建（tree-sitter 解析 + SQLite 写入）仍在主进程执行，源码文件安全上限 5 万；
  Worker 池下沉尚未实现，10 万文件级项目会明显卡顿。
- 向量列 `chunk.embedding` 为 Float32 小端 BLOB；进程内余弦索引为扁平 Float32Array，
  上限 5 万 chunk / 1600 万 float（约 64MB），超出只覆盖最近的 chunk 并标记 truncated。
  未引入 `sqlite-vec`，避免平台二进制分发负担。
- FTS 内容含 CJK 二元组，写入格式版本记录在 `meta.fts_version`；版本变化时自动清空索引重建一次。
- **preload 必须是 CommonJS `out/preload/index.cjs`**：`sandbox: true` 不支持 ESM preload，
  且只能依赖 electron 内置模块（协议常量走 `@guanzhao/protocol/ipc`，不可引入 zod）。
  `pnpm build` 末尾的 `scripts/verify-preload.mjs` 会校验产物名/格式/依赖，不一致即构建失败。
- `@guanzhao/*` 是 TS 源码包，必须列进 `apps/desktop/electron.vite.config.ts` 的
  `bundledWorkspaceDeps` 打进 bundle；被 externalize 后 Electron 会去加载 `.ts` 源码并因
  无扩展名相对导入报 `ERR_MODULE_NOT_FOUND`，`scripts/verify-preload.mjs` 会阻止这类产物。
- 主进程 bundle 内不要声明名为 `require` 的顶层变量（Rolldown 会注入同名 CJS shim，
  导致 `Identifier 'require' has already been declared`），改用 `nodeRequire`。
- pi 子进程：CLI 用绝对路径（`dist/bundle/cli.js`），cwd = 项目根；子进程**始终**用 Electron
  二进制执行（`userData/node-shim/node` + `ELECTRON_RUN_AS_NODE=1`），因为打包后 CLI 位于
  `app.asar` 内，只有 Electron 的 asar 补丁能读，系统 node 读不了；同时也避免用户 Node 版本过旧。

## 打包 macOS 安装包

```bash
cd /Users/xiayf/github/guanzhao
pnpm dist            # 未签名 .app → apps/desktop/release/mac-arm64/观照.app
pnpm dist:platform   # 未签名 dmg → apps/desktop/release/观照-0.1.0-arm64.dmg
```

- 产物架构默认本机架构（Apple Silicon = arm64）。要出 Intel 包：`cd apps/desktop && npx electron-builder --mac --x64`；
  通用包：`--universal`（需要两份 Electron 分发）。
- 包内已排除仅渲染进程使用、且被 Vite 打进 `out/renderer` 的依赖（monaco-editor / react /
  react-dom / react-markdown / zustand），app.asar 约 156MB；剩余大头是 pi 的模型 SDK 与
  tree-sitter 语法 wasm。
- **未签名包**在别人机器上会被 Gatekeeper 拦截：右键 →「打开」，或
  `xattr -dr com.apple.quarantine /Applications/观照.app`。
- 正式分发需要 Apple Developer ID 证书 + 公证：把 `electron-builder.yml` 里的 `mac.identity: null`
  去掉（或填证书名），并配置
  `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID`，同时开启
  `mac.hardenedRuntime: true` 与 `mac.notarize: true`。
- 首次打 dmg 时 electron-builder 需要联网下载 dmg 工具与 Electron 分发；离线/受限网络可加
  `-c.electronDist=node_modules/electron/dist` 复用本地 Electron，并设置
  `ELECTRON_BUILDER_CACHE=/tmp/electron-builder-cache` 避开权限问题。
