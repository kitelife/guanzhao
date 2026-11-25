# ADR-7：语义检索的本地 Embedding 运行时与模型选型

| 项 | 内容 |
|---|---|
| 编号 | ADR-7 |
| 状态 | 已接受（Accepted） |
| 日期 | 2026-11-25 |
| 关联 | 设计文档 §3.6 索引与检索、§5 模块详细设计；代码 `internal/embedding/embedding.go`、`internal/index/vector.go`、`internal/app/settings.go` |
| 决策者 | 架构评审 |

---

## 1. 背景

语义检索当前依赖一个外部 embedding 生成服务：设置页配置 OpenAI 兼容的 `/embeddings` 端点与模型，由 `HTTPEmbedder` 调用（`embedding.go:26`），端点缺失或不可用时索引侧静默降级为词法检索。这带来两个问题：

1. **开箱不可用**：用户需要自行安装 Ollama / LM Studio / 网关并拉取模型，产品默认体验为"语义检索不可用"。
2. **离线性与隐私**：纯本地、断网可用的语义检索是"代码不上传"定位的一部分，目前缺省没有本地实现。

同时要满足本仓既有的硬约束：

- **纯 Go、无 cgo、单二进制**（mygo + 系统 WebView），安装包约 49MB，不内嵌 Chromium/Node，不依赖外部运行时；
- 已有 `exec.Command` 管理 LSP 子进程的先例（`lsp.go:515`），可复用同一套进程管理思路；
- 向量存储为进程内扁平 `float32` 矩阵 + JSON 快照，上限 `maxVectorChunks = 50_000`、`maxVectorFloats = 16_000_000`；
- 嵌入文本在 `vector.go` 中按 `maxEmbedChars = 8000` 字节截断，文本顺序为 `Name + Signature + Content`；
- 向量按 `EmbeddingModel` 字段判定是否需要重算，缺失或不一致时自动回填。

**目标**：提供"按需安装、自动启动、离线可用"的本地 embedding 服务；云端 API 仍作为可选并列项；模型可替换且不膨胀主安装包。

**非目标**：不做进程内推理引擎自研；不静默下载并执行二进制；不把 embedding 服务常驻内存作为默认状态。

---

## 2. 决策

### 2.1 运行时：受管的 llama.cpp sidecar

- 采用 llama.cpp 的 `llama-server --embeddings` 作为**本地推理 sidecar**，按需下载到 `userData/components/embedding/<version>/`，由 Go 端新增的 `embedlocal` 包管理生命周期。
- 对外只暴露 **OpenAI 兼容** `POST /v1/embeddings`（`{model, input}` → `data[].embedding`），复用现有 `EmbeddingProvider` 接口与 `HTTPEmbedder` 客户端；检索、重算、降级路径不变。
- 拓扑：仅监听 `127.0.0.1` + 应用分配端口；**懒启动**（首次启用或首次回填/查询时启动）；带健康检查、崩溃退避重启、空闲退出、退出清理。
- 安装：HTTPS 下载 + 固定版本 sha256 校验 + 原子解压（`.tmp` → `rename`）+ 用户可见进度；提供离线导入路径（手动放置运行时与模型文件）。
- 默认**关闭**，首次启用需显式确认下载体积。

### 2.2 模型：默认 Qwen3-Embedding-0.6B

- 默认模型：**`Qwen/Qwen3-Embedding-0.6B`**（Apache-2.0），GGUF 量化取 `Q8_0`（约 640MB）。
- **Matryoshka 截断到 512 维**后入库并重新 L2 归一化，以适配 `maxVectorFloats` 内存上限；模型身份键记为 `qwen3-embedding-0.6b@512`，维度变化也必须触发全量重算。
- 非对称编码：查询侧使用指令前缀 `Instruct: {task}\nQuery: {query}`，文档侧不加前缀；`EmbeddingProvider` 需拆分为 `EmbedQuery` / `EmbedDocuments`（或等价的 kind 参数），索引回填与查询向量分别处理。
- 提供并列 provider：`managed-local`（本方案）、`ollama`（检测到即用，不代为安装）、`remote`（OpenAI 兼容网关 / 云端 API）。
- 轻量档：`bge-small-zh-v1.5` 作为低配机 / 小体积可选预设，不作为默认。

---

## 3. 选型对比

### 3.1 运行时

| 方案 | 评价 | 结论 |
|---|---|---|
| 进程内 ONNX Runtime（`yalue/onnxruntime_go`） | 性能最好、无子进程，但**必须 cgo**，破坏"纯 Go 无 cgo / 单二进制"约束；各平台 dylib 与 macOS 公证成本高 | 否决 |
| 纯 Go 推理（GoMLX simplego / 手写 BERT 前向） | 零外部进程，但 CPU 上比原生慢一个数量级以上，万级 chunk 回填到小时级 | 否决（仅适合玩具模型） |
| 托管 Ollama | GPU 生态成熟、免自己发版，但依赖用户安装数百 MB、端口与生命周期不受控、`ollama pull` 静默下载体验差 | 降级为"检测到即用"的并列 provider |
| **llama.cpp `llama-server` sidecar** | 与 `no-cgo` 一致；与现有 LSP 子进程管理模式一致；Metal/CUDA/CPU 后端齐全；GGUF 模型生态完整；需自维护三平台二进制与签名 | **采纳** |
| 纯远端 API | 零安装，但隐私、网络与时延不可控 | 保留为 `remote` 回退 |

### 3.2 模型

| 模型 | 参数 / 维度 / 上下文 | 语言与代码 | 体积（GGUF） | 结论 |
|---|---|---|---|---|
| **Qwen3-Embedding-0.6B** | 0.6B / 1024（MRL 32–1024）/ 32k | 100+ 语言，含代码；指令感知查询编码 | Q8_0 ~640MB；Q4_K_M ~400MB | **默认** |
| bge-small-zh-v1.5 | ~24M / 512 / 512 | 中文强，英文与代码弱；中文词表切分代码碎 | Q8 ~25MB | 轻量档 |
| nomic-embed-text-v1.5 | 137M / 768（MRL）/ 8192 | 英文专用（v1.5 非多语言），BPE 对代码友好 | Q8 ~150MB | 英文代码库可选 |
| bge-m3 | 567M / 1024 / 8192 | 多语言，长上下文 | ~1.2GB+ | 与 Qwen3 重叠且更重，不选 |

选择 Qwen3-Embedding-0.6B 的核心理由：

1. **跨语言桥接**：本产品以中文提问为主，代码标识符与注释多为英文/中英混排，多语言 + 代码训练直接命中"中文问题 ↔ 英文实现"的主要收益点；bge-small-zh 与 nomic 各自只覆盖一侧。
2. **长上下文**：32k 上下文完整覆盖 `maxEmbedChars = 8000` 的语义块，避免 bge（512 token）在长函数上的静默截断；也无需重新设计分块策略。
3. **指令感知**：查询侧指令可表达"检索相关代码"，比通用句向量更贴合本场景。
4. **许可干净**：Apache-2.0，商用与再分发无障碍。

公开榜单（MTEB 多语言均分约 64，模型卡口径，非本仓实测）显示其处于同尺寸第一梯队；**最终默认值仍以本仓自有评测为准**（见 §6）。

---

## 4. 后果

### 4.1 正面

- 默认安装即可离线使用语义检索，隐私边界与"代码不上传"定位一致。
- 主安装包不膨胀：运行时与模型按需下载，轻量档可压到 ~25MB。
- 复用现有 `EmbeddingProvider` / `HTTPEmbedder` / `EmbeddingModel` 重算 / 词法降级逻辑，检索层改动集中在新增 `embedlocal` 包与 prefs 的 `mode` 字段。
- 换模型只需替换 GGUF 与 manifest；sidecar 与 LSP 共用进程管理范式，维护成本可控。

### 4.2 负面与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 体积与首次下载 | Q8_0 ~640MB，用户可能拒绝 | 显式确认 + 进度 + 镜像/离线导入 + 轻量档预设 |
| 常驻内存 | 0.6B Q8 权重 ~640MB，KV cache 另计，易突破"空闲 <500MB"目标 | **空闲退出**（默认 3–5 分钟无请求即停）；限制 `-c 1024/2048`、`--cache-type-k/v q8_0`；不在启动时预热 |
| CPU 推理慢 | 万级 chunk 回填分钟级到十几分钟 | 后台批处理 + 限速 + macOS Metal GPU offload；低配机引导切轻量档 |
| 维度与内存上限 | 1024 维下 `maxVectorFloats=16M` 仅约 1.56 万 chunk | 默认 MRL 512 维（约 3.1 万 chunk）；如需 1024 维须上调上限并接受 ~205MB 向量常驻 |
| 池化/前缀配错 | llama.cpp 默认池化与 Qwen3 不一致会**静默掉点** | 启动参数显式 `--pooling last`、`--embd-normalize 2`；查询指令由 provider 统一注入并加测试 |
| 模型身份键 | 同一模型换维度不会触发重算 | 身份键包含维度（`model@dims`），并纳入 `EmbeddingModel` |
| 三平台二进制 | 需维护 macOS/Windows/Linux × arch 的构建、签名、公证 | manifest 固定版本 + sha256；macOS 对 sidecar 单独签名公证；缺平台时回退 `ollama`/`remote`/词法 |
| 代理与端口 | 系统代理可能拦截 localhost；端口冲突 | localhost 绕过代理；先 bind 试探再启动；启动失败按退避重试并降级 |

### 4.3 需要同步调整的实现点

1. `EmbeddingPrefs` 增加 `mode`（`managed-local | ollama | remote`）与运行时/模型版本、量化、维度字段；endpoint 在 managed 模式下由运行时动态注入。
2. `EmbeddingProvider` 增加查询/文档非对称接口；`vector.go:85`（文档）与 `vector.go:161`（查询）分别调用。
3. 截断从"按字节 8000"改为"按 token 预算 + 优先级"（`Name` / `Signature` / 前置 docstring 优先），并为 Qwen3 设足够大的预算。
4. `Settings.SaveEmbeddingConfig` 在 `managed-local` 下触发 `Ensure(ctx)`；`TestEmbedding` 复用同一健康检查；`RebuildEmbeddings` 语义不变。
5. 新增 `internal/embedlocal/`：`manifest.go`（平台/版本/URL/sha256/体积）、`download.go`（下载/校验/原子解压/进度）、`process.go`（spawn/端口/健康检查/pid 锁/清理）、`manager.go`（状态机/单飞/退避/空闲退出）。

---

## 5. 端点与进程契约

- 启动：`llama-server -m <model>.gguf --embeddings --pooling last --embd-normalize 2 --host 127.0.0.1 --port <p> -c 2048 -b 2048 -ub 512`（具体 flag 以锁定版本为准）。
- 就绪判定：轮询 `/health`（或等价端点）直到 200，再调用一次真实 embedding 校验维度与数量。
- 请求：`POST /v1/embeddings`，`{"model": "qwen3-embedding-0.6b@512", "input": [...]}`；解析兼容 `data[].embedding` / `embeddings` / `embedding`（现有解析器已覆盖）。
- 版本兼容：若锁定的 llama.cpp 仅提供 `/embedding`（顶层数组响应），在 sidecar 前加薄适配层或扩展解析器，**不允许**依赖未文档化的响应形态。
- 生命周期：`Ensure` 单飞；崩溃按指数退避（上限 3 次）重启，连续失败则标记不可用并降级；应用退出发送 `SIGTERM`，超时强杀；清理 pid/lock 与临时下载文件。

---

## 6. 验收与评测

1. **检索质量**：构造 50–100 条真实"中文问题 → 目标函数/文件"标注，测 Recall@10 / MRR，对比词法基线、轻量档（bge-small-zh）与 Qwen3-Embedding-0.6B；默认模型须稳定优于词法基线，否则不得默认启用。
2. **可用性**：断网环境下首次安装（离线导入）→ 索引回填 → 查询全链路通过；运行时被删除/损坏时主流程不受影响并自动降级词法检索。
3. **性能**：冷启动到 ready 的时延、万级 chunk 回填耗时、查询 embedding P95、空闲退出后的常驻内存回到基线。
4. **正确性**：同一文本的查询/文档向量维度一致；切换模型或维度触发全量重算；`model@dims` 身份键生效。

---

## 7. 参考

- llama.cpp `llama-server`（embeddings / pooling / OpenAI 兼容端点）
- Qwen3-Embedding-0.6B 模型卡与 GGUF 仓库（维度、上下文、指令格式、许可）
- MTEB / C-MTEB 榜单（选型参考，非本仓实测）
- 设计文档 §3.6、§7 ADR-1 ~ ADR-6

---

*本 ADR 以增量方式记录；实现细节与参数以代码及锁定版本的运行时文档为准。*
