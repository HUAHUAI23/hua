# 05 — 性能与多租户

> 背景：chat 并发 PoC（2026-10）表明瓶颈是 API 主线程上的数据库客户端开销，
> 不是 Postgres，也不是模型流；单轮 SQL 条数是首要指标。自由对话的设计目标是
> **在普通对话的基础上，每轮新增不超过 4 条语句**，并且与对话长度、线程数、
> 产出物数量无关。

## 1. 目标

| 指标 | 目标 |
|---|---|
| 单轮新增 SQL（相对 `conversation.general`） | ≤ 4 |
| 上下文装配数据库耗时（1000 条消息、10 个线程的对话） | p95 < 20ms |
| 会话列表首页（账户有 1 万个对话） | p95 < 50ms，索引扫描 |
| 打开对话首屏 | 1 次 HTTP、4 条并行查询 |
| 流式期间每 token 数据库写 | 0（沿用 LiveChatStream 合并 + 完成落库） |
| 单账户并发生成 | 默认 3，超出排队，不报错 |

## 2. 热路径与索引

### 2.1 会话列表

```sql
select t.id, t.title, t.model, t.last_message_at, c.pinned_at, c.last_read_at, …
from chat_threads t join free_chat_conversations c on c.thread_id = t.id
where t.account_id = $1 and t.purpose = 'free_chat' and t.status = 'active'
  and (t.last_message_at, t.id) < ($cursorAt, $cursorId)
order by t.last_message_at desc, t.id desc limit 30
```

走 `chat_threads_free_chat_recent_idx`（部分索引，只含自由对话），旁表按主键连接。
置顶项单独一条走 `free_chat_conversations_pinned_idx`（每账户置顶 ≤ 20）。
`running` 来自 `chat_assistant_runs_thread_status_idx` 的 `exists`，只对本页 30 行求值。

### 2.2 发送

现有 `createMessageWithAssistantRun` 事务内追加：

- 写 `lane_id / preview / token_estimate`（同一条 INSERT，0 条新语句）；
- `update free_chat_lanes set last_message_at`（+1）；
- 引用校验：`select id, revision from free_chat_outputs where thread_id=$1 and id = any($2) and deleted_at is null`（有引用时 +1）。

### 2.3 装配

03 §3.1：元数据扫描 1 条 + 部件读取 1 条；预设修订、引用修订命中进程内缓存。
元数据扫描走 `chat_messages_lane_order_idx (thread_id, lane_id, order_index)`，
种子区间展开为 `(lane_id = $a and order_index between $f and $t) or …`，
每段都是同一索引上的范围扫描。

### 2.3.1 创建线程（携带计算）

创建线程是低频写，但自定义选择可能涉及多个来源：

- 元数据一次取齐：`select id, lane_id, role, status, order_index, token_estimate from chat_messages
  where thread_id=$1 and lane_id = any($sources)`（走 lane 索引），在内存里按 01 §3.2 计算种子与
  哪些轮进参考记录；
- 只对进参考记录的轮读部件并渲染（一条 `message_id = any(...)`），写入
  `free_chat_lane_references`；与线程行、旁表计数同一事务；
- `carry-preview` 只做第一步（元数据），不读正文、不写库。
- 选择 AI 压缩时，创建事务只写线程、两条消息与运行行（读写都是常数条），压缩本身是
  一次普通的后台运行：占同一对话的运行槽、计入每账户并发上限、受渠道准入约束；
  超长原文分块压缩，每块 ≤ 压缩模型窗口的 60%，分块数 = ⌈原文 / 块大小⌉ + 1 次合并调用。

### 2.3.2 自动压缩

- 未触发的轮次：多 1 条检查点读取（主键范围，按线程缓存后为 0），无模型调用；
- 触发的轮次：+1 次模型调用（输入 = 旧摘要 + N − K 轮，规模恒定，不随对话长度增长）、
  +1 条检查点写入；首字延迟增加一次非流式压缩调用的时间；
- 频率：每 N − K 轮一次（默认 20 / 6 → 每 14 轮一次）；前缀缓存也只在这时失效一次；
- 自动压缩计入回复所在的运行，不占额外运行槽，不受每账户并发上限的额外约束。

### 2.4 大纲

收起行（04 §4.2）只用这里的数据渲染，不加载消息正文。

```sql
select id, lane_id, order_index, preview from chat_messages
where thread_id = $1 and role = 'user' [and lane_id = $2]
order by order_index limit 2000
```

只读 `preview` 文本列，不碰 `chat_message_parts.content`；产出物标记由前端用
已加载的产出物列表（`source_message_id`）就地合成。超过 2000 条时按 `order_index`
分页（大纲滚到底再取）。

### 2.5 打开对话

`GET /conversations/:id` 并行四条：线程+旁表（主键）、线程列表（`thread_id` 唯一索引，
≤ 64 行）、产出物元数据（不含正文，≤ 500 行）、最后一页消息（现有分页）。

## 3. 缓存

| 内容 | 位置 | 失效 |
|---|---|---|
| 线程参考记录 `laneId → blocks` | 进程内 LRU（默认 16MB） | 冻结后不变；线程删除随对话硬删，缓存自然过期 |
| 提示词修订 `(presetId, revision)` | 进程内 LRU，按字节计（默认 32MB） | 不可变，永不失效；多副本无需同步 |
| 产出物修订 `(outputId, revision)` | 同上（默认 32MB） | 不可变 |
| 模型窗口 / 输出上限 | `language_models` 目录缓存（现有 30s）+ `ai_model_capabilities` | 现有 |
| 隐藏市场包正文 | market 现有 `market_contents` LRU | 现有 |

**不可变 + 引用钉版本**是这里所有缓存都不需要失效通知的原因，也是多副本下
不需要 Redis 缓存的原因。

## 4. token 估算与窗口

- `token_estimate` 在写入时由 `estimateTokens`（contracts 纯函数）计算；助手消息完成后
  用 provider 返回的 output tokens 覆盖（更准且不额外计算）。
- 用户消息的估算包含已展开的引用正文和附件的文本化部分。
- 窗口：`language_models` 目录或 `ai_model_capabilities` 学到的上下文上限；都没有时按
  64K 估。估算偏差由 03 §5 的一次性降档重试兜住。

## 5. 多租户公平

| 层 | 机制 |
|---|---|
| 账户 | 每账户同时运行的自由对话生成 ≤ `freeChat.maxRunningPerAccount`（默认 3，运行调优页可改）。在 `claimNextAssistantRun` 的认领条件里加一条 `not exists`/计数子查询，走 `chat_assistant_runs_account_running_idx`；超出的运行保持 `queued`，截止时间未开始计算 |
| 对话 | 同一对话同一时刻一个运行（现有唯一索引） |
| 进程 | `MINA_CHAT_MAX_CONCURRENT_RUNS`（现有，默认 48），超出在内存等待队列里按插入顺序让位 |
| 渠道 | 平台准入 `MINA_AI_ADMISSION_*` 与 BYOK 进程内准入（现有） |
| 计费 | 余额 / 会员闸门在入队前判定（现有），不让无额度的请求占运行槽 |

## 6. 上限（`packages/contracts/src/modules/free-chat/limits.ts`）

| 项 | 上限 | 超出 |
|---|---|---|
| 每账户提示词集 | 50 | `FREE_CHAT_LIMIT_REACHED` |
| 每库提示词 | 50 | 同上 |
| 系统提示词 | 32,000 字符 | 校验错误 |
| 每对话线程 | 64 | `FREE_CHAT_LIMIT_REACHED` |
| 每对话产出物 | 500 | 同上 |
| 单个产出物 | 200,000 字符 | 校验错误 |
| 每条消息引用 | 10 个 | 校验错误 |
| 每条消息版本 | 10 个（丢弃最旧非当前） | 静默滚动 |
| 每个产出物修订 | 50 个（丢弃最旧） | 静默滚动 |
| 种子区间段数 | 200（相邻同线程区间合并；逐轮挑选时每轮最多一段） | 校验错误，提示改用“全部 / 最近 N 轮” |
| 每线程参考记录 | 每个来源线程一块，合计不超过本线程预算 | 从最旧的轮开始丢并在携带说明中注明 |
| 单次压缩输入 | 2,000 轮或 2M 字符 | 校验错误，提示缩小选择范围 |
| 自动压缩阈值 N / 保留 K | 4 ≤ N ≤ 200，0 ≤ K < N | 校验错误 |
| 每线程压缩检查点 | 20 个 | 写入时滚动删除最旧的 |
| 摘要篇幅 | brief 2K / standard 4K / detailed 8K token 封顶 | 超出由输出上限截断并标注 |

这些是**资源上界**，不是对模型行为的程序闸门；模型怎么回答完全由用户提示词决定。

## 7. 清理

挂在现有调度器维护阶段，每步都可在多副本上并发执行（`SKIP LOCKED` / 幂等删除）：

- 软删对话 24 小时后硬删（复用 `purgeThreads`：消息、运行、追踪、线程、产出物级联）；
- 软删提示词 / 库 30 天后硬删；未被任何线程引用且非最新的修订随之删除；
- 追踪 payload 按现有运行数据保留策略过期；
- 消息版本、产出物修订按 §6 的上限在写入时滚动，不需要扫描任务。

## 8. 隔离与安全

- 所有查询都带 `account_id` 或经已校验归属的 `thread_id`；`output_ref` 只接受本对话、
  未删除的产出物；线程 `seed` 只能指向本对话的线程（创建时校验）。
- 导入文件按 zod 严格解析、限长；提示词正文不做任何服务端渲染。
- 回复 Markdown 渲染走现有净化策略（`agent-markdown-security`）。
- 隐藏市场提示词不出服务端（03 §8）。

## 9. 验证方法

沿用 2026-10 PoC 的方法（假模型、一次性数据库、脚本放 scratchpad，不跑真实付费模型）：

1. 种子数据：1000 账户 × 50 对话 × 300 条消息 × 8 线程，部分账户 1 万对话；
2. 测量：每轮 SQL 条数（与 `conversation.general` 对照）、装配耗时分布、列表 p95、
   1000 并发发送下的成功率与首包时间；
3. 公平性：单账户同时触发 30 个对话，确认只有 3 个在跑、其余排队且其他账户不受影响；
4. 多副本：3 副本 + Redis，运行中杀掉一个副本，确认回复由其他副本接续、列表状态正确。
