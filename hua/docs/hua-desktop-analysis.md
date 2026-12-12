# 背景分析：以 deepseek-harness 为底座、融合 mina 画布能力的桌面端 AI 创作客户端

> 代号 **Hua**（暂定，正式名称与品牌待定）
> 日期：2026-12-11
> 依据：`mina/docs`（重点：`architecture.md`、`design/agent-plaza/*`、`design/agent-collaboration/*`、`design/ai-upstreams`、`design/byok-credentials`、`design/workflow-capabilities`）与 `deepseek-harness/docs`（重点：`user/develop/framework/harness-model.md`、`architecture.zh.md`、`apps/desktop/README.zh.md`、`packages/README.md`）

---

## 0. 一句话结论

**mina 的 agent-plaza 已经按「内核 / 能力包 / Agent / 组合根」四层拆好，这四层和 harness 的「Agent Loop + Session / 插件(Service+Tool) / Preset / cordis.yml Profile」几乎一一对应。** 所以新产品的工作不是「把 mina 搬进 harness」，而是：

1. **删掉 mina 自建的 agent 内核**（`agent-kernel`、`chat` 运行时），换成 harness 的 Agent Loop、Session、Jobs、Interaction；
2. **把 mina 的 L0 平台能力**（画布、任务、媒体、资产、文档、链、编译器、模型注册表与渠道路由）**改写为 harness 插件**：每个能力都拆成 Service Definition → Provider → Tool Consumer 三个角色，持久化从 PostgreSQL 换成本地 SQLite + 本地文件；
3. **把 mina 的 Web 画布 UI** 改写为 harness Client 的 UI 插件（React Flow 放进 `main` 面板）；
4. **新建一个轻量云端**，只负责账号、订阅与权益、云端 AI 网关（计费），以及可选的备份、同步、分享和模板市场。

核心原则沿用 mina 已验证过的三条：

- **人和 Agent 操作的是同一套按钮**：UI 按钮与 Agent 工具调用同一个 `ctx.<service>` 方法，不存在第二份制作逻辑。
- **创作层自由，编译层确定**：LLM 写自由文本，用稳定 `@ref` 引用资产；确定性编译器负责产出可执行的节点计划（PlanGraph）。
- **模型可见即已记录**（harness 的约束）：Agent 看到的画布与资产事实必须能从 Session 日志重建。

---

## 1. 两个项目的概念映射

| mina（现状） | 所在位置 | harness 中的对应物 | 处理方式 |
|---|---|---|---|
| `agent-kernel`：会话、条目日志、分发、闸门、作业、唤醒、预算 | `apps/api/src/modules/agent-kernel` | `ctx.agents` / `AgentLoop` / Session 事件日志 / `ctx.jobs` / `interaction`（ask-user、approval）/ `guard` | **删除，用 harness 替代** |
| `chat`：durable run、线程、流式、WebSocket | `modules/chat` + web `chat-core` | Session + `agent/assistant-stream` + client `ui-chat` / `ui-conversation` | **删除，用 harness 替代** |
| 能力包 `CapabilityPack`（tools + domainNote + facts + workspace + probes） | `modules/agent-capabilities/production` | 一组插件：`ctx.<domain>` 服务 + `ctx.tools` 注册 + context 插件注入事实 | **改写为插件**（形状几乎不变） |
| 工具 `AgentTool { kind, sideEffect, requires, produces, estimate, execute }` | `agent-kernel/public/capability.ts` | `ToolDefinition` + `tools/pre-execute` 策略（审批、预算） | **改写**：`sideEffect`、`requires`、`produces` 存为工具元数据，由策略插件读取 |
| 现场事实 `facts.render / describeChange` | 能力包 | context 插件，或 `agent.inject()`，**必须以 Session 事件记录** | **改写** |
| Agent 定义（身份、做法指南、选用哪些能力包） | `modules/agent-apps/aigc` | **Preset**（提示词 + 工具作用域 + 插件组合）+ **Skill**（做法指南按需加载） | **改写** |
| 组合根 `app/agent-composition.ts` | | `cordis.yml` bundle / profile | **改写** |
| 闸门 gate（停下来问人） | `gates.service` | `ask-user` 工具 / approval seam | **复用 harness** |
| 后台作业 + 通知唤醒 | `jobs.service` + `wake.service` | `ctx.jobs` + `tool-jobs` 完成通知 | **复用，但需补持久化**（见 §7.2） |
| 子任务并行（多镜头并发出图） | 链内部并发 | `ctx.subagents` / `workflow` 工具 | **复用** |
| 链 chain（screenplay / storyboard / assets_extract / shots_compile / review / watch …） | `modules/agent/chains` | 新 `ctx.chains` 服务；链内部调用 `ctx.llm` | **移植**（提示词包与编译器基本不动） |
| 编译器（@ref 解析、槽位打包、能力上限、PlanGraph） | `modules/agent/compiler` | 纯函数库，供 `ctx.chains` 使用 | **原样移植** |
| `ModelRegistry` / `CallerRegistry` / `ProviderRouter` / 渠道池 | `modules/tasks` + `ai-upstreams` | **新 seam `ctx.generation`**，结构仿照 `ctx.llm`：服务定义 + 每种 API 格式一个 adapter 插件 | **移植**（这是 harness 没有的能力） |
| 文本 LLM 调用、渠道池、BYOK | `streamChainText` / `ai-routing` | `ctx.llm` + adapter（`llm-pi-ai` 已覆盖大量 OpenAI 兼容端点） | **复用 harness**，补一个「云端网关」adapter |
| `tasks`：图片/视频任务生命周期 | `modules/tasks` | 新 `ctx.genTasks`：SQLite 持久化，桥接 `ctx.jobs` | **移植并改为本地** |
| `workflows`：画布执行、flow_group DAG、节点运行态、租约 | `modules/workflows` | 新 `ctx.flows` | **移植并改为本地** |
| 画布 Yjs SSOT + 校验 + 压缩 | `workflows/collaboration` + `contracts/canvas` | 新 `ctx.canvas`：Host 端持有 Y.Doc，持久化到 SQLite | **移植** |
| `media_objects` | `modules/media` | 新 `ctx.mediaStore`：本地内容寻址文件库 | **重写**（对象存储换成本地磁盘） |
| story-assets（Asset → Variant → Image）/ 资产库 | `modules/story-assets`、`assets` | 新 `ctx.storyAssets`、`ctx.assetLibrary` | **移植** |
| 文档（剧本 / 分镜，带版本与 basis） | `modules/series`（`story_documents`） | 新 `ctx.documents` | **移植** |
| 剧本工作台（阶段编排） | `modules/screenwriting` | 后期：`ctx.playbooks` + 专用 preset | **第二阶段移植** |
| 成片合成（ffmpeg） | `media-compose` | 新 `ctx.compose`：本地 ffmpeg | **移植** |
| 账号、会员、支付、计费、渠道池、后台 | `accounts` / `growth` / `payments` / `billing` / `admin` | **云端服务** | **保留在云端**（可复用 mina 后端代码） |
| 实时协作、社区、市场、知识库 | | 云端可选功能 | **后期** |

**结论**：mina 里最难的部分，也就是领域逻辑（链、编译器、提示词包、模型规格、事实渲染），都能整块移植；被替换掉的是「运行时机械」部分（内核、chat、PG 仓储）。这正是 harness 的强项。

---

## 2. 总体架构

```text
┌──────────────────────────── Electron 壳（自有品牌，参考 harness apps/desktop）───────────────────────────┐
│  Renderer：harness Client（React + slots）                                                               │
│   ├─ main 面板：画布（React Flow，移植自 mina workflow-canvas）/ 资产板 / 文档编辑 / 任务队列         │
│   ├─ 右栏：Agent 对话（harness ui-chat / ui-conversation）+ 工具卡片（计划卡、出图卡、视频卡）        │
│   └─ 设置：模型与密钥（BYOK）、订阅与账号、存储空间                                                      │
│                     │ RPC / 事件流（harness connection）+ Yjs 同步通道 + 媒体 HTTP（Range）             │
│  Desktop Host（Node，Cordis 插件树，profile = hua）                                                    │
│   ├─ harness 基座：agent-loop、session(SQLite)、tools、llm、jobs、interaction、subagent、skill、preset  │
│   ├─ Hua 领域服务插件： canvas · flows · genTasks · generation · mediaStore · storyAssets ·          │
│   │                        documents · chains(+compiler) · compose · facts                              │
│   ├─ Hua 工具插件：    tool-canvas · tool-generate · tool-assets · tool-documents · tool-chains ·    │
│   │                        tool-flows · tool-compose · tool-media-view（看图/看视频）                    │
│   ├─ 模型适配器：        ctx.llm（BYOK + 云网关）· ctx.generation（火山 Ark / Google GenAI /          │
│   │                        OpenAI Images / 中转格式 / 云网关）                                          │
│   └─ 云连接插件：        hua-account · hua-entitlement · hua-sync（可选）                       │
│                                                                                                          │
│  本地数据目录  $HUA_HOME/                                                                             │
│   ├─ hua.db（SQLite WAL：项目、画布、任务、资产、文档、运行态、用量）                                  │
│   ├─ sessions/（harness Session 日志，可选 SQLite 后端）                                                 │
│   ├─ media/ab/cd/<sha256>.<ext>（内容寻址）+ thumbs/                                                     │
│   └─ 系统钥匙串（BYOK 密钥、云端刷新 token）                                                             │
└──────────────────────────────────────────────────────────────────────────────────────────────────────────┘
                                            │ HTTPS
┌──────────────────────────────────── 云端（轻量，复用 mina 后端模块）─────────────────────────────────────┐
│ 账号/登录(短信) · 订阅/会员/支付 · 权益签发 · 云 AI 网关(渠道池/计费/冻结结算) · 模型目录与价格下发 ·   │
│ 提示词包下发 · [可选] 备份/同步(Yjs 更新 + 媒体对象存储) · 分享/协作 · 模板/方法/风格市场 · 遥测         │
└──────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 2.1 仓库策略：在 harness 仓库上原地 fork，逐步瘦身，长期自主维护

**决定**：直接在 harness 仓库上修改并长期维护自己的版本，不把「核心代码」移植到新仓库。

依据（2026-12-12 实测）：

| 事实 | 数据 | 含义 |
|---|---|---|
| 桌面端的运行时依赖闭包 | 465 个包中占 387 个；73.6 万行源码中占 62.6 万行（85%） | 桌面端几乎依赖整个仓库；「只移植核心」并不能让代码变小 |
| 依赖闭包的成因 | `apps/desktop-host` 直接依赖 `@deepseek-ai/dsh`（完整 CLI 运行时），base 与 web-app bundle 共 221 个插件条目，其中 59 个实验包 | 要瘦身，得先替换 bundle，而这件事必须在能运行的代码上逐步完成 |
| 工程基础设施 | `scripts/` 下 429 个脚本（97 个 `verify-*` 检查）、221 条 npm scripts、typert 代码生成、tsdown、原生插件（koffi / node-addon-system）、改过的 vendored Cordis、桌面打包、签名与更新脚本 | 移植到新仓库，要先重建这些才能第一次运行 |
| 立即可删除的部分 | 依赖闭包之外有 78 个包（ssh、lsp、im、connector、test-support、多数实验包等） | 原地 fork 后的第一轮瘦身 |

执行方式：

1. **第 0 天**：提交原始快照（标记为 `upstream/0.2.3-alpha.4`），在其上建立 `main`；确认本地能完成构建、测试和未签名打包。
2. **品牌化**：只修改用户可见的品牌（产品名、appId、协议、数据目录、图标、文案、更新与账号端点）。**内部包名 `@deepseek-ai/dsh-*` 暂时保留**，并标记为不发布：全量改名会触及每个文件，而且会让上游的修复无法再 cherry-pick。
3. **自有 profile**：新建 `hua` profile + `hua-base` bundle，替代 base 与 web-app；停用 DeepSeek 专属插件。
4. **逐步瘦身**：先删除闭包之外的 78 个包，再从 bundle 中移除不需要的插件并删除对应的包。每次删除都要求构建和测试通过。
5. **产品代码放在顶层目录 `hua/`**。

修改边界（三级）：

| 级别 | 范围 | 规则 |
|---|---|---|
| 慎改 | vendored Cordis、`core/agent-loop`、Session 格式与持久化 | 只在扩展点确实做不到时修改。Session 格式一旦变化，用户已保存的会话就要迁移 |
| 可改 | `apps/desktop`、client 外壳与布局、bundle、账号、设置、attachment、jobs | 按产品需要修改 |
| 自有 | `hua/*` | 产品能力全部放在这里 |

已知需要修改的非插件部分：Electron 壳（品牌、更新、账号、欢迎页）；`ui-layout`（画布为主）；`attachment`（目前只支持光栅图片，需要支持视频、音频和文档）；`jobs`（持久化，重启后恢复）。

CI 检查：保留 typecheck、lint、单元测试、Session 快照回放、构建检查；去掉文档字数预算、双语配对、website、对 `hua/` 的 100% 覆盖率要求。

上游同步：如果还能拿到上游更新，前 3–6 个月在分歧还小时定期合并；之后只 cherry-pick 安全修复、桌面更新器修复和模型 adapter；最终完全自主维护。

harness 是 MIT 许可，但 `BRAND_GUIDELINES` 限制 DeepSeek 名称与标识的使用，产品中不得出现 DeepSeek 品牌。

---

## 3. 能力如何拆成插件（核心设计）

每项能力都按 harness 的三角色拆分。下面以「画布」为例完整展开，其余能力按同一模式处理。

### 3.1 画布：`ctx.canvas`

```text
hua-canvas            Service Definition：ctx.canvas 的类型与方法
hua-canvas-yjs        Provider：Host 端 Y.Doc 房间，SQLite 追加日志 + 快照压缩，validateCanvas
hua-tool-canvas       Consumer（给模型）：canvas_read / canvas_add_nodes / canvas_connect / canvas_update_node / canvas_insert_plan / canvas_run
hua-ui-canvas         Consumer（给人）：React Flow 画布，作为 main 面板注册
```

服务接口（示意）：

```ts
interface CanvasService {
  open(canvasId): CanvasHandle                      // Y.Doc 房间，引用计数
  read(canvasId, query?): CanvasSnapshot           // 节点、边、分组、媒体槽位、运行态摘要
  apply(canvasId, ops: CanvasOp[], author: 'person' | 'agent'): ApplyResult  // 一次撤销单元
  insertPlan(canvasId, plan: PlanGraph): InsertResult  // 收敛式插入（按 identity 就地更新、保留用户布局、标记 stale）
  fingerprint(canvasId): string                     // 给 facts 做变更检测
  on('canvas/changed', …)
}
```

关键决策：

- **SSOT 放在 Host 端的 Y.Doc**，不放在 Renderer。mina 的固定决策是「服务器从不写画布，Plan 插入是客户端的 ydoc 事务」，那是多副本 Web 环境下的取舍。桌面端只有一个 Host 进程，Agent 工具就运行在 Host 里，所以 Host 持有 Y.Doc、Agent 直接 `apply`、Renderer 通过 y-protocols 同步，这样最简单。
- 人和 Agent 的写入都经过 `apply`，带上 `author` 标记，并作为同一个撤销栈中的独立事务（这样「撤销 Agent 刚才的修改」就是一个天然的交互）。
- 节点类型直接沿用 mina `contracts/canvas/canvas.schemas.ts`：`image_generation`、`video_generation`、`local_upload`、`text`、`document_ref`、`flow_group`、`node_group`。

### 3.2 其余能力一览

| 服务 | Provider 职责 | 给模型的工具 | 给人的 UI |
|---|---|---|---|
| `ctx.mediaStore` | 内容寻址存储、MIME 与尺寸探测、缩略图与封面、视频尾帧抽取（ffmpeg）、引用计数、GC、回收站 | `media_view`（看图、看视频片段：抽帧后交给视觉模型） | 媒体查看器、存储空间页 |
| `ctx.generation` | 模型规格（参数校验、默认值、媒体槽位、计费输入）+ 按 API 格式的 caller + 渠道路由与故障切换 | 一般不直接暴露，由 `genTasks` 使用 | 模型选择器、参数面板 |
| `ctx.genTasks` | 任务表（SQLite）、提交、轮询异步视频、取消、重启恢复、结果下载入库、桥接 `ctx.jobs` | `generate_image` / `generate_video`（kind=job）、`task_status`、`task_cancel` | 任务队列、节点上的运行态 |
| `ctx.flows` | 画布执行：单节点运行、flow_group DAG（A→B）、节点运行态、**接续**（上一镜尾帧作为下一镜首帧，「未选版本时跟随最新成功版本」规则） | `flow_run`、`flow_status` | 节点 / 分组的运行按钮、运行面板 |
| `ctx.storyAssets` | Asset → Variant → Image、`@ref` 键、manifest 渲染、作用域（项目 / 独立画布） | `assets_list` / `assets_edit` / `asset_image_edit` | 资产板 |
| `ctx.documents` | 剧本、分镜、文本，单调版本号、修订历史、basis 依据 | `doc_read` / `doc_write` / `doc_revise` | 文档编辑器、差异对比 |
| `ctx.chains` | 链目录 + 提示词包三层组装 + 生成、解析、修复循环 + 编译器 → PlanGraph | `chain_run`（kind=job），或每条链一个具名工具 | 链进度时间线卡片 |
| `ctx.compose` | 本地 ffmpeg 成片合成（分步时限，失败按步骤记录原因） | `compose_final_cut`（kind=job） | 成片预览 |
| `hua-facts` | 每个 Step 前渲染「现场事实」（画布 / 资产 / 文档 / 任务的摘要与变化），通过 context 插件注入并**写入日志** | — | — |

**工具粒度**：把 mina 的 `production` 包工具（read / authoring / generation / editing / review / watch-result / reference / asset-edit）按服务重新归位。原则：**一个工具对应一个用户可理解的动作**；`sideEffect: read | draft | spend` 作为工具元数据，由策略插件在 `tools/pre-execute` 中统一处理：

- `read`：直接执行；
- `draft`：直接执行，结果进入画布或文档并可撤销；
- `spend`：先 `estimate`，再按自主度与预算决定直接执行或发起审批（复用 harness approval / permission preset）。

### 3.3 Agent 层：Preset + Skill

- **通用 Agent（默认）**：加载全部 Hua 工具 + harness 通用工具（文件、网页、todo、subagent），系统提示词只包含「Hua 是什么、画布与资产的概念、`@ref` 语法」。
- **专用 Preset**（对应 mina `agent-apps`）：例如「AIGC 成片导演」「编剧」「资产管理员」。每个 preset 收窄工具作用域并带上自己的协作标准。
- **做法指南**（mina `agent-apps/aigc/guides.ts`）改为 **harness Skill**，渐进披露，避免把几十页的规则一次性塞进上下文。
- **并发生产**：多个镜头并行出图、出视频，通过 `subagent` 或 `workflow` 扇出；每个子 Agent 拥有独立 Session，父 Agent 只接收结果。

### 3.4 Agent ↔ 人的交互闭环

```text
人在画布上改了节点提示词 ──▶ ctx.canvas.apply(author=person) ──▶ fingerprint 变化
                                                             │
Agent 下一 Step 前 ◀── hua-facts 渲染 describeChange：「用户修改了 shot_03 的提示词」（写入 Session）

Agent 调 canvas_insert_plan ──▶ 画布上出现一组新节点（Agent 颜色标记，可整体撤销）
Agent 调 generate_video ──▶ 立刻返回 job id ──▶ 回合结束（Agent 进入等待）
视频完成 ──▶ genTasks 回写节点 ──▶ ctx.jobs 结算 ──▶ 完成通知唤醒 Agent 继续
```

对话中的工具卡片（计划卡、出图结果、视频结果、资产变更）通过 harness 的 `ConversationNodeDefinition` + keyed renderer 注册；**卡片可以点击跳转到画布对应节点**，画布节点也可以「@ 给 Agent」（把节点引用作为附件或引用插入输入框）。

---

## 4. LLM 与媒体模型适配

### 4.1 三类模型，两个 seam

| 类型 | seam | 说明 |
|---|---|---|
| 大语言模型（含视觉理解） | **`ctx.llm`（harness 已有）** | 流式对话、工具调用；`llm-pi-ai` 已覆盖 OpenAI 兼容、Anthropic、Google 等协议。补一个 `llm-hua-cloud` adapter 指向云网关 |
| 生图 / 生视频 / 语音 | **新增 `ctx.generation`** | 非流式、可能异步（提交 → 轮询 → 下载）、带媒体槽位与计费维度，与 `ctx.llm` 的语义差异很大，**不要硬塞进 `ctx.llm`** |
| 视频理解（看片、复刻参考片） | `ctx.llm`（多模态）+ `mediaStore` 抽帧 | mina `watch` / `reference-video` 的路径 A/B 原样保留 |

`ctx.generation` 直接移植 mina 的三层结构：

```text
ctx.generation.submit(task)
  └─ ModelRegistry → ModelSpec          模型语义：参数校验、默认值、槽位、计费输入（不发请求）
  └─ ConnectionSelector → [连接…]       本次按什么顺序尝试哪些连接（BYOK 连接池 / 云网关）
  └─ CallerRegistry → (format, model)   怎么发请求：volcengine-ark / google-genai / openai-images / 中转格式 / hua-cloud
```

- **模型目录**由云端下发（版本化 JSON：模型、参数、价格、能力上限），本地缓存；新增模型只需下发目录，只有新增 API 格式时才需要发版。
- 每种 API 格式是一个独立的 adapter 插件，与 `ctx.llm` adapter 的组织方式一致。

### 4.2 「用自己的」与「用云端的」

每种能力（llm / image / video / audio）都可以选择**来源**：

| | BYOK（自己的密钥） | 云端（我们的） |
|---|---|---|
| 请求路径 | 桌面端直连厂商或中转 | 桌面端 → 云 AI 网关 → 厂商（平台渠道池） |
| 密钥存放 | 系统钥匙串（Electron `safeStorage`），**不上传云端** | 平台密钥只存在于云端，永不下发 |
| 计费 | 厂商直接向用户收费；本地记录用量供展示 | 云端冻结额度、结算、写流水 |
| 订阅要求 | 由订阅策略决定（见 §6） | 需要额度或订阅 |
| 失败处理 | 在用户自己的连接池内切换 | 在平台渠道池内切换 |

沿用 mina BYOK 的不变量：

1. **不静默回退**：选了自己的密钥就不会偷偷改走云端（反之亦然），失败时明确报错。
2. **执行绑定不可变**：任务创建时记录所用连接，轮询与取消都使用同一个连接。
3. 用户可以给同一个模型配置多个连接，按权重分流（移植 mina 的渠道池逻辑到本地）。

> 注意：harness `credentials-local` 把凭据存在「同一 OS 用户可读的 YAML 文件」里。对面向大众的桌面产品来说，建议实现一个基于系统钥匙串的 `ctx.credentials` provider 来替换它。

---

## 5. 数据：本地与云端的划分

> 本节是最初的推导过程，其中的分享与协作**已确认不做**，备份改为付费的「云空间」（2026-12-12，ADR-0012）。**定稿以 [09 数据归属](09-data-placement.md) 为准**，云端的设计见 [10 云端技术架构](10-cloud-architecture.md)。


### 5.1 划分原则

- **本地是事实来源（local-first）**：所有创作数据与生成结果默认只存在本地，断网也能用（BYOK 模式下完全离线可用，除了需要校验权益的功能）。
- **云端只保存三类数据**：① 身份与钱（账号、订阅、额度、流水）；② 需要跨设备或跨人的数据（同步、分享、协作）；③ 平台下发的内容（模型目录、价格、提示词包、模板）。
- **媒体文件默认不上云**；只有开启备份或同步，或者分享时，才按内容哈希惰性上传。

### 5.2 逐项划分

| 数据 | 本地 | 云端 | 说明 |
|---|---|---|---|
| 账号、登录态 | 刷新 token（钥匙串） | ✅ 主存 | |
| 订阅、权益、额度、流水 | 签名权益缓存（离线宽限期） | ✅ 主存 | |
| 云 AI 调用记录 | 用量明细（展示用） | ✅ 计费与对账 | |
| BYOK 密钥 | ✅ 钥匙串 | ❌ 永不上传 | |
| BYOK 用量 | ✅ | 可选：匿名聚合指标 | |
| 项目、画布元数据（标题、封面、更新时间） | ✅ | 开启同步后上传 | 用于跨设备的项目列表 |
| **画布内容（Y.Doc）** | ✅ SSOT | 开启同步后上传 Yjs 增量更新 | CRDT 天然可合并，多设备离线编辑后合并不会冲突 |
| 节点运行态、任务记录 | ✅ | ❌（同步也不上传） | 设备本地状态，没有跨设备意义；只同步「结果媒体引用」 |
| 生成的图片 / 视频、上传素材 | ✅ 内容寻址 | 同步、分享时惰性上传到对象存储 | 厂商返回的 URL 会过期，**必须立即下载入库** |
| 资产（角色 / 场景 / 道具 / 变体） | ✅ | 随项目同步 | 资产库可以跨项目复用 |
| 剧本、分镜文档及版本 | ✅ | 随项目同步（可只同步最新版本 + 采用的版本） | |
| Agent Session 日志 | ✅ | ❌ 默认不上传 | 可能包含用户隐私；可提供「导出 / 分享会话」 |
| 平台提示词包、方法包 | 缓存（见 §7.4） | ✅ 下发 | |
| 模型目录、价格 | 缓存 | ✅ 下发 | |
| 模板、风格库、方法市场 | 已安装的副本 | ✅ | |
| 遥测、崩溃日志 | | ✅（需征得同意） | |

### 5.3 画布上云的建议路径

1. **第一阶段：不上云。** 纯本地，提供「导出 / 导入项目包」（`.hua` = SQLite 片段 + Y.Doc 快照 + 媒体文件）。
2. **第二阶段：备份。** 定时把 Y.Doc 快照 + 新增媒体上传；用于换机恢复，不做实时同步。
3. **第三阶段：多设备同步。** 上传 Yjs 增量更新（追加日志 + 压缩，直接复用 mina `workflow_yjs_snapshots` 的服务端实现），媒体按哈希去重。
4. **第四阶段：协作与分享。** 云端 Yjs 房间（复用 mina collaboration 模块与权限模型）；只读分享链接。

本地 SQLite 的 schema 从一开始就要为同步留好接口：全局唯一 id（UUIDv7 / ULID）、`updated_at`、软删除、`origin_device_id`；媒体以 `sha256` 为主键标识。

### 5.4 本地 SQLite

- harness 的 `storage-sqlite` 是「JSON 文档 KV」，不足以支撑任务队列、租约、资产三级结构这类关系查询。**建议 Hua 使用独立的关系型 `hua.db`**：drizzle-orm（mina 已在用，可以把 PG schema 改写为 sqlite dialect）+ `better-sqlite3` 或 Node 内置 `node:sqlite`，开启 WAL；迁移使用单调的 `SCHEMA_VERSION`（与 harness 规则一致）。
- harness Session 日志继续使用 harness 自己的持久化（JSONL 或 `session-persistence-sqlite`），**不要混进 hua.db**，两边通过 id 互相引用。
- mina 的 `FOR UPDATE SKIP LOCKED`、租约、多副本对账逻辑，在单进程桌面端可以**大幅简化**为进程内队列 + 启动时对账。

主要表（从 mina 精简）：`projects`、`canvases`、`canvas_yjs_updates`、`canvas_yjs_snapshots`、`media_objects`、`media_refs`、`gen_tasks`、`gen_task_resources`、`flow_runs`、`flow_node_states`、`story_assets`、`story_asset_variants`、`story_asset_images`、`documents`、`document_versions`、`connections`（BYOK 连接元数据，不含密钥）、`usage_records`、`plans`、`plan_items`。

---

## 6. 用户系统与订阅

### 6.1 云端服务

直接复用 mina 后端的成熟模块，裁剪成一个独立的云服务：

- `accounts`、`security`（短信或密码登录、风控）→ 设备登录使用 OAuth 设备流或浏览器回调（`hua://auth`）。
- `growth`（会员、权益、试用、邀请）、`payments`（支付宝等）、`billing`（额度、冻结、结算）、`pricing`。
- `ai-routing` / `ai-upstreams` / 渠道池 → **云 AI 网关**：对外提供 OpenAI 兼容的 LLM 接口 + 统一的媒体任务接口（submit / poll / cancel）。
- 新增：权益签发（短期 JWT，包含 plan、features、额度快照、过期时间）、模型目录与提示词包下发、版本更新策略。

### 6.2 桌面端

- `hua-account` 插件提供 `ctx.huaAccount`（登录态、资料）；`hua-entitlement` 插件提供 `ctx.entitlements.has(feature)` 与 `ctx.entitlements.quota(kind)`；离线时使用缓存的签名权益，带宽限期（例如 7 天）。
- 功能开关统一读取 `ctx.entitlements`：工具可见性（preset 或作用域）、画布功能、同步、并发任务数。
- **权益校验不能作为唯一的防线**：客户端代码可以被修改，真正值钱的东西（云端 AI 额度、高级提示词包、同步存储）必须在云端校验。

### 6.3 商业模型的建议（需要你决策）

| 档位 | AI 来源 | 功能 |
|---|---|---|
| 免费 | 仅 BYOK | 画布 + 基础 Agent + 基础链；本地存储 |
| Pro 订阅 | BYOK + 每月云端额度 | 全部 Agent preset、高级链（成片、复刻）、备份与同步、更高并发 |
| 额度包 | 云端 | 按量购买云端 AI 额度 |
| 团队 | | 协作、共享资产库、统一账单 |

---

## 7. 关键难点与风险

### 7.1 许可证（已确认）

- mina 是自有代码（2026-12-12 确认），可以直接商用；移植进新仓库的代码按 Hua 的许可证重新声明。
- harness 使用 MIT 许可，可以商用，但需要保留版权声明；遵守其品牌规范，不使用 DeepSeek 名称或标识。
- 随包分发的 ffmpeg 需要选择 LGPL 构建并动态链接，或者不随包分发、首次使用时下载。

### 7.2 harness 缺口：持久化的后台任务

- `dsh-jobs-local` 是**进程内**的；视频生成需要几分钟，用户可能中途关掉应用。
- 方案：`ctx.genTasks` 自己把任务（含厂商 task id、所用连接）持久化到 SQLite；Host 启动时恢复轮询；任务完成时如果对应 Agent 已不在内存，就恢复该 Session（harness 支持 resume，也有实验性的 `session-auto-resume`），再投递完成通知。
- 关闭窗口时 harness desktop 默认隐藏到托盘、Host 继续运行，这一点正好有用；退出前的「有任务在跑」确认框也可以复用。

### 7.3 UI 布局

- harness Client 以「会话」为中心：`main` keyed slot 默认是 conversation，右栏放辅助面板。Hua 需要**画布为主、对话为辅**：把画布注册为 `main` 面板，把对话放进右栏（或可停靠的面板）。这可能需要自定义 `ui-layout`，或者贡献一个「会话以侧栏模式显示」的选项。**这是第 0 阶段 spike 的首要验证项。**
- 媒体量大：画布缩略图走 Host HTTP 路由（支持 Range、强缓存），不要经过 RPC 传输 base64。

### 7.4 提示词包的知识产权

mina 对平台提示词包有隐私设计（普通用户不可查看或导出）。在桌面端，提示词一旦随包分发就可以被提取。可选方案：

- **A.** 云端模式下，链的「提示词组装 + LLM 调用」在云端执行（桌面端只发送上下文与参数），提示词不出云；BYOK 模式只提供基础提示词。
- **B.** 提示词加密下发，运行时在内存中解密（只能防止随手拷贝，挡不住有决心的人）。
- **C.** 接受泄露风险，把竞争力放在编译器、模型适配、产品体验和持续更新上。

建议 **A + C**：高级链（成片、复刻、分镜编译）的提示词留在云端，作为订阅价值的一部分；基础链开放。

### 7.5 「模型可见即已记录」带来的约束

画布事实、资产 manifest、任务结果都会进入模型上下文，因此**每次注入都必须写入 Session 事件**。事实渲染需要控制体量：只注入摘要和变化，完整内容通过 `canvas_read` 等工具按需读取，这同时也节省 token 和 KV cache。

### 7.6 harness 版本跟随

harness 的 API 尚未稳定，Session 格式也会迁移。应锁定版本，每次升级跑一轮快照回归；Hua 自定义的 Session 事件要按 harness 的 `SessionEventMap` 扩展规范来做（声明合并 + 投影），否则升级时会出问题。

---

## 8. 从 mina 移植什么、丢弃什么

| 移植（基本原样） | 改写（换存储或换运行时） | 丢弃（由 harness 或云端承担） |
|---|---|---|
| `contracts/canvas`、`contracts/agent`（PlanGraph、@ref 语法）、`group-conversion` | `workflows`（执行器、节点状态）→ `ctx.flows` | `agent-kernel` |
| `agent/compiler`（纯函数） | `tasks` → `ctx.genTasks` | `chat` 运行时与 WebSocket 总线 |
| 链的 `chain.ts` + `prompt.ts`、提示词模块 | `media` → `ctx.mediaStore` | `agent-apps` 中的目录与运行时（改为 preset） |
| `tasks/models`（ModelSpec）、`api-formats/*` | `story-assets`、`series` 文档 → 本地服务 | admin、社区、增长分析等后台（留在云端） |
| 能力包的事实渲染（facts）、工具说明文案 | `agent-capabilities` 的端口 → 直接调用 `ctx.<service>`，不再需要适配器 | PG / Drizzle 仓储、调度器租约 |
| web `workflow-canvas` 的 React Flow 组件、表单、媒体画廊 | web 的数据层（TanStack Query → harness RPC） | 多副本、跨实例对账逻辑 |
| `@mina/i18n` 词典 | — | — |

---

## 9. 实施路线

| 阶段 | 目标 | 内容 | 退出标准 |
|---|---|---|---|
| **P0 Spike**（2–3 周） | 验证底座 | 自定义 profile + Electron 壳启动；`hua-canvas`（Y.Doc 在 Host）+ React Flow 注册到 main 面板；1 个生图 adapter（BYOK）；`canvas_add_nodes` + `generate_image` 两个工具 | 在对话里说「画一只猫放到画布上」，节点出现、出图、结果回写；重启后画布与图片都还在 |
| **P1 MVP** | 本地创作闭环 | hua.db + mediaStore + genTasks（持久化、重启恢复）+ flows（单节点、DAG、接续）+ 文本、上传、分组节点；BYOK 的 LLM、图片、视频（火山、Google、OpenAI 兼容）；通用 Agent + 审批与预算策略；资产板、文档编辑 | 不登录、纯 BYOK 也能完成「文案 → 分镜 → 出图 → 出视频」 |
| **P2 链与成片** | 专业能力 | 移植 screenplay、style、assets_extract、storyboard、shots_compile、review、watch 链 + 编译器；AIGC 导演 preset + skills；成片合成；参考片复刻 | 一句话需求自动产出一条带审阅闸门的成片 |
| **P3 云端** | 商业化 | 账号、订阅、支付、权益；云 AI 网关（LLM + 媒体）；模型目录与提示词包下发；自动更新 | 付费用户免配置即可使用云端模型；额度准确扣减 |
| **P4 同步与生态** | 留存 | 备份、多设备同步、分享链接；模板、风格、方法市场；协作（可选）；剧本工作台阶段编排 | |

---

## 10. 需要你拍板的决策

1. ~~mina 的商用授权~~：已确认（自有代码，可以商用）。
2. **布局主次**：画布为主、对话为辅（推荐），还是沿用 harness 以对话为主、画布放侧栏？
3. **BYOK 是否需要订阅**：免费 BYOK（获客）还是 BYOK 也需要订阅（收入）？
4. **高级提示词是否留在云端**（§7.4 方案 A）：这会决定「BYOK 用户能否使用高级链」。
5. **同步优先级**：P3 是否必须包含备份？（会影响 SQLite schema 是否一开始就按同步设计；建议无论如何都先预留字段。）
6. ~~新仓库还是在 harness 仓库内开发~~：已定为在 harness 仓库上原地 fork（§2.1）。
