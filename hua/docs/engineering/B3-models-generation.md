# B3 · 模型接入与生成运行时

## 1. 定位与能力要求

**定位**：Hua 与所有 AI 模型之间的唯一通道。负责「有哪些模型、怎么调用、走哪个连接、钱怎么算、任务怎么可靠地跑完」。图片、视频、音频生成由 B3 完整负责；文本 LLM 复用 harness 的 `ctx.llm`，B3 负责把用户配置的连接接入其中。

**能力要求**：各家 AI API（OpenAI Images、火山 Ark、Google GenAI、各种中转）、HTTP 客户端与错误归一、异步任务调度（轮询、退避、超时、取消）、幂等与崩溃恢复、密钥安全。

## 2. 范围

| 包含 | 不包含 |
|---|---|
| `ctx.generation`：模型目录、ModelSpec、参数校验、估价、路由与故障切换 | 画布节点如何组装任务输入（B4 的 flows） |
| 各 API 格式的 adapter（ModelCaller） | Agent 工具（B6 编写，调用 B3） |
| `ctx.connections`：用户连接（BYOK）、连接池、权重、健康检查；同时为 `ctx.llm` 注册连接 | 设置页 UI（B5，按 B3 的 Remote API 实现） |
| `ctx.genTasks`：持久任务、状态机、提交、轮询、取消、结果下载入库、重启对账、与 `ctx.jobs` 的桥接 | Agent 被唤醒之后的行为（B6） |
| `ctx.usage`：每次调用的用量记录、BYOK 参考费用 | 云端计费（B8） |
| 云端来源的 adapter：`generation-cloud`、`llm-cloud`（按 B8 的 API 规范实现） | 云端网关本身（B8） |
| 模型调用的 HTTP 录制与回放 fixture（供 CI 与端到端测试使用） | |

## 3. 交付的包

| 包 | 角色 | 里程碑 |
|---|---|---|
| `@hua/generation` | 服务定义 + 路由 + ModelRegistry + CallerRegistry | M1 |
| `@hua/model-catalog` | 内置目录 + 远程目录（M4，由 B8 下发）合并 | M1 |
| `@hua/connections` | 连接管理、连接池、`ctx.llm` 动态注册、Remote Controller | M1（单连接）/ M2（连接池） |
| `@hua/generation-openai-images` | adapter | M1 |
| `@hua/generation-volcengine-ark` | adapter（Seedream 图片、Seedance 视频） | M2 |
| `@hua/generation-google-genai` | adapter（Imagen / Gemini 图片、Veo 视频） | M2 |
| `@hua/generation-relay-*` | 中转格式 adapter（按需） | M3 |
| `@hua/generation-cloud`、`@hua/llm-cloud` | 云端来源 adapter | M4 |
| `@hua/gen-tasks` | 持久任务 | M1 / M2 |
| `@hua/usage` | 用量记录 | M2 |
| `@hua/provider-fixtures` | HTTP 录制与回放 | M1 |
| `@hua/provider-callers` | 各厂商 caller 的运行时中立实现，桌面端与云端网关共用（ADR-0010） | M1 起 |

## 4. 架构

```text
genTasks.create(draft, origin, idempotencyKey)
   │  持久化：queued
   ▼
TaskRunner（Host 内的调度器：并发上限、按连接限流）
   │
   ▼
generation.submit(task)
   ├─ ModelRegistry → ModelSpec          模型语义：参数 schema、媒体槽位、能力上限、计费输入、任务模式（同步 / 异步）
   ├─ ConnectionSelector → [连接…]       按来源（BYOK / cloud）、权重、健康状态排序；只在同一来源内故障切换
   └─ CallerRegistry → ModelCaller       (API 格式, 模型) → 构造请求、发送、映射响应、错误归一
   │
   ├─ 同步模型：直接拿到输出
   └─ 异步模型：拿到 providerTaskId → running → 轮询（退避）→ 输出
   ▼
下载输出 → mediaStore.importUrl（B2）→ succeeded → 发出 hua/task/settled
                                                    ├─▶ B4 flows：回写节点版本
                                                    └─▶ ctx.jobs：结算 job → B6 唤醒 Agent
```

## 5. 关键设计

### 5.1 模型的三层结构（移植 mina）

- **ModelSpec**（模型是什么）：`key`（kind / provider / model）、`paramsSchema`（zod）、`capabilities`（输入图片数量、首帧、尾帧、参考图、参考音频、参考视频、输出类型）、`pricingProfile`、`prepareConfig` / `parseConfig` / `getTaskMode` / `getPricingInput` / `collectInputResources`。**ModelSpec 从不发请求**。
- **ModelCaller**（怎么发请求）：一个 (API 格式, 模型) 对应一个 caller；负责 `start`、`poll`、`cancel`，以及把厂商的响应映射为统一的结果。中转站如果完全照搬官方格式，就复用官方 caller；有差异的中转站，写自己的 caller，ModelSpec 不需要变。
- **ConnectionSelector**（走哪条连接）：见 5.3。
- 模型能力上限只定义在 ModelSpec 中，**B7 的编译器读取这里的数据，不在别处重复定义**。

### 5.2 模型目录

- 内置目录随客户端发布（JSON：模型、参数 UI 描述、价格、能力、展示名）；M4 起由 B8 下发远程目录，按版本号合并。
- 新增模型 = 下发目录 + 已有的 caller 支持即可，**不需要发版**；新增 API 格式才需要发版。

### 5.3 连接与 BYOK

```text
connections(id, kind: 'llm' | 'media', source: 'byok' | 'cloud', upstream, format, base_url,
            credential_ref, models_json, weight, enabled, health_json, created_at, updated_at)
```

- **密钥**只存放在 `ctx.credentials`（B1 的钥匙串实现）中，表里只保存 `credential_ref`。
- **来源**：用户为每种能力选择 BYOK 或 cloud；**选定的来源失败时直接报错，绝不切换到另一种来源**（ADR-0006）。
- **连接池**：同一个模型可以有多个连接，按权重分流；连接出错时切换到同一来源内的下一个连接；连续失败时触发熔断，冷却后半开探测。
- **执行绑定不可变**：任务第一次提交时记录 `connection_id`，之后的轮询和取消都使用同一个连接。
- **LLM 连接**：用户在同一个设置页中添加的 LLM 连接，由 `@hua/connections` 在运行时注册为 `ctx.llm` 的 provider（基于 harness 的 `llm-pi-ai`，它已支持 OpenAI 兼容、Anthropic、Google 等协议）。
- **连通性测试**：添加连接时，用最便宜的方式验证（列出模型，或发送一个极小的请求）。

### 5.4 持久任务状态机

```text
queued ──▶ submitting ──▶ running ──▶ downloading ──▶ succeeded
   │           │             │             │
   │           ├──▶ unknown ─┤（提交结果不确定，需要对账）
   └───────────┴─────────────┴─────────────┴──▶ failed | cancelled
```

```text
gen_tasks(id, origin_kind, origin_ref, idempotency_key UNIQUE, model_key, config_json,
          connection_id, submission_token, provider_task_id, status, attempt, error_code, error_detail,
          next_poll_at, deadline_at, cost_estimate_json, usage_json, created_at, updated_at, settled_at)
gen_task_resources(task_id, role: 'input' | 'output', slot, media_id, ordinal)
```

**崩溃安全的提交（移植 mina 的 provider receipt 思路）**：

1. 在网络请求**之前**写入 `submitting` + `submission_token`（如果厂商支持客户端幂等 token，就把它带上）。
2. 收到响应后，在同一个事务中写入 `provider_task_id` 和 `running`。
3. 如果在第 1 步与第 2 步之间崩溃，重启时任务处于 `submitting` 状态：
   - 厂商支持按 token 查询 → 查询后继续；
   - 不支持 → 标记为 `unknown`，**不自动重新提交**（避免重复扣费）。界面上提示用户「这个任务可能已经提交，是否重试」，Agent 会收到同样的说明。
4. 状态迁移全部使用条件更新（`WHERE id = ? AND status = ?`）。

**调度**：
- Host 启动时把所有 `submitting`、`running`、`downloading` 的任务重新纳入调度；
- 轮询使用指数退避（例如 2s → 4s → 8s … 最多 30s），并遵守厂商建议的间隔；每个任务都有总时限（`deadline_at`，按模型配置）；
- 全局并发数和每个连接的并发数都可以配置；
- 取消：调用厂商的 cancel 接口（如果支持）→ `cancelled`；厂商不支持取消时，本地停止轮询，并提示用户厂商侧可能仍会计费。

**输出**：厂商返回的 URL 会过期，**拿到后立即下载**到 mediaStore；下载失败可以重试（`downloading` 状态可以重入），不会重新生成。

### 5.5 与 Agent 的桥接

- `genTasks.attachJob(taskId, agent)`：为 Agent 发起的任务注册一个 `ctx.jobs` job，任务结算时同步结算 job。
- 所有任务结算时都发出 `hua/task/settled { task, origin }` 事件。**Agent 不在内存中时如何唤醒，由 B6 负责**；B3 只保证事件一定会发出（包括重启对账后完成的任务）。

### 5.6 估价与用量

- `estimate(task)`：根据 ModelSpec 的计费输入和目录中的价格计算。BYOK 来源给出参考价（以厂商公开价格为准），cloud 来源给出额度消耗。
- `usage_records(id, task_id | llm_call_ref, connection_id, source, model_key, metric, quantity, cost_ref, latency_ms, outcome, created_at)`：每一次外部调用都记录一条，供用量页、预算（B6）和问题排查使用。LLM 调用的用量通过监听 harness 的 `llm` 相关事件或 token-meter 收集（M2 确定具体方式）。

### 5.7 测试 fixture

- `@hua/provider-fixtures`：录制真实厂商的请求与响应（去掉密钥），在 CI 中通过本地 mock 服务器回放；每个 adapter 都必须附带 fixture。
- 每周运行一次真实 API 冒烟测试（需要密钥，手动或定时触发）。

## 6. 对外接口

```ts
interface GenerationService {
  listModels(filter?: { kind?: 'image' | 'video' | 'audio' }): ModelInfo[]
  spec(key: ModelKey): ModelSpecView                 // 对外只暴露能力、参数 UI 描述，不暴露内部方法
  validate(draft: GenerationTaskDraft): ValidatedTask
  estimate(task: ValidatedTask): CostEstimate
  registerCaller(format: ApiFormat, model: ModelKey | '*', caller: ModelCaller): Disposable
}

interface GenTasks {
  create(input: { draft: GenerationTaskDraft; origin: TaskOrigin; idempotencyKey: string }): GenTask
  get(id: GenTaskId): GenTask | undefined
  list(filter: GenTaskFilter): GenTask[]
  retry(id: GenTaskId, opts?: { confirmUnknown?: boolean }): GenTask
  cancel(id: GenTaskId): Promise<void>
  attachJob(id: GenTaskId, owner: Agent): JobId
  // 事件：hua/task/updated、hua/task/settled
}

interface Connections {
  list(kind?): ConnectionView[]                      // 密钥只返回掩码
  upsert(input: ConnectionInput): ConnectionView
  test(id): Promise<ConnectionTestResult>
  sourceFor(capability: 'llm' | 'image' | 'video' | 'audio'): 'byok' | 'cloud'
}
```

| 依赖 | 来自 |
|---|---|
| `ctx.mediaStore`（下载入库、输入文件路径） | B2 |
| `ctx.credentials` | B1 |
| `contracts`（任务状态、错误码约定） | B0 |
| 云端网关 API 规范 | B8（M4） |

## 7. mina 可移植资产

| mina 位置 | 行数 | 处理 |
|---|---|---|
| `apps/api/src/modules/tasks/models` | 1,866 | ModelSpec 与各模型的 spec：**直接移植** |
| `apps/api/src/modules/tasks/api-formats` | 2,744 | 各格式的 caller 与 client：**直接移植**，把凭据解析改为 `ctx.credentials` |
| `apps/api/src/modules/tasks/routing` | 431 | ProviderRouter、ChannelSelector：移植，平台渠道部分改为本地连接池 |
| `apps/api/src/modules/tasks`（lifecycle、provider-receipt、retry、output 等） | 约 4,000 | 状态机与崩溃恢复：移植思路，去掉 PG 的 `SKIP LOCKED` 与多副本租约 |
| `apps/api/src/modules/ai-credentials`、`ai-routing`、`ai-upstreams` | 3,374 + 2,324 + 141 | 连接、渠道池、权重、故障切换：移植 |
| `packages/contracts/src/modules/tasks` | — | 参数 schema、目录 schema：随 B0 的 contracts 一起移植 |
| `docs/design/ai-upstreams`、`ai-channel-pool`、`byok-credentials`、`adding-a-new-model.md` | — | 设计依据 |

## 8. 分阶段交付

| 里程碑 | 交付 |
|---|---|
| M0 | 模块规格；熟悉 mina tasks 与 api-formats |
| M1 | generation（ModelSpec、目录、单连接）+ OpenAI Images adapter + genTasks（图片同步任务、持久化、重启恢复、job 桥接）+ fixture 机制 |
| M2 | 火山 Ark、Google GenAI adapter（含视频异步任务）；连接池与故障切换；`unknown` 状态处理；用量记录；LLM 连接注册；设置页的 Remote API |
| M3 | 中转格式；远程目录合并 |
| M4 | 云端来源 adapter（生成与 LLM） |

## 9. 验收标准

- 在提交过程中的任意时刻杀死进程，重启后：不会重复提交，不会丢失结果；`unknown` 状态能被正确识别；
- 视频任务在应用关闭期间完成，重新打开后 10 秒内下载完成并回写；
- 连接失败时，在同一来源内切换；**BYOK 永远不会切换到 cloud**（有测试）；
- 每个 adapter 都有 fixture 回放测试；新增一个已支持格式的模型，只需要修改目录；
- 密钥不出现在日志、任务记录和 Renderer 中。

## 10. 风险

| 风险 | 应对 |
|---|---|
| 厂商 API 变化或限流 | adapter 隔离；熔断与退避；每周真实 API 冒烟测试 |
| 厂商不支持幂等，提交结果不确定 | `unknown` 状态 + 人工确认，不自动重试 |
| LLM 用量收集依赖 harness 内部事件 | M2 初期确认 harness 提供的观测点（token-meter、`llm/stream`） |
