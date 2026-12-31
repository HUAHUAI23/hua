# 模块规格：TSK 持久生成任务

- 负责人：E2-codex
- 评审人：B0-claude、E1-codex、E4-codex
- 状态：评审中
- 里程碑：M1
- 相关：B3、ADR-0005、ADR-0006、ADR-0007、ADR-0012、TSK-1、TSK-2

## 1. 职责与边界

TSK 持久化生成任务，调度提交、轮询、取消和结果下载，把下载结果写入 B2 的 `ctx.mediaStore`，并桥接 harness 的 `ctx.jobs`。任务状态完整保存在 `hua.db`，Host 重启后不依赖内存 Promise 恢复。

TSK 不定义模型参数和厂商 HTTP 格式，不保存 BYOK 密钥，不直接操作画布或 Agent Session。模型校验与路由由 GEN 完成，节点回写由 B4 通过任务事件完成，Agent 唤醒由 B6 消费事件完成。

## 2. 包与角色

| 包 | 角色 | ctx 键 |
|---|---|---|
| `@hua/gen-tasks` | 服务定义、状态机、调度器、恢复 | `genTasks` |
| `@hua/generation` | 模型校验和 caller 路由 | `generation` |
| `@hua/provider-callers` | 厂商 start、poll、cancel | 无 |
| `@hua/db` | 事务、迁移、条件更新 | `huaDb` |
| `@hua/media-store` | 结果下载入库 | `mediaStore` |
| harness `dsh-jobs` | Agent job 通知 | `jobs` |

## 3. 服务接口

```ts
interface GenTasks {
  create(input: {
    draft: GenerationTaskDraft
    origin: TaskOrigin
    idempotencyKey: string
    upstreamTaskIds?: readonly GenTaskId[]
  }): GenTask
  get(id: GenTaskId): GenTask | undefined
  list(filter: GenTaskFilter): readonly GenTask[]
  retry(id: GenTaskId, options?: { confirmUnknown?: boolean }): GenTask
  cancel(id: GenTaskId): Promise<void>
  attachJob(id: GenTaskId, owner: Agent): JobId
}
```

`create` 在同一写事务内完成幂等键查找、GEN 校验结果写入和 `queued` 任务插入。相同 `idempotencyKey` 返回原任务，不重复估价或提交。UI 使用客户端 UUID，Agent 使用 `<sessionId>:<callId>`。

## 4. 数据

迁移由 `@hua/gen-tasks` 注册，版本从 1 递增。所有时间为 UTC Unix 毫秒整数，任务表不属于云空间可备份表，结果媒体和必要的业务引用由 B2 另行登记。

```text
gen_tasks(
  id TEXT PRIMARY KEY,
  origin_kind TEXT NOT NULL,
  origin_ref TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  retry_calls_json TEXT NOT NULL DEFAULT '[]',
  upstream_task_ids_json TEXT NOT NULL DEFAULT '[]',
  model_key TEXT NOT NULL,
  config_json TEXT NOT NULL,
  connection_source TEXT NOT NULL,
  connection_id TEXT,
  selected_service_id TEXT,
  submission_token TEXT,
  submission_blocked INTEGER NOT NULL DEFAULT 0 CHECK (submission_blocked IN (0, 1)),
  provider_task_id TEXT,
  provider_result_json TEXT,
  status TEXT NOT NULL,
  status_version INTEGER NOT NULL DEFAULT 1 CHECK (status_version > 0),
  attempt INTEGER NOT NULL,
  error_code TEXT,
  error_detail TEXT,
  next_poll_at INTEGER,
  deadline_at INTEGER NOT NULL,
  cost_estimate_json TEXT NOT NULL,
  usage_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  settled_at INTEGER
)

gen_task_resources(
  task_id TEXT NOT NULL,
  role TEXT NOT NULL,
  slot TEXT NOT NULL,
  media_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  PRIMARY KEY(task_id, role, slot, ordinal)
)

gen_task_deliveries(
  task_id TEXT NOT NULL,
  status_version INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'delivering', 'delivered', 'unknown')),
  lease_owner TEXT,
  lease_until INTEGER,
  delivered_at INTEGER,
  PRIMARY KEY(task_id, status_version)
)
```

`selected_service_id` 是创建任务时确认的服务 ID，参与助手审批摘要，同一幂等键不能改选服务。排队、素材备案、提交和重试均只允许该服务，失效或拒绝时停止，由用户重新确认。留空时沿用自动选线。

`config_json` 只保存通过 GEN 校验的配置，不保存密钥。`connection_id` 在第一次接受提交的连接上固定，poll 和 cancel 不重新选择连接。结果资源写入 `gen_task_resources` 后再发出 settled 事件。

`provider_result_json` 保存可恢复的下载来源：URL 列表、URL 的 `expires_at`、每项期望的 MIME 与可选字节数。厂商返回同步 base64 数据时，先写入 B2 临时文件，再在同一事务保存临时文件引用与下载元数据，base64 正文不能写入 SQLite。成功写入 `gen_task_resources` 后清除结果地址与临时文件引用。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/task/cancel-requested` | 收到取消请求，厂商回执仍可能到达 | 任务快照 | FLW 下游调度 |
| `hua/task/updated` | 每次成功状态迁移 | task id、旧状态、新状态、attempt、status_version | UI、任务列表 |
| `hua/task/settled` | succeeded、failed、cancelled 或 unknown 状态提交后 | task 摘要、origin、结果媒体 id、错误码、status_version | B4、B6、用量 |
| `hua/task/recovered` | 启动重新纳入调度 | task id、恢复状态 | 诊断 |

事件只包含任务摘要和媒体 id，不包含密钥、完整提示词或厂商原始响应。`settled` 必须在事务提交后发出，避免消费者看到未提交的资源。任务表与投递收据是通知的持久事实来源，`settled` 和 harness jobs 事件只负责即时唤醒。

## 6. 状态与提交回执

| 旧状态 | 触发 | 新状态 | 条件与同事务操作 |
|---|---|---|---|
| `queued` | 调度器取得提交权 | `submitting` | 条件更新 `WHERE status = 'queued'`，写入新的 `submission_token`、attempt 与连接绑定 |
| `queued` | 用户取消 | `cancelled` | 条件更新当前状态；提交请求尚未开始 |
| `submitting` | 异步 caller 接受请求 | `running` | 响应中的 provider task id 与当前 submission token 在事务内匹配 |
| `submitting` | 同步 caller 返回结果 | `downloading` | 在事务内以当前 submission token 匹配，保存 provider result 地址或临时文件引用 |
| `submitting` | 请求结果不确定且无法按 token 对账 | `unknown` | 保留 submission token 和连接绑定，不自动重新提交 |
| `submitting` | caller 返回永久错误 | `failed` | 条件更新当前状态并记录 GEN 的 `HUA_GEN_*` 错误 |
| `submitting` | 用户取消且请求尚未发出或已明确拒收 | `cancelled` | 已发出的请求先核对回执，`submission_blocked = 1` 时禁止改走备用连接 |
| `running` | caller 报告任务完成 | `downloading` | 在同一事务持久化 provider result 地址、过期时间和预期媒体信息 |
| `running` | caller 返回永久错误 | `failed` | 条件更新当前状态并保留 GEN 的 `HUA_GEN_*` 错误码 |
| `running` | 达到 deadline | `failed` | 条件更新当前状态并记录 `HUA_TASK_DEADLINE_EXCEEDED` |
| `running` | 用户取消 | `cancelled` | 调用 caller cancel（若支持），然后停止本地轮询；厂商仍可能计费 |
| `downloading` | 所有结果导入 B2 并登记资源 | `succeeded` | 事务内写入资源和终态；同一事务增加 `status_version` 并创建投递收据 |
| `downloading` | 下载重试耗尽或结果地址过期 | `failed` | 记录稳定任务错误；不得重新调用生成接口 |
| `downloading` | 用户取消 | `cancelled` | 停止下载并清理未提交的临时文件 |
| `failed` | 用户显式 retry | `queued` | 助手重试在入队事务中将会话和调用 ID 写入 `retry_calls_json`。选线失败不增加 attempt，重放已受理的调用不再审批或入队 |
| `queued`、`submitting`、`running`、`downloading` | 从数据库备份恢复后首次启动 | `unknown` | 保留已有提交键、连接绑定和厂商回执，禁止自动调度 |
| `unknown` | 用户显式 `retry({ confirmUnknown: true })` | `queued` | 用户确认可能重复收费后创建新的 submission token |

`succeeded`、`cancelled` 没有出边。`unknown` 不是任务终态，而是外部提交结果需要人确认的状态。它触发 `settled` 通知是为了报告“结果未决”，B6 收到后不得将它当作失败或完成，且不得据此自动重提。

每次迁移都在同一事务中令 `status_version = status_version + 1`，并用旧状态条件更新。`hua/task/updated` 携带提交后的版本。迁移到 `succeeded`、`failed`、`cancelled` 或 `unknown` 时，在同一事务插入主键为 `(task_id, status_version)` 的 `gen_task_deliveries` 行，初始 `state = 'pending'`。投递前通过条件更新领取租约（`pending` → `delivering`），flush 确认后置为 `delivered`。flush 未确认表示投递结果未知，必须置为 `unknown`；Host 下次启动时先扫描 Session 日志中的通知键，已存在则置为 `delivered`，否则重投。Host 启动后和 `ctx.genTasks` 订阅建立后都扫描 `state != 'delivered'` 的收据，并把发往同一 Session 的通知合并为一条消息。

通知幂等键不进入消息正文。B6 在 harness `MessageSourceMap` 上声明 `'hua-task-notice': { kind: 'hua-task-notice'; notices: readonly { taskId: GenTaskId; statusVersion: number }[] }`。该 `source` 随消息持久化但不进入模型输入，去重时扫描 Session 日志并按 `source.kind` 匹配。未知 `source.kind` 保持可读且不影响其他消息；B6 增加未知 kind 的读取兼容测试。消息正文只包含模型需要的结果、状态和产物位置。Agent 唤醒使用 B6 的 `resolveAgent()`，在线时由 `inject` 投递给运行中的 Agent，空闲时用 `followup` 唤醒；`session-auto-resume` 保持可选。

有媒体输入的真人视频任务在 queued 阶段先[准备素材](MRV.md)。草稿中的 realPersonMode 与媒体输入共同参与审批，准备期间可取消和重启。全部引用就绪后才选取同一空间内的连接。付费请求发出前重新核对停止标记、连接与素材权限。终态事务释放备案占用。

创建任务或显式重试生成时，`deadline_at` 记录排队截止时间。需要真人备案的任务使用 `preparationDeadlineMs`（默认 30 分钟），其余任务使用 `defaultDeadlineMs`（默认 15 分钟）。重启等待插件和适配器注册仍受原排队期限限制。未发送就退回 queued 时恢复原排队截止时间。认领事务再次检查是否到期。只需备案、无需中转参考视频的任务从认领时起计算完整的生成期限。

自带密钥的参考视频在认领提交后开始中转，无论是否需要真人备案。中转单独使用 `preparationDeadlineMs`，多个视频依次上传和换连接重传共用本次中转期限。每个文件还受 [中转上传时限](../../packages/generation/media-review/README.md) 限制。排队或中转总期限已到时，任务以 `HUA_TASK_DEADLINE_EXCEEDED` 结束，释放预留，停止付费派发。

全部视频上传后，任务服务在付费提交前再次核对中转期限，按 `submitting` 状态、版本和 `submission_token` 将 `deadline_at` 更新为当前时间加 `defaultDeadlineMs`，并替换超时定时器。更新失败不提交。只有确认未受理、换线并完成重传后，才为下一次提交重新计时。重启核对回执和恢复轮询均沿用已保存的截止时间。

提交前在 `BEGIN IMMEDIATE` 事务中使用条件更新把任务从 `queued` 变为 `submitting`，写入随机 `submission_token`、attempt 和连接绑定。事务提交后才发 HTTP 请求。厂商支持幂等 token 时把 token 作为请求字段。

收到异步响应后，在一个写事务中以 `WHERE id = ? AND status = 'submitting' AND submission_token = ?` 写入 `provider_task_id` 并迁移到 `running`。同步响应不进入 `running`，而是在相同条件下持久化结果资料并直接迁移到 `downloading`。响应已经成功但本地更新影响 0 行时，重新读取任务，禁止覆盖其他执行者的结果。

请求抛出网络错误或进程在两步之间退出时，重启对 `submitting` 任务执行厂商 token 查询。厂商支持查询时继续现有任务；不支持时迁移到 `unknown`，不自动再次提交。用户显式 `retry({ confirmUnknown: true })` 才能生成新的 submissionToken。

所有迁移都使用旧状态条件。状态机不允许从 `succeeded` 再次提交或从 `unknown` 静默重试。`attempt` 与每次外部调用的 usage 记录在写事务中保持一致。

首次派发、后继派发、换线及付费重试均在提交前检查 `submission_blocked`，通过 `upstream_task_ids_json` 递归核对上游任务。按运行停止时标记该运行的所有已有成员。按任务停止时，即使厂商取消未确认或任务已成功，停止标记仍然有效。未提交项释放预留，已发出的请求继续按回执结算。停止后不再允许原任务付费重试，包括显式确认的未知结果。重试下载沿用原回执。

## 7. 失败与恢复

| 场景 | 稳定错误码 | 恢复 |
|---|---|---|
| 参数或连接配置错误 | `HUA_GEN_INVALID_CONFIG`、`HUA_GEN_CONNECTION_MISSING` | GEN 原样保留错误码，任务进入 failed，用户修正后显式 retry |
| 提交结果不确定 | `HUA_TASK_SUBMISSION_UNKNOWN` | 停止自动提交，等待对账或用户确认 |
| 轮询超时 | `HUA_TASK_DEADLINE_EXCEEDED` | 取消轮询并 failed，保留 provider id |
| 下载中断 | `HUA_TASK_DOWNLOAD_FAILED` | 在 downloading 重试下载，不重新生成 |
| BYOK 结果地址过期，或云端网关确认对象已到期 | `HUA_TASK_RESULT_EXPIRED` | 停止下载并 failed；用户可显式 retry，retry 会重新生成并可能再次收费 |
| 用户取消 | `HUA_TASK_CANCELLED` | 调用 caller cancel，随后迁移 cancelled |
| 从备份恢复（PLT-PKG §3.5） | `HUA_TASK_SUBMISSION_UNKNOWN` | 启动扫描在同一事务中消费 TSK 自己的恢复标记、更新未结束的生成任务及当前尝试、释放输入引用并写入 Agent 投递收据。任一步失败则回滚并停止调度。已结束或已为 unknown 的任务保持原状。尚未创建任务的流程成员由 [FLW](FLW.md#8-失败与恢复) 独立处理 |
| Host 普通重启 | 无 | queued、submitting、running、downloading 由启动对账重新调度 |

轮询和并发由 `@hua/gen-tasks` 的 `Config` 提供，默认 `globalConcurrency = 4`、`perConnectionConcurrency = 2`、`pollBackoffMs = [2000, 4000, 8000, 16000, 30000]`、`defaultDeadlineMs = 900000`、`downloadRetryLimit = 3`。轮询服从 caller 的更长建议间隔，且每个任务有 `deadline_at`。下载使用 B2 的临时文件和 sha256 校验，入库成功后才把任务迁移到 succeeded。下载重试复用持久化的 provider result。云端任务按网关 ID 免费重查快照，换取新地址，已入库的槽位不再下载。BYOK 的 URL 过期后不能从它继续下载，只能报 `HUA_TASK_RESULT_EXPIRED`，用户显式 retry 才会重新生成。

## 8. 给模型的工具

TSK 不直接注册工具。E4 的 `generate_image` 和 `generate_video` 调用 `create`，返回 task id、状态、估价和可读摘要。模型通过任务读取工具查询进度，不能观察 submissionToken、连接 id 或密钥。

## 9. 给人的 UI

任务列表显示模型、状态、创建时间、进度、错误摘要和结果媒体。`unknown` 显示“厂商可能已接受任务，确认后才会重试”，并要求用户明确确认。UI 不能提供静默切换来源的选项。

## 10. 性能预算

- 创建任务的本地事务目标 p95 小于 30 ms，不包含网络。
- Host 启动对账在 1,000 个未结算任务时目标小于 2 秒，不下载媒体。
- 单个任务状态事件从事务提交到消费者可见目标小于 100 ms。

## 11. 测试计划

- 状态机单元测试覆盖每条合法迁移和非法旧状态条件更新。
- 幂等测试并发调用同一 key，只保留一个任务和一个提交意图。
- 崩溃恢复集成测试在提交前、HTTP 返回后和结果写入前终止 Host，验证不重复提交、不丢结果，未知结果进入 unknown。
- 使用录制回放 fixture 测试 OpenAI Images 的同步结果、HTTP 错误、过期 URL 和下载重试。
- 从备份恢复测试覆盖四种未结束的生成任务，验证厂商零提交、不查询回执、不轮询、不下载，投递失败回滚后仍须用户确认才能重试。
- 重启测试从真实 SQLite 恢复 submitting、running、downloading，验证连接绑定保持不变。
- `ctx.jobs` 契约测试覆盖 Agent 在线、Session 恢复和 Agent 不在线时的 settled 事件。
- 投递收据测试覆盖终态迁移时原子插入、租约竞争、过期租约恢复、重复通知幂等和投递结果未知后的恢复。

## 12. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---:|---|
| TSK-1 表、状态机、提交、下载和 jobs 桥接 | 4 人日 | GEN-1、MED-1、F7b |
| TSK-2 启动对账和图片任务恢复通知 | 2 人日 | TSK-1、S5 接口 |
| TSK-3 视频轮询、取消和断点下载 | 3 人日 | GEN-ARK、MED-2 |

## 13. 未决问题

- 厂商 token 查询接口的统一能力和最长对账窗口由各 adapter 在 GEN-OAI、GEN-ARK 中声明。
- `ctx.jobs` 恢复 Session 的具体 API 由 B6 的 S5 规格冻结，TSK 只依赖抽象 job bridge。
- 下载断点续传与媒体临时文件的持久化目录由 B2 MED-1 规格冻结。
