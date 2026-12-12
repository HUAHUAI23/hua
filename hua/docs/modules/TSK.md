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
  model_key TEXT NOT NULL,
  config_json TEXT NOT NULL,
  connection_source TEXT NOT NULL,
  connection_id TEXT,
  submission_token TEXT,
  provider_task_id TEXT,
  status TEXT NOT NULL,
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
```

`config_json` 只保存通过 GEN 校验的配置，不保存密钥。`connection_id` 在第一次接受提交的连接上固定，poll 和 cancel 不重新选择连接。结果资源写入 `gen_task_resources` 后再发出 settled 事件。

## 5. 事件

| 事件 | 时机 | 载荷 | 消费者 |
|---|---|---|---|
| `hua/task/updated` | 每次成功状态迁移 | task id、旧状态、新状态、attempt | UI、任务列表 |
| `hua/task/settled` | succeeded、failed、cancelled 或 unknown | task 摘要、origin、结果媒体 id、错误码 | B4、B6、用量 |
| `hua/task/recovered` | 启动重新纳入调度 | task id、恢复状态 | 诊断 |

事件只包含任务摘要和媒体 id，不包含密钥、完整提示词或厂商原始响应。`settled` 必须在事务提交后发出，避免消费者看到未提交的资源。

## 6. 状态与提交回执

```text
queued -> submitting -> running -> downloading -> succeeded
   |          |             |             |
   +----------+-------------+-------------+--> failed
              +----------------------------- -> cancelled
submitting -> unknown
```

提交前在 `BEGIN IMMEDIATE` 事务中使用条件更新把任务从 `queued` 变为 `submitting`，写入随机 `submission_token`、attempt 和连接绑定。事务提交后才发 HTTP 请求。厂商支持幂等 token 时把 token 作为请求字段。

收到响应后，在一个写事务中以 `WHERE id = ? AND status = 'submitting' AND submission_token = ?` 写入 `provider_task_id` 并迁移到 `running`。响应已经成功但本地更新影响 0 行时，重新读取任务，禁止覆盖其他执行者的结果。

请求抛出网络错误或进程在两步之间退出时，重启对 `submitting` 任务执行厂商 token 查询。厂商支持查询时继续现有任务；不支持时迁移到 `unknown`，不自动再次提交。用户显式 `retry({ confirmUnknown: true })` 才能生成新的 submissionToken。

所有迁移都使用旧状态条件。状态机不允许从 `succeeded` 再次提交或从 `unknown` 静默重试。`attempt` 与每次外部调用的 usage 记录在写事务中保持一致。

## 7. 失败与恢复

| 场景 | 稳定错误码 | 恢复 |
|---|---|---|
| 参数或连接配置错误 | `HUA_GEN_INVALID_CONFIG`、`HUA_GEN_CONNECTION_MISSING` | 任务进入 failed，用户修正后显式 retry |
| 提交结果不确定 | `HUA_GEN_SUBMISSION_UNKNOWN` | 停止自动提交，等待对账或用户确认 |
| 轮询超时 | `HUA_GEN_DEADLINE_EXCEEDED` | 取消轮询并 failed，保留 provider id |
| 下载中断 | `HUA_GEN_DOWNLOAD_FAILED` | 在 downloading 重试下载，不重新生成 |
| 用户取消 | `HUA_GEN_CANCELLED` | 调用 caller cancel，随后迁移 cancelled |
| Host 重启 | 无 | queued、submitting、running、downloading 由启动对账重新调度 |

轮询采用 2、4、8 秒指数退避，最大 30 秒，且服从 caller 的建议间隔。每个任务有 `deadline_at`。下载使用 B2 的临时文件和 sha256 校验，入库成功后才把任务迁移到 succeeded。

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
- 重启测试从真实 SQLite 恢复 submitting、running、downloading，验证连接绑定保持不变。
- `ctx.jobs` 契约测试覆盖 Agent 在线、Session 恢复和 Agent 不在线时的 settled 事件。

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
