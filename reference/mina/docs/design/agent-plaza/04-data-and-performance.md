# 04 — 数据、留存与性能

## 1. 表

四张新表，一张索引表。产物本身（文档、资产、画布、任务、媒体）全部在现有表里，
Agent 不存第二份。

### `agent_sessions`

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | text PK | |
| `account_id` / `user_id` | text FK | 归属与操作者 |
| `thread_id` | text FK unique, on delete cascade | `chat_threads(purpose='agent_session')` |
| `agent_key` / `agent_version` | text / int | 哪个 Agent、会话当前跟随的版本 |
| `status` | text | `idle` `running` `waiting_jobs` `waiting_user` `paused` `failed` |
| `autonomy` | text | `auto` `checkpoint` `step` |
| `granted` | jsonb | 本会话内「不再询问」的能力名单 |
| `budget_credits` / `spent_credits` / `reserved_credits` | numeric | 预算信封 |
| `model` | text null | 编排模型；空 = 平台默认 |
| `workspaces` | jsonb | 按能力包 key 存各自的工作区引用与上一回合的事实指纹；**内容对内核不透明**，由能力包读写（`production` 包存的是项目、剧集、画布与线程的 id） |
| `brief` | jsonb | 需求摘要，≤ 8 KB |
| `plan` | jsonb | 待办清单，≤ 4 KB |
| `summary` / `summary_through_seq` | text / int | 滚动压缩摘要及其覆盖到的条目 |
| `next_seq` / `wake_seq` / `revision` | int | 条目序号分配、唤醒去重、乐观并发 |
| `check_at` | timestamptz null | 调度器下次对账时间（仅 `waiting_jobs`） |
| `parent_session_id` | text null | 预留：子会话 |
| `last_activity_at` / `deleted_at` / 时间戳 | | |

索引：`(account_id, deleted_at, last_activity_at desc, id)`（列表与广场的最近
会话，游标分页）；`(check_at) where status = 'waiting_jobs'`（对账认领）；
`(parent_session_id)`。

标题、置顶、未读沿用线程与自由对话已有的做法（标题在 `chat_threads`）。

### `agent_session_items`

| 列 | 说明 |
|---|---|
| `session_id` + `seq` | PK |
| `account_id` | 租户列 |
| `kind` | `user` `assistant` `tool_result` `notice` `summary` |
| `run_id` | 产生它的 chat run（可空） |
| `call_id` | 工具调用 id（`tool_result`） |
| `payload` | jsonb；写入时强制尺寸上限（文本 20 KB，工具 `data` 4 KB） |
| `token_estimate` | int，写入时算好 |
| `folded` | bool，已被摘要覆盖 |
| `created_at` | |

唯一索引 `(session_id, call_id) where kind = 'tool_result'` —— 幂等的落点。

### `agent_session_jobs` 与 `agent_job_targets`

| `agent_session_jobs` 列 | 说明 |
|---|---|
| `id` PK、`session_id`、`account_id`、`call_id`（与 session 唯一） | |
| `tool` | 能力名 |
| `status` | `running` `succeeded` `partial` `failed` `cancelled` |
| `target` | jsonb：目标种类与标识 |
| `estimate_credits` | 预留额 |
| `result` | jsonb ≤ 4 KB：结束时读到的摘要 |
| `deadline_at`、`started_at`、`settled_at`、`notified_seq` | |

`agent_job_targets (kind, ref_id) PK → job_id, session_id`：事件到作业的 O(1) 映射；
作业结束即删除对应行，这张表只有在途的量。

索引：`agent_session_jobs (session_id, status)`。

### `agent_session_gates`

| 列 | 说明 |
|---|---|
| `id` PK、`session_id`、`account_id` | |
| `kind` | `approval` `review` `question` |
| `status` | `open` `approved` `rejected` `answered` `superseded` |
| `tool` / `call_id` / `args` | 批准闸门保存的确切调用 |
| `payload` | jsonb：估价、涉及项、产物引用、问题与选项 |
| `resolution` | jsonb：决定、理由、答案、用户是否手改过产物 |
| `message_id` | 呈现它的那条消息 |
| `created_at`、`resolved_at`、`resolved_by_user_id` | |

索引：`(session_id) where status = 'open'`。产物被新版本取代时旧的审阅闸门
标为 `superseded`。

### 对现有表的改动

- `chat_threads.purpose` 增加取值 `agent_session`；
- `chat_run_steps.kind` 增加 `tool`；
- 消息 part 增加**一种通用的引用** `{ type: 'ref', namespace, kind, id, version? }`。
  闸门卡、进度卡、产物卡、事件行都是它（`namespace: 'agent'`，`kind` 分别为
  `gate` / `job` / `artifact` / `notice`）；chat 不解释其含义，前端按 `namespace`
  查渲染器。**part 只存引用，不存内容**；
- `projects.listed`（默认 true）；
- 新表 `media_compositions`（成片合成，不经过任务系统）；
- 路由能力账本的 `tool_calling` 标记：已实施；未知时使用动作信封，只有持久化的正向探测结果才启用原生工具调用。

按项目当前阶段（数据可丢弃），结构变更直接出；canary 环境走一个可重复执行的
`db:upgrade:agent-plaza`，先在一次性库上演练。

## 2. 体量估算

一次典型的短片会话（8 个镜头）：

| 项 | 数量 | 单条 | 合计 |
|---|---|---|---|
| 条目（用户 / 助手 / 结果 / 通知） | 60–120 | 0.3–2 KB | ~100 KB |
| 作业 | 8–12 | ~1 KB | ~10 KB |
| 闸门 | 3–8 | ~1 KB | ~5 KB |
| chat 消息与 part | 30–50 | 引用为主 | ~40 KB |
| 运行步骤 | 100–200 | 0.3 KB | ~50 KB |
| 模型调用追踪（请求全文） | 20–40 | 10–40 KB | **~0.5–1.5 MB** |

存储的大头是模型调用的请求副本——它已经在现有留存策略的管理之下（`callRequests`
90 天、诊断 7 / 30 天）。媒体走对象存储与存储额度，不在此列。

## 3. 留存

| 数据 | 性质 | 策略 |
|---|---|---|
| 用户消息、助手发言、闸门记录（决定与理由）、作业结果摘要 | 用户可见的历史 | 随会话保留；会话删除后经撤销窗口彻底清除 |
| 产物（文档及其修订、资产、画布、任务、媒体） | 业务数据 | 各自现有的规则（文档历史、存储回收站、存储额度） |
| 已折叠的 `tool_result` 的 `data`、已折叠的 `notice` | 过程数据 | 新留存类别 `agentProcess`（默认 30 天）：`folded = true` 且早于期限的条目清空 `payload`，保留行与 `kind`（时间线仍连续） |
| 运行步骤 `chat_run_steps`（Agent 线程） | 过程数据 | 同一类别：会话空闲超过期限后，旧运行的步骤删除，对话保留文字与卡片。**注意：`chat_run_steps` 目前没有任何清理，只随线程删除；这里先只覆盖 Agent 线程，是否推广到其他线程另议** |
| 模型调用请求副本与诊断 | 过程数据 | 现有类别，原样生效（它们按 chat run 关联，Agent 的运行就是 chat run） |
| `agent_job_targets` | 在途索引 | 作业结束即删 |

清理的安全条件：只清「摘要已覆盖」的条目——上下文装配已经不再读它们，清掉不改变
任何后续推理。沿用现有清理的做法：按游标有界扫描、每类别保存点、事务内持锁、
审计行。

## 4. 流量

应用出口按字节计费，下面每一条都对应开发规范里已有的规则。

- **列表与概览不带正文。** 会话列表、广场的最近会话只有标题、状态、进度计数、
  时间；工作区概览只有版本与计数。
- **产物按 id + 版本取，客户端按版本缓存。** 文案 v3 取过一次就不再取；事件只
  通知「文案到了 v4」。
- **事件只带标识。** 线程 WebSocket 上新增的事件（会话状态、作业进度、闸门开合、
  产物变更）都是 id、版本、计数；助手文字的流式增量沿用现有的增量事件。
- **进度不轮询。** 作业进度来自现有的任务 / 工作流事件在服务端聚合后的节流推送
  （同一作业每秒至多一条）；轮询只在 socket 断开时兜底，socket 打开时放宽。
- **媒体走稳定内容端点 + 私有缓存**，成片下载同样；服务端拉取输入走对象存储
  内网端点。
- **对话历史分页**，沿用线程消息的游标分页；长会话首屏只取最近一窗。

## 5. 性能

API 主线程（数据库客户端路径）是已知的瓶颈，所以按**每步语句数**设计：

| 路径 | 语句预算 |
|---|---|
| 装配上下文 | 3：会话行、未折叠条目（一次范围读）、工作区概览（一个聚合读，内部固定数量的子查询） |
| 一次工具分发（instant） | 2：幂等检查并写结果（一条 upsert）、会话行更新（批内合并为一次） |
| 一次工具分发（job） | +2：作业行与目标索引（一个事务） |
| 回合结束 | 在 chat 的完成事务里多 2 条：助手条目、会话行 |
| 事件 → 唤醒 | 3：查目标索引、更新作业、条件更新会话行（成功才排运行） |

- chat run 自身的开销是现成的（此前压测调优到每轮 65–82 条语句）；一个 Agent
  回合由 1–3 个 run 组成，量级与用户手动点几次阶段按钮相当。
- 工作区概览带一个进程内短缓存（按工作区，1–2 秒），同一个 run 里的多步共用。
- manifest、系统提示词、工具 schema 在进程启动时编译一次。
- 没有新的常驻连接：会话页复用线程 WebSocket；广场的最近会话复用账户级事件
  通道的做法（一个标签页一条）。

## 6. 并发与公平

| 层 | 限制 | 说明 |
|---|---|---|
| 每进程 | 现有的 chat 运行上限 | Agent 的推理段就是 chat run，自动受控 |
| 每账户 | 同时推进的 Agent 会话数（默认 2，运行调优里可改） | 在认领时用 SQL 判断，超出的留在队列，有空位时唤醒；等待用户或等待作业的会话不占名额 |
| 每会话 | 一个 run 的步数、一个回合的步数、在途作业数（默认 6） | 02 §3 |
| 生成任务 | 现有的任务并发、渠道池与平台准入 | Agent 发起的任务与手动发起的任务排同一个队 |
| 合成 | 进程级槽位（默认 1） | 03 §4.3 |

多副本：没有任何状态在进程内存里是权威的。认领用 `SKIP LOCKED`，唤醒用条件更新，
事件经现有的 Redis 桥扇出；没有 Redis 的单副本部署退回进程内总线，行为相同。

## 7. 成本

一次成片的费用构成，从大到小：视频生成 ≫ 图像生成 > 各条链的模型调用 > 编排者
的模型调用。编排者便宜是设计出来的：

- 它不读正文（02 §7），一步的输入通常在几千 token；
- 前缀稳定，可缓存的部分占绝大多数；
- 合并唤醒把「等 8 个视频」变成 1–2 次推理而不是 8 次；
- 步数预算挡住空转。

用户能看到的：每个批准闸门上的预估，会话页头的「已花费 / 预算」，以及账单里按
会话可追溯的明细（任务与模型调用的账目本来就能追到 run 与任务，这里只多一个
按会话的聚合视图）。
