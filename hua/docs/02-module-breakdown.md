# 02 · 模块拆分

> **分工以 [engineering/](engineering/README.md) 的工程块为准**；本文是模块级明细，表中的「负责人」一列按 4 人方案填写。
> 每个模块列出：负责人、包、职责、依赖、对外接口草案、里程碑与规模估计。
> 接口草案只是起点，**以负责工程师写的模块规格（`modules/<id>.md`）为准**，规格由负责人评审。
> 规模估计：S ≈ 1–3 人日，M ≈ 4–8 人日，L ≈ 9–15 人日，XL > 15 人日（应继续拆分）。

---

## 1. 模块总览与依赖关系

```text
                         ┌──────────── L4 presets / skills ─────────────┐
                         │                                              │
 L3 消费者    tool-canvas  tool-generate  tool-assets/docs  tool-chains   ui-canvas  ui-cards  ui-tasks  ui-settings-models
                  │            │              │               │            │          │
 L2 服务       canvas ◀── flows ──▶ gen-tasks ──▶ generation      chains ──▶ compiler
                  │                    │              │              │
                  └──── media-store ◀──┘        adapters(*)     story-assets / documents
                              │
 L1 基础         contracts · ids · db · test-support
 L0             harness（llm、tools、jobs、session、remote、slots…）
```

**关键路径（M1）**：`db` → `media-store` → `generation`（一个图片 adapter）→ `gen-tasks` → `canvas` + `ui-canvas` → `tool-canvas` / `tool-generate` → 「画一只猫」演示。

## 2. 模块清单

| ID | 模块 | 包 | 负责人 | 里程碑 | 规模 | 依赖 |
|---|---|---|---|---|---|---|
| **基础与平台** |
| PLT-BASE | 硬分叉基线（`base/dsh-0.2.3-alpha.4`） | — | E1 | M0 | S | — |
| PLT-WS | `hua/` 工作区接入构建 | — | E1 | M0 | M | PLT-BASE |
| PLT-BRAND | 桌面壳品牌化 | `apps/desktop*` | E1 | M0 | M | D3 |
| PLT-PROFILE | hua profile 与 bundle | `hua/bundle/hua-base` | E1 | M0 | S | PLT-WS |
| PLT-TRIM | 第一轮瘦身 | — | E1 | M0 | S | PLT-BASE |
| PLT-CI | CI 与夜间构建 | — | E1 | M0 | M | PLT-WS |
| FND-CONTRACTS | 共享 schema 与品牌化 id | `@hua/contracts`、`@hua/ids` | 负责人 | M0 | M | PLT-WS |
| FND-DB | SQLite 与迁移 | `@hua/db` | E2 | M0 | M | PLT-WS |
| FND-TEST | 测试支持（临时 home、fake 服务、Host 装配） | `@hua/test-support` | E1 | M0 | S | FND-DB |
| PLT-CRED | 钥匙串凭据 provider | `@hua/credentials-keychain` | E1 | M2 | M | — |
| PLT-PKG | 未签名安装包发布、Windows 自动更新服务器 | `apps/desktop` | E1 | M5 | L | D4 |
| **生成与媒体** |
| MED | 媒体库 | `@hua/media-store` | E2 | M1 | L | FND-DB |
| GEN | 生成服务（定义 + 路由 + 目录） | `@hua/generation` | E2 | M1 | L | FND-CONTRACTS |
| GEN-OAI | OpenAI Images 格式 adapter | `@hua/generation-openai-images` | E2 | M1 | S | GEN |
| GEN-ARK | 火山 Ark 格式 adapter（Seedream / Seedance） | `@hua/generation-volcengine-ark` | E2 | M2 | M | GEN |
| GEN-GOOGLE | Google GenAI adapter（Imagen / Veo） | `@hua/generation-google-genai` | E2 | M2 | M | GEN |
| TSK | 持久生成任务 | `@hua/gen-tasks` | E2 | M1 / M2 | L | GEN、MED |
| UI-MODELS | 模型与连接设置页（BYOK） | `@hua/ui-settings-models` | E2 | M2 | M | GEN |
| **画布** |
| CNV | 画布服务与 Yjs provider | `@hua/canvas`、`@hua/canvas-yjs` | E3 | M1 | L | FND-DB、FND-CONTRACTS |
| UI-LAYOUT | 画布为主的布局 | `@hua/ui-layout` | E3 | M1 | M | S1 |
| UI-CANVAS | 画布 UI（React Flow） | `@hua/ui-canvas` | E3 | M1 / M2 | XL → 拆 4 项 | CNV |
| FLW | 流程执行、DAG、接续 | `@hua/flows` | E3 | M2 | L | CNV、TSK |
| **Agent** |
| FCT | 现场事实注入 | `@hua/facts` | E4 | M1 | M | CNV |
| TOOL-CNV | 画布工具 | `@hua/tool-canvas` | E4 | M1 | M | CNV |
| TOOL-GEN | 生成工具 | `@hua/tool-generate` | E4 | M1 | M | TSK |
| UI-CARDS | 对话中的工具卡片 | `@hua/ui-cards` | E4 | M1 / M2 | M | TOOL-* |
| POL | 花钱审批与预算 | `@hua/policy` | E4 | M2 | M | GEN（估价） |
| PRE | 通用 Agent preset 与 skill | `hua/packages/agent/presets` | E4 | M1 / M3 | S / M | TOOL-* |
| **内容** |
| AST | 故事资产 | `@hua/story-assets`、`tool-assets`、`ui-assets` | E4 | M2 | L | MED |
| DOC | 文档与版本 | `@hua/documents`、`tool-documents`、`ui-documents` | E4 | M2 | L | — |
| CHN | 链、编译器、提示词包 | `@hua/chains`、`compiler`、`prompt-packs` | E4 + 负责人 | M3 | XL → 按链拆分 | AST、DOC、CNV |
| PLY | 文字创作（原剧本工作台） | `@hua/playbooks`、`ui-playbooks` | E4 | M3 | XL → 拆分 | DOC、CHN |
| CMP | 成片合成 | `@hua/compose`、`tool-compose` | E1 | M3 | L | MED |
| **云端**（E5，或在 M3 之后由 E1 承担） |
| CLD-API | 云端服务（复用 mina 后端：accounts、growth、payments、billing、pricing） | `cloud/api` | E5 | M4 | XL | D5 |
| CLD-GW | 云端 AI 网关（LLM + 媒体任务） | `cloud/gateway` | E5 | M4 | L | CLD-API |
| CLD-SPACE | 云空间服务端（推送、拉取、媒体预签名、压缩、到期） | `cloud/space` | E5 | M6 | L | CLD-API |
| SPACE | 云空间客户端备份引擎（outbox、上传队列、恢复、状态展示） | `@hua/cloud-space` | E1 | M6 | L | CLD-SPACE、DB |
| CLD-CLIENT | 桌面端：账号、权益、云端 llm 与生成 adapter | `@hua/account`、`entitlement`、`llm-cloud`、`generation-cloud` | E5 | M4 | L | CLD-GW |

## 3. M1 关键模块的接口草案

### 3.1 `@hua/db`（FND-DB）

```ts
interface HuaDb {
  /** 同步 API（node:sqlite DatabaseSync）；所有写操作都在 transaction 中执行 */
  transaction<T>(fn: (tx: Tx) => T): T
  /** 每个模块注册自己的迁移；按 (module, version) 单调递增，只能前进 */
  registerMigrations(module: string, migrations: Migration[]): Disposable
}
```

- 选型：使用 `node:sqlite`（harness 的 `storage-sqlite` 已在用，不需要原生模块）。ORM 或查询构建器（drizzle 或 kysely）由 S3 spike 决定。
- 每个模块管理自己的表和迁移；模块之间**不跨表 join**，需要时通过服务接口获取。

### 3.2 `ctx.mediaStore`（MED）

```ts
interface MediaStore {
  importFile(path: string, opts: { purpose: MediaPurpose; move?: boolean }): Promise<MediaObject>
  importStream(stream: ReadableStream, meta: { mime: string; purpose: MediaPurpose }): Promise<MediaObject>
  importUrl(url: string, meta: { purpose: MediaPurpose }, signal: AbortSignal): Promise<MediaObject>  // 生成结果下载
  get(id: MediaObjectId): MediaObject | undefined
  derive(id: MediaObjectId, kind: 'thumb' | 'poster' | 'tail_frame' | 'frames', opts?): Promise<MediaObject>
  ref(id: MediaObjectId, owner: MediaOwnerRef): void       // 引用计数
  unref(id: MediaObjectId, owner: MediaOwnerRef): void
  urlFor(id: MediaObjectId, variant?: 'thumb' | 'poster'): string   // Host HTTP 路由
}
// MediaObject: { id, sha256, mime, bytes, width?, height?, durationMs?, purpose, createdAt }
```

### 3.3 `ctx.generation`（GEN）

```ts
interface GenerationService {
  listModels(kind?: 'image' | 'video' | 'audio'): ModelInfo[]          // 来自内置目录 + 远程目录
  spec(modelId: ModelId): ModelSpec                                     // 参数 schema、媒体槽位、能力上限
  validate(task: GenerationTaskDraft): ValidatedTask                    // 失败时抛出 HarnessError（带稳定 code）
  estimate(task: ValidatedTask): CostEstimate                           // BYOK 时只给参考值
  submit(task: ValidatedTask, signal): Promise<SubmitResult>            // 同步返回结果，或返回 { providerTaskId, connectionId }
  poll(ref: ProviderTaskRef, signal): Promise<PollResult>
  cancel(ref: ProviderTaskRef): Promise<void>
  registerCaller(format: ApiFormat, caller: ModelCaller): Disposable    // adapter 插件的扩展点
}
```

- 移植 mina 的三层结构：`ModelSpec`（语义）/ `ConnectionSelector`（连接池）/ `ModelCaller`（API 格式）。
- **不静默回退**：连接来源固定为 BYOK 或 cloud 之一；任务记录所用连接，轮询与取消都使用同一个连接。

### 3.4 `ctx.genTasks`（TSK）

```ts
interface GenTasks {
  create(input: { draft: GenerationTaskDraft; origin: TaskOrigin; idempotencyKey: string }): GenTask  // 幂等
  get(id: GenTaskId): GenTask | undefined
  list(filter): GenTask[]
  cancel(id: GenTaskId): Promise<void>
  /** 给 Agent：把任务挂到 ctx.jobs，完成时通知所属 Agent */
  attachJob(id: GenTaskId, owner: Agent): JobId
  on('hua/task/updated', (task) => void)
}
// TaskOrigin: { kind: 'canvas_node', canvasId, nodeId } | { kind: 'agent', sessionId, callId } | …
// 状态：queued → submitting → running → downloading → succeeded | failed | cancelled
```

- 启动时对账：把所有 `running` 状态的任务重新纳入轮询；Agent 不在内存中时，先恢复 Session，再投递通知（ADR-0005）。

### 3.5 `ctx.canvas`（CNV）

```ts
interface CanvasService {
  create(input: { title: string; projectId?: ProjectId }): CanvasMeta
  list(filter): CanvasMeta[]
  read(id: CanvasId, query?: CanvasQuery): CanvasSnapshot              // 节点、边、分组、槽位、运行态摘要
  apply(id: CanvasId, ops: CanvasOp[], origin: { author: 'person' | 'agent'; sessionId?: string }): ApplyResult
  insertPlan(id: CanvasId, plan: PlanGraph, origin): InsertResult       // M3 使用；M1 先定义类型
  fingerprint(id: CanvasId): string
  describeChanges(id: CanvasId, since: string): CanvasChange[]          // 给 facts 使用
  undo(id: CanvasId, origin): void
  on('hua/canvas/changed', …)
}
// CanvasOp: add_node | update_node | remove_node | connect | disconnect | group | ungroup | move（只有人会用）
```

- 节点类型沿用 mina：`image_generation`、`video_generation`、`local_upload`、`text`、`document_ref`、`flow_group`、`node_group`。M1 只实现 `image_generation`、`text`、`local_upload`。
- 校验（`validateCanvas`）在初次加载、快照压缩和 `apply` 时执行。

### 3.6 M1 工具清单（TOOL-CNV / TOOL-GEN）

| 工具 | kind | sideEffect | 说明 |
|---|---|---|---|
| `canvas_read` | instant | read | 读取画布摘要或指定节点 |
| `canvas_add_nodes` | instant | draft | 批量添加节点（可带连线），返回节点 id |
| `canvas_update_node` | instant | draft | 修改提示词、参数、模型 |
| `generate_image` | job | spend | 对一个画布节点发起生成，返回 job id；完成时通知 Agent，并把结果写回节点 |
| `media_view` | instant | read | 查看一张图片（M2 支持视频抽帧） |

### 3.7 `@hua/facts`（FCT）

- 订阅 `agent/pre-step`：对当前 Session 关联的画布，比较 `fingerprint`；有变化时，通过 `agent.inject()` 注入一条变化摘要（落入日志）。
- 第一次进入会话时注入画布概况（节点数、各类型数量、最近的错误），控制在 300 token 以内。

## 4. UI-CANVAS 的拆分

| 子项 | 内容 | 里程碑 |
|---|---|---|
| UI-CANVAS-1 | React Flow 外壳、Y.Doc 同步、平移缩放、选择、撤销 | M1 |
| UI-CANVAS-2 | 节点：生图（提示词、模型、参数、结果画廊）、文本、上传 | M1 |
| UI-CANVAS-3 | 节点：生视频、分组（flow_group / node_group）、连线槽位、运行态 | M2 |
| UI-CANVAS-4 | 媒体查看器、版本选择、接续尾帧、Agent 修改高亮、「@ 给 Agent」 | M2 |

## 5. 按人数的分配方案

| 人数 | 分配 |
|---|---|
| 3 人 | E1 = 平台 → 生成与媒体；E3 = 画布；E4 = Agent 与内容。云端顺延到 M3 之后 |
| 4 人（基准） | 见 [00 §5](00-master-plan.md#5-团队与分工) |
| 5 人 | 增加 E5 = 云端；或者 E5 = 第二名前端（UI-CANVAS-3/4、资产板、文档编辑器） |
