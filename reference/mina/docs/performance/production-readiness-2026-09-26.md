# 生产前性能与鲁棒性评估

评估日期：2026-09-26。代码基线：`6a5e31f9df0adeb089b304070b7e5d1aca514f8b`。

本文保留整改前的审计证据。后续实现正在进行，当前修改和验证结果见 [整改执行记录](implementation-status.md)；不要将以下缺陷基线当作修改后重新测得的结果。

**当前不能按“支持 1000 路 AI 同时生成”验收上线。平台共用密钥场景有明确的 4 路准入上限；BYOK 场景可以分散供应商容量，但任务状态竞争、数据库写入频率和资源隔离仍需整改。** 1000 人在线与 1000 路持续生成是不同负载。

本次完成代码审计、开发数据库只读统计与一条真实查询执行计划、隔离 PostgreSQL 问题复现、1000 个本地 WebSocket 的传输微基准，以及 139 项相关测试。没有修改应用行为，没有删除表，没有调用真实 AI，没有对开发库做压力写入。生产机器、负载均衡及供应商配额尚未提供，因此结果不是生产容量认证。

**用户后续确定的一期范围：单实例，暂不引入 Redis/MQ，测试不使用环境中的真实 AI API。** 本报告的一期建议按一个 API 业务进程、同进程调度器/事件总线/Yjs 房间执行；同一服务器或容器里启动多个 API 进程仍属于跨进程场景。跨实例同步移至扩容前处理，不再作为一期阻断项。具体整改、测试边界和验收顺序见 [一期单实例优化实施方案](phase-one-optimization-plan.md)。

## 1. 已验证的证据与边界

| 项目 | 本次结果 | 能说明什么 |
| --- | --- | --- |
| 聊天恢复、Provider 队列、任务服务、调度器、画布协作测试 | 92 通过，0 失败 | 已有机制的回归验证 |
| 剧本数据库执行权/回滚、租约、协作权限、凭据路由测试 | 47 通过，0 失败 | 部分隔离和恢复约束成立 |
| 实际开发库 | PostgreSQL 16.4；112 张 public 表；表及索引、TOAST 合计约 891.6 MiB | 当前开发数据已有增长问题，不代表生产数据规模 |
| 聊天分页复现 | 100 条消息，每页 50 条；第二页重复 49 条，只新增 1 条 | 确认缺陷 |
| 任务租约复现 | 同一测试进程内两个 Repository 对象重复领到同一任务；旧对象写入将 cancelled 改回 running | 确认仓储缺少执行权/状态保护；租约缩为 1 秒。未启动两个工作进程，也未执行真实供应商提交 |
| 共用 Provider key | 先持有 4 个生成槽，再发 996 次申请：797 次限流、199 次超时 | 默认容量明确受限；此实验把等待时间缩为 5 秒，线上默认 60 秒 |
| 1000 个独立 Provider key | 全部准入，准入 P95 约 5.13 秒；持有 11 秒无租约丢失 | 只测试准入表与心跳，不含真实 AI、聊天存储、鉴权和网络出口 |
| 1000 个真实本地 WS | 全部建立；每阶段 40000 条测试消息全部收到，无意外断开 | 只说明本机该短时传输实验可完成 |
| 600 KB JSONB 更新实验 | 改独立 progress 列：100 次约 0.51 秒、WAL 16.5 KiB；jsonb_set 改 record：约 2.18 秒、WAL 62.9 MiB | 大 JSONB 的更新放大可复现；不是线上 TPS 或真实文档压缩率 |

隔离实验机器：16 个逻辑 CPU、约 25.4 GiB 内存、Bun 1.3.11、独立本地 PostgreSQL 16 集群、测试池上限 10。数据库微基准使用合成汉字文本和顺序单行更新；WAL 数值是该隔离集群的 LSN 差值，可能含后台活动。没有把它作为生产吞吐预测。

开发库统计是一次动态快照。`n_live_tup` 是估算值；候选删除表、修订、生成轮次及清理记录另外进行了精确 COUNT。容量均按 MiB 表示，包含索引与 TOAST，不能等同于业务正文净大小。

原始证据：

- 开发库只读统计、候选表精确行数及执行计划：本地 `evidence/development-database-2026-09-26.json`，真实库采样不纳入 Git。
- [任务、分页、准入与 JSONB 隔离实验](evidence/isolated-diagnostics-2026-09-26.json)
- [WebSocket 微基准](evidence/websocket-microbench-2026-09-26.json)
- [102 张 schema 表的运行时代码引用清单](evidence/table-usage-2026-09-26.json)
- [相关测试结果摘要](evidence/test-summary-2026-09-26.json)

## 2. 当前程序的实际链路

```mermaid
flowchart TD
  Browser[浏览器：画布 / 节点优化 / 工作台 / 剧本阶段] --> HTTP[HTTP 鉴权、权限与业务接口]
  HTTP --> ChatDB[chat_threads / messages / parts / assistant_runs]
  HTTP --> ScriptDB[script_sessions / rounds / steps / documents]
  HTTP --> TaskDB[tasks / workflow_runs]
  ChatDB --> ChatRunner[进程内聊天执行器]
  ScriptDB --> ScriptRunner[剧本步骤执行器]
  ChatRunner --> Admission[PostgreSQL Provider 准入：每 key 4 运行、64 等待]
  ScriptRunner --> Admission
  Admission --> Provider[平台或 BYOK 的 AI 供应商]
  Scheduler[同进程串行后台调度器] --> TaskDB
  TaskDB --> MediaProvider[图片 / 视频供应商及媒体后处理]
  ChatRunner --> LocalBus[进程内事件总线]
  ScriptRunner --> LocalBus
  Scheduler --> LocalBus
  LocalBus --> WS[当前进程的 WebSocket 客户端]
  Browser --> Poll[剧本 1.5 秒 / 工作台 2 或 10 秒轮询]
  Poll --> HTTP
  Browser <--> Yjs[进程内 Yjs 房间]
  Yjs --> YjsDB[更新日志与快照表]
```

AI 文本在服务端向供应商请求，再由本程序推送到浏览器。BYOK 并不会绕过本程序的数据库、内存、文件提取、流式转发和任务执行。图片/视频任务与 LLM 准入不是同一套队列，不能把“LLM 已限流”理解为所有任务都已限流。

## 3. 聊天、会话和历史如何保存

| 功能 | 会话范围 | 主要存储 | 历史与模型上下文 |
| --- | --- | --- | --- |
| 画布普通聊天 | account + workflow + thread | `chat_threads`、`chat_messages`、`chat_message_parts.content JSONB` | 有历史会话菜单及消息分页；生成时先读取最近 24 条消息，再由具体链组装上下文 |
| 已有画布节点的 AI 优化 | account + workflow + nodeId，purpose=`node_form` | 同一套 chat 表，运行中的表单快照在 assistant run，优化提案在消息 part | **可以查看该节点历史对话**；支持多个 thread，新建与历史入口均已实现 |
| 尚未建立节点的表单优化 | workflow + purpose=`node_form`，nodeId 为空 | 同一套 chat 表 | 草稿级范围，不是每个未来节点独立的节点历史；正式节点有 ID 后范围不同 |
| 系列工作台各阶段、文档选区 | project/workflow + purpose + thread；可关联 documentTarget | chat 表 + `story_documents` / revisions / proposals；批量操作在 `studio_operations` | 聊天记录、文档版本、批次状态是不同数据；按范围展示历史，不能等同于每次模型都读取全部历史 |
| 新剧本阶段与步骤 | `script_sessions` 按 scriptId + stage 唯一；步骤通过 stepRunId 关联 | `script_session_messages.body JSONB`、`script_stage_runs`、`script_step_runs`、`script_generation_rounds.record` | 阶段会话下保存步骤消息；模型还读取文档、检查点引用和显式步骤上下文 |
| 附件 | 消息 part / 阶段消息 / round 引用与提取结果 | 原文件在对象存储，mediaObjects 为元数据；提取正文还进入消息或 round JSONB | 存了原文件不代表数据库仅存文件 ID；普通聊天的文件 part 也存 `extracted.text` |
| 实时运行过程 | run / step | `chat_run_steps`、`script_run_events`、LLM trace 表 | 完整聊天回复可恢复；普通 chat 的逐字 delta 不是可重放的持久事件日志 |

依据：[节点优化面板](../../apps/web/src/features/workflow-canvas/composer/NodeFormAssistantPanel.tsx)、[聊天历史面板](../../apps/web/src/features/workflow-canvas/agent-chat/components/AgentMessageCard.tsx)、[聊天服务](../../apps/api/src/modules/chat/chat.service.ts)、[聊天仓储](../../apps/api/src/modules/chat/chat.drizzle-repository.ts)、[剧本运行仓储](../../apps/api/src/modules/screenwriting/runtime.drizzle-repository.ts)、[数据库 schema](../../apps/api/src/db/schema.ts)。

历史已存在，但应修复以下问题：

1. `DrizzleChatRepository.listMessages` 按 orderIndex 降序取页，却以 `page.at(0)` 作下一页游标。应使用当前页最旧消息的边界。现在加载 1000 条历史，后续绝大多数页面只增加 1 条，造成请求、正文读取和前端合并放大。**这个缺陷属于 chat 表链路；新剧本 session 的分页使用最后一条 sequence，不应一起误判。**
2. 普通聊天通常只在生成完成/失败时保存回复正文，完整结果另存 `generatedResponse` 以便恢复提交。中途刷新没有完整实时前缀的持久恢复保证；事件总线也不补发普通 chat 的历史 delta。不要承诺“浏览器断线后每个字都可恢复”。
3. 消息列表虽然每页默认 50 条，但每条可以包含大文件提取正文、文档内容和运行过程。分页条数不是响应字节上限。列表应返回附件元信息/预览，完整正文按需取；模型上下文接口与 UI 历史接口分开。
4. 当前消息区域直接渲染已加载消息，流式事件更新 React Query 缓存；加载长历史后应做消息窗口化、限制 Markdown 重新解析范围。历史分页合并还会逐条 upsert/排序，分页缺陷使这项成本更显著。

节点优化提案已有当前表单状态检查，历史提案不等于可无条件套用到后来修改的节点。保留历史可以继续使用现有 thread/nodeId 设计，无需把聊天正文塞进 Yjs 节点。

## 4. 上线前优先处理的问题

P0 表示在目标部署/负载下应阻止上线；P1 表示上线前应修复或通过明确限额控制；P2 表示增长后的持续优化。

| 优先级 | 问题 | 当前证据 | 建议 |
| --- | --- | --- | --- |
| P0 | 任务重复领取、旧执行者覆盖取消状态 | 隔离数据库已复现 | 使用独立 lease_owner/lease_token/lease_until，所有状态变更按状态及 token CAS；领取数量与真实空闲 worker 相匹配；执行中续租 |
| 扩容前处理，一期后移 | chat/workflow/script 事件仅进程内广播，Yjs 房间也在进程内 | 生产依赖注入明确使用三种 InMemory bus | 一期维持单业务进程；增加 API/后台工作进程前建立跨进程通知及房间同步，不单独增加副本 |
| P0，1000 路平台 AI 目标 | 同地址/密钥 4 运行、64 等待、60 秒默认排队 | 默认配置与准入实验 | 按供应商实配额度设置通道容量、RPM/TPM 和队列预算；配置化，按账户公平调度 |
| P0，平台成本控制 | LLM 先检查余额为正、完成后按 usage 扣费；并发调用没有图片任务那样的金额预占 | trace 与 billing 服务 | 并发前预占估算金额或独立消费预算，结束结算；防止多请求同时通过小额余额检查后供应商费用已发生却扣款失败 |
| P0，动态撤权 | WS 鉴权/协作角色主要在连接时计算；Yjs 的 canWrite 持续沿用 | collab 路由与前端 access.changed 处理 | 一期通过进程内连接注册表在登出、封禁、撤权后主动关闭/降权相关连接；扩容后再加分布式通知 |
| P1，高负载时可阻断容量 | 80ms 步骤预览触发 DB 事务，不只是网络消息 | llm-stream → publishRunStep → recordRunStep | 将预览广播与持久化拆开；按 run/step 合并最新值，500–1000ms 或状态变化落盘，限制待写队列 |
| P1 | 50ms 聊天事件携带完整 text 前缀，且缺少业务层慢客户端策略 | 服务代码 + WS 微基准 | 高频 delta、低频快照、run/attempt/sequence 校验；明确背压、丢弃可替代预览和重连恢复 |
| P1 | 剧本生成 500ms 重写完整 round，状态接口反复读取大记录 | saveTarget、checks 轮询 | 不可变附件正文独立保存；进度与正文分开；精简状态 DTO |
| P1，已出现大记录 | 草稿 revisions 追加完整 before/after 并重写整数组 | 单条 revisions 最大 42,212,872 字节，193 次修订 | 先避免列表取正文；修订拆成独立行/正文对象，按需读取；不要牺牲 undo/redo 语义 |
| P1 | 多租户缺少统一全局/账户并发和排队上限 | Provider 按 key 限额，业务 guard 只检查权限/余额/存储等 | 增加进程、账户、项目、供应商多层限额；LLM 与媒体处理独立资源池 |
| P1 | 单个慢任务阻塞整个后台 tick | start/poll/reconcile/cleanup 顺序 await，批内串行 | 一期使用同进程有界执行池；提交、轮询、恢复、清理拆为独立调度周期，保留媒体清理保护 |
| P1 | 聊天分页边界错误 | 两页 50 条重叠 49 条 | 修正最旧边界，补真实数据库分页回归 |
| P1 | 普通 chat 把 close code 1000 视为不重连 | `use-agent-chat-events.ts`；workflow 已做相反修正 | 区分组件主动关闭和服务器关闭，增加抖动重连及状态恢复 |
| P1 | 健康检查不探测 DB/worker，缺少关闭排空与容量指标 | health 路由固定返回 ok；入口无应用 drain | readiness 与 liveness 分开；SIGTERM 停领取、可控排空/交接；采集下文指标 |
| P2 | 无工作清理日志和正文调用日志持续增长 | 开发库精确统计 | 清理任务降低频率；空轮次聚合；trace/事件设置保留与归档策略 |

P0 动态撤权是代码确认的防护缺口，本次未对真实用户会话做撤权攻击测试。应用的初次鉴权和租户数据范围检查本身已有实现，不能把这个问题扩大解释为“系统完全没有租户隔离”。

### 4.1 任务系统的具体失效窗口

[领取仓储](../../apps/api/src/modules/tasks/tasks.drizzle-repository.ts) 使用 `FOR UPDATE SKIP LOCKED`，这是好的基础，但锁只覆盖领取事务，不覆盖外部供应商调用。领取 25 个任务后，仅通过 nextRetryAt 给它们设置默认 30 秒的等待窗口；[settleClaimedBatch](../../apps/api/src/modules/tasks/tasks.service.ts) 随后逐个 await。

若第一个同步图片请求超过 30 秒，后面的任务仍是 queued，其他进程可再次领取。第一个进程仍保留旧数组，轮到这些任务时会继续执行。[TaskLifecycle.startTask](../../apps/api/src/modules/tasks/lifecycle.ts) 直接写 running，而通用 repository.update 只有 `where id=...`，没有执行权与旧状态校验。取消与迟到更新也存在相同问题。

一期单进程且只有一个调度器时，已有调度器防重入会避免同一 tick 重叠，因此不能将双领取者实验说成单实例必然重复调用。仍需修复的是：HTTP 取消可与后台执行交错，`runTask` 等启动入口缺少统一原子领取；扩大同进程并发后也不能依赖旧任务快照更新状态。领取与状态变更必须共用执行权规则。

本次复现只调用真实仓储：A 领取两个测试任务并将第一个标为 running；本地等待 1100ms，超过刻意设置的 1 秒租约；B 再次领到第二个任务并写 cancelled；A 使用原先缓存的第二个任务写 running。最终查询确认为 running。没有进入 TaskLifecycle、没有调用 provider.start，也没有证明供应商已被重复扣费。它证明数据库层允许该失效顺序；实际生命周期应再用可计数、可暂停的假供应商覆盖取消与迟到返回。

现有 create 的 account+idempotencyKey、资源完成与计费事务能减少重复创建/重复结算，但**无法阻止同一已存在任务向供应商提交两次**。外部提交成功但任务 ID 尚未落库时崩溃，也需要供应商幂等键或可对账的提交凭据；不能以数据库幂等替代外部幂等。

此外，`claimExpiredRunningTasks` 写入 nextRetryAt，却没有在该领取条件中检查 nextRetryAt，不能以该字段保证过期任务的跨进程排他处理。最终成功提交存在行锁保护，但通用失败/取消/运行更新未具备一致的 fencing 机制。

吞吐示例仅为串行执行的算术推导：若一个同步任务平均占用调度器 60 秒，25 个一批就可能占用约 25 分钟，后面的 poll、聊天恢复、剧本恢复和清理都要等待。不是“cron 每 5 秒就一定开始新一轮”。同步任务进程中断后，没有 provider ID 的 running 任务还可能等到默认 6 小时总过期时间才释放挂起状态，应增加可恢复的提交/执行状态。

工作流运行本身已有 leaseToken、节点依赖和任务幂等设计，应保留；但默认每次领取 20 个 run，run 内处理节点也是串行，30 秒租约没有完整覆盖所有长处理情形，需要和媒体任务一起验证。不要把 chat 的较完善 attempt 保护推及所有任务模块。

### 4.2 WS 与多实例

本节跨实例架构改造按用户决定后移；一期仍要处理慢客户端、重连、权限撤销和发布重启恢复。单进程不等于这些问题自动消失。

[dependencies](../../apps/api/src/app/dependencies.ts) 创建 `InMemoryChatEventBus`、`InMemoryWorkflowEventBus` 和 `InMemoryScriptEventBus`。实例 A 产生的消息只会推给 A 上的订阅者。数据库共享与任务正确领取，并不能让 B 上的 WebSocket 收到 A 的事件。

普通 chat/workflow WS 没有可持久重放的对应事件游标。剧本 WS 有持久事件及 sinceSequence 补发，这是已有优点；但 `listEvents` 无分页，新连接默认从 0 读取全部历史，在线期间也没有数据库跨实例订阅。前端只保留最近 300 条并不能限制服务器回放的历史量。

Yjs 更新先落数据库、每 50 条压缩、空闲约 30 秒清理、快照采用版本比较，能保障不少持久化场景；但是房间连接/awareness/广播与锁是进程内状态。另一个实例的更新会在特定读取/压缩时合并，不构成实时跨节点广播。房间数和排队处理消息也没有明确的全局预算。

扩容方案应选：独立协作/消息网关，或有明确 workflow/room 所有者的路由加跨节点事件通道。黏性会话只能缓解部分浏览器路由，后台工作进程和多个协作者仍可能在别的实例；不能作为完整修复。

当前代码没有显式的发送缓冲监控、应用层心跳和慢客户端恢复策略。Bun 自身有 WebSocket 背压机制，不能据此断言底层无限缓存；应配置适当阈值并处理发送结果。参见 [Bun WebSocket 文档](https://bun.sh/docs/runtime/http/websockets)。

三个前端重连策略都应增加随机抖动，避免 1000 客户端断线后同时鉴权、重取消息和回放。一次 WS 重连可能带来多个 HTTP/SQL 请求，不能只测试握手 RPS。

### 4.3 两种不同的文本流成本

普通面向用户的回复在 [chat.service](../../apps/api/src/modules/chat/chat.service.ts) 按 50ms 或 240 字符条件发布，包里同时含 delta 和累计 text（最多前 20000 字符）。前端目前使用 text 替换，而不是拼接 delta。正文随生成增长，网络和 JSON 序列化成本随之增长；超过 20000 字符之后预览也不再显示新的尾部，最终完成消息才给出完整结果。

另一类不带 `onText` 的内部 LLM 链在 [llm-stream](../../apps/api/src/modules/agent/core/runtime/llm-stream.ts) 每约 80ms 发一次 600 字符以内步骤预览。它进入 [recordRunStep](../../apps/api/src/modules/chat/chat.drizzle-repository.ts) 后，要锁 run、upsert step、更新 heartbeat，再读消息和 timeline。不是“每个 token 不落库，所以数据库压力很低”。

若 1000 条这种内部链都达到 12.5 次预览/秒，约为 **12500 次持久化调用/秒**，每次含多条 SQL。这个数字是触发频率推导，不是实测 TPS，也不适用于每一种普通聊天。`pendingStepRecords` 还会持有本次运行中所有写入 Promise，数据库变慢时缺少明确背压。应保留开始/完成/失败立即持久化，中间预览使用有界合并。

本次 WS 实验在同一机器、同一进程内运行客户端和服务端，每个阶段 1000 客户端各收 40 包，目标 tick 间隔 50ms：

| 包格式 | 发送字节 | 完成耗时 | 本地投递 P95 | 实际派发间隔 P95 |
| --- | ---: | ---: | ---: | ---: |
| 当前累计正文模式 | 86.48 MB | 4.63 秒 | 61.3ms | 126.7ms |
| 仅 delta 的实验格式 | 12.32 MB | 3.96 秒 | 46.3ms | 112.8ms |

流量约减少 85.7%，但 delta 格式只是实验，不兼容当前前端协议，未作为代码修复上线。该脚本采用发送后等待的闭环方式，且额外统计序列化字节；发送间隔已超过目标，**不能将收完 40000 包说成稳定达到 20000 包/秒**。生产还缺少 TLS、代理、慢客户端、真实页面渲染、AI 上游连接与全部数据库写入。

## 5. 数据库与 JSONB

**继续保留小配置、开关和快照元信息的 JSONB。优先拆分大正文与高频变化状态。** TOAST 可压缩并移出行外，但不能消除修改大值的成本；只更新独立元数据列时，不变的外部值通常可复用。参见 [PostgreSQL TOAST](https://www.postgresql.org/docs/current/storage-toast.html)。

当前程序没有把所有查询条件塞进 JSONB，accountId、threadId、stageRunId、status、sequence 以及多个唯一约束在普通列上。这部分设计合理。需要处理的是：

- `script_generation_rounds.record` 包含附件、已完成目标正文、当前生成内容等；每 500ms 的 saveTarget 在短事务中读取、校验并重写整个 record。1000 路持续触发约 2000 次这种更新/秒，另加查询、锁、schema 解析和心跳。进度保存被 await，还会影响消费上游流的速度。
- 阶段 checks 与 steps 在运行时各有 1.5 秒轮询；若两者均挂载，1000 用户约 1333 个 HTTP 请求/秒，单 checks 约 667 请求/秒。鉴权至少涉及 session/user/account 读取，checks 还读取阶段/config/round/check 及该剧本全部文档，存在 pendingStepRunId 时还准备提案正文，用于判定 stale；不能把 HTTP QPS 当数据库 QPS。建议把内容一致性判断改为版本/哈希比较，避免每次状态查询读取所有正文。
- 剧本事件每条都会 invalidation 整个 script 查询前缀，可能让多个活跃查询同时重新取数，叠加轮询。应做事件类型到查询的精确映射，并合并短时间内的 invalidation。
- 普通聊天文件 part 也存提取正文；消息历史读取与 24 条模型上下文读取均可能携带它。附件提取接口与发送时还存在重复准备的路径，应按 mediaObjectId + contentHash 缓存提取结果。
- `script_document_proposals.revisions` 每次保存追加完整 before/after。历史列表服务层虽然移除正文，repository 已先从库读出完整 proposal、step、stage 快照；需要 SQL 字段投影或专门的历史元数据存储。
- 检查点不复制正文是优点，但检查点列表无分页，捕获文档会锁住并读取该 script 下全部文档计算哈希。一个租户的超大项目可成为自身事务热点。显式上下文缓存按 source，而非统一 stage/version，同阶段多个步骤仍可能重复取历史/版本。

只读实际发现：

| 数据 | 实际观察 | 结论 |
| --- | --- | --- |
| `script_document_proposals` | 约 105.7 MiB；精确 1555 条；revisions 最大约 40.26 MiB | 不是未来才会出现的风险；列表与编辑已经可能读写几十 MB 单值 |
| `script_generation_rounds` | 精确 425 条；平均 JSON 文本约 50.7 KB；最大约 290 KB | 已具备写入/轮询放大条件，附件上限负载会更大 |
| `script_llm_calls` | 约 98.1 MiB | 请求 prompt、历史和响应重复保存，需保留与归档策略 |
| `agent_llm_calls` | 约 17.6 MiB | 同样要控制正文 trace 的保留 |
| `storage_cleanup_runs` | 精确 182843 条，全部 object_count=0 且 failure_count=0，约 69.8 MiB | 空调度也在持久化日志；默认每 5 秒一次单实例最多约 17280 条/天 |
| `script_execution_archives` | 24768 条，约 444.6 MiB，占列出的表空间约一半 | 开发转换归档，应转冷存储/单独归档策略，不能当无用数据直接删除 |

对当前数据中轮次数最多的阶段（36 轮）执行了与 `ensureTarget` 历史复用查询对应的 SELECT `EXPLAIN (ANALYZE, BUFFERS)`：实际约 2.74ms，走 account/request 唯一索引的 account 前缀，再筛 stage，随后按 `record->>'createdAt'` 排序。它现在不慢，但索引不能直接满足目标排序。**这条是后端生成复用历史查询，不是普通 UI 历史列表**。EXPLAIN 也不含应用端 JSON 解析及完整响应传输时间。

下一轮可评估 `(account_id, stage_run_id, (record->>'createdAt') DESC)` 组合表达式索引，或把 createdAt 与高频筛选字段提成列。先在接近生产规模数据上比较读写成本；不要对所有 JSONB 加 GIN。

[数据库客户端](../../apps/api/src/db/client.ts) 未显式配置池大小、池等待上限和统一查询超时。当前 Postgres.js 实现默认上限为 10 个连接/客户端；可被连接配置覆盖，这不是 10 个用户上限。开发库 `max_connections=2000` 也不是吞吐承诺。多个 API/worker 的池连接必须计入总预算，保留运维余量；不能简单把每进程池改成 1000。[Postgres.js 连接说明](https://github.com/porsager/postgres#connection)

还发现 `chat_messages(thread_id,order_index)`、`script_run_events(script_id,sequence)` 各有相同键序的普通与唯一索引，是索引去重候选。应检查实际定义、约束/查询依赖与使用统计。删除空闲表对热路径帮助很小，减少高频重复写入和冗余索引通常更有效。

## 6. 多租户、成本与资源隔离

已有保护：HTTP 按 actor 解析权限，再按资源所有者 account 访问；BYOK 凭据固定到版本，部分外键包含 accountId；聊天运行有单 thread running 唯一约束、attempt 校验、10 秒心跳、总时限、取消与过期恢复；剧本步骤有 90 秒租约及 15 秒心跳、版本比较和幂等请求；图片/视频完成与账单有事务幂等。

待补的生产保障：

1. **数据范围不等于资源隔离。** 1000 独立 BYOK key 可让 1000 条链同时占用同一 API 进程。单租户还可创建多个 thread 或使用不同 key，占用更多全局资源。需要账户并发、队列长度、每分钟请求/Token 预算与按租户公平调度。
2. 同平台 key 的 FIFO 也没有按租户分配份额；一个大批任务可以让其他用户长时间排队。排队时保留可查询的状态、截止时间和取消能力，不应创建无限多等待中的运行对象。
3. 开发库 112 张 public 表均未启用 RLS；当前安全依赖服务层鉴权与带 account 条件的 repository。不能因此断言存在越权，但新接口/后台任务若漏条件缺少数据库兜底。上线验收应覆盖跨账户 ID 替换、共享项目 editor/viewer、缓存/媒体 URL 和 WebSocket 撤权。RLS 是否引入需要单独设计事务租户上下文，不建议直接开启导致后台跨租户任务失效。
4. LLM 按真实使用量后扣费，账户余额锁能避免余额写成负数，但多个并发请求先通过“余额 > 0”后，供应商成本已经发生，后续扣费可能失败。模型调用数/Token 上限是单 run 保护，不能替代账户金额预占。BYOK 跳过平台 Token 扣费，仍要计算存储、流量和计算资源预算。
5. 附件已有单文档 8 MiB、消息总提取 20 万字符等限制，聊天图片转换有单轮并发 4、单轮图像预算 16 MiB；节点视频有大小/抽帧时限/有限缓存。这些限制不是全局并发限制。1000 个重附件请求仍可能同时触发读取、PDF/Word 提取、图像转换或 ffmpeg。一期由同一业务进程管理有界媒体处理池，控制子进程、临时文件、总内存与下载超时；CPU 密集工作不要堵住业务事件循环。独立部署的工作进程与跨进程通知在后续扩容时一起设计。
6. 失败恢复需要区分供应商未接收、已接收无回执、结果已到但落库失败。已有完整结果恢复和部分 usage 预算是优点；补充提交凭据、outbox、计费对账，避免重试变成重复成本。不要把多层重试次数相乘当无限容错。

## 7. 1000 用户的容量判断

| 场景 | 当前判断 |
| --- | --- |
| 1000 人在线，少数生成 | 有实现基础；本地 WS 测试支持连接可行性，但持续轮询、消息尺寸、页面负载仍未通过完整压测 |
| 1000 人用同一个平台 AI key 同时生成 | **默认不支持**；该 key 最多 4 路，其余等待/限流/超时。多加 API 实例不会绕过数据库里的全局 key 限制 |
| 1000 人使用各自独立 BYOK key | 准入机制允许；隔离测试 1000 key 可放行，但约 5 秒准入尾延迟已说明 DB 调度成本。全链路尚不能认定可支持 |
| 同一用户/多人复用相同 BYOK 地址及 key | 仍共享同一 Provider 通道的 4 路，不是按用户各自 4 路 |
| 1000 个图片/视频任务同时提交 | 可以持久排队不等于快速执行；当前串行调度、过期租约及外部提交幂等缺口需要先解决 |
| 1000 人分散在不同画布 | 与 1000 人在同一画布不同；前者重房间总数，后者重同一文档锁、广播和 awareness 扇出 |

估算公式用于部署和压测设计，以下是场景假设，不是实测容量：

- `事件速率 ≈ 活跃生成数 × 每路每秒事件数 × 平均订阅连接数`。1000 路、20 包/秒、每路 1 订阅约 20000 包/秒；同 thread 多人订阅要乘人数。
- 若累计 text 平均 5000 个常见汉字，单包仅正文约 15 KB；上述速率约 300 MB/s、2.4 Gbit/s，尚未含协议与 TLS。实际速率受 chunk、节流、供应商及文本长度影响，不代表一定达到该值。
- 若 1000 个阶段以 1.5 秒轮询各读回 600 KB，单接口约 400 MB/s 未压缩正文；实际开发平均 round 小于此数，生产长附件场景仍应列入测试。
- `活跃数 ≈ 到达速率 × 平均服务时间`。1000 路平均占用 60 秒，对应约 16.7 个新生成/秒、1000 次生成/分钟。若每次总用 8000 Tokens，则约 800 万 Tokens/分钟；链中路由、修复、摘要、重试另算，必须核对供应商实际 RPM/TPM/并发/日额。
- 同平台 key 并发 4、每次 60 秒，理想稳定服务率仅约 4 次/分钟；64 个等待名额不意味着能在默认 60 秒内服务完。
- 若每个重请求持有 10 MiB 工作内存，1000 个就是约 9.8 GiB，还未含多份字符串、buffer、数据库结果与页面连接。此为假设，需采样真实 heap/RSS 与附件处理峰值。

一期采用单业务进程，在进程内分别限制 LLM、任务提交/轮询和媒体处理的并发，使用数据库持久任务状态；清理作业使用独立频率。后续需要多进程独立扩缩容时，再补跨进程通知和协作房间同步。是否增加 Redis、采用何种消息通道，以及实例规格，应由修复后的持续压测决定。当前没有证据支持指定某台 4 核或 8 核机器即可承载目标。

## 8. 画布与前端性能

已经有 React 节点 memo、细化状态订阅、媒体可视区域策略；[渲染策略](../../apps/web/src/features/workflow-canvas/render/flow-performance-policy.ts) 按节点/边/媒体加权达到 320 后开启只渲染可见元素。Yjs 文档与节点运行状态分离也是优点。不能把这些静态优化当作 1000 节点场景的 FPS 实测。

补测 100/500/1000 节点，包含文本、图片、视频和组合节点；同时拖拽、缩放、接收聊天 delta 和节点任务状态。记录长任务、帧时长、可见/不可见节点重渲染数、首屏快照大小、Yjs update 数量、内存与视频解码数量。现有 `tests/scripts/workflow-canvas-performance-evidence.ts` 可作浏览器测量起点，但本次没有把旧脚本或旧文档当成本次浏览器测量结果。

节点聊天只应为当前打开面板建立订阅；切节点时检查 socket 清理与历史范围。长文消息虚拟化、流式 Markdown 更新合并、历史页正确游标，比把节点聊天合并进画布 JSON 更合适。

## 9. 哪些表是删除候选

核对方法：schema 声明 102 张表，扫描非测试运行时代码引用；结合当前开发库 112 张表、候选表精确 COUNT、外键，以及旧表重置脚本。未使用候选不是立即 DROP 授权，也不能证明外部报表/运维脚本完全不用。

### 9.1 当前 schema 里定义但无运行时代码使用，开发库均为 0 行

| 表 | 判断 |
| --- | --- |
| `oauth_accounts` | OAuth 账号绑定预留表；当前认证实现未使用 |
| `oauth_clients` | OAuth 客户端预留表；当前无运行时代码引用 |
| `oauth_authorization_codes` | 同上，依赖 oauth_clients |
| `oauth_refresh_tokens` | 同上，依赖 oauth_clients |
| `oauth_consents` | 同上，依赖 oauth_clients |
| `billing_top_ups` | 当前无运行时代码引用；现有计费/人工余额操作使用 billing_transactions 等 |

若产品确定暂不提供相应 OAuth/充值订单流程，这 6 张可进入删除迁移。OAuth 应先删 codes/tokens/consents 子表再删 clients；同步删除 schema 导出、schema-tables 注册及未来占位契约/测试引用。保留 users、sessions、user_password_credentials、accounts 和现有 billing 事务/预占表。

### 9.2 开发库残留，但当前 schema 已无定义

这些表已出现在 [reset-script-workbench.ts 的 retired 集合](../../apps/api/scripts/db/reset-script-workbench.ts)，本次在运行时代码未发现使用：

| 表 | 开发库精确行数 |
| --- | ---: |
| `script_continuity` | 0 |
| `script_step_artifacts` | 0 |
| `script_validation_rule_revisions` | 0 |
| `script_validation_rules` | 0 |
| `script_validation_resolutions` | 0 |
| `script_validation_configs` | 1 |
| `script_validation_runs` | 0 |
| `script_check_feedback` | 0 |
| `script_review_jobs` | 0 |

这 9 张是更明确的旧结构清理候选。含 1 行的旧 configs 先导出确认归档，再按外键依赖设计定向删除迁移；不要为了删这几张旧表运行整个 workbench reset，它会影响仍在使用的业务表。retired 集合还列了 `script_review_feedback`，本次数据库未发现该表。

**名称特别容易混淆：** 当前 TypeScript 的 `scriptValidationConfigs` 对应实际表 `script_generation_configs`，`scriptValidationRuns` 对应 `script_delivery_checks`。这两张新表正在使用，不能按旧的变量名一起删。

### 9.3 不应判为无用表

- `script_execution_archives`：运行时不读，但保存 24768 条开发转换前的历史记录；由 [archive-legacy-script-execution](../../apps/api/src/db/archive-legacy-script-execution.ts) 写入。可在验证导出可恢复后移到冷归档，不应直接丢弃。
- `chat_message_attachments`：用于媒体引用计数与删除保护，不是 content 已有引用就可删。
- `workflow_run_nodes`、`workflow_run_edges`：执行快照，支持运行隔离和恢复，不等同于当前 Yjs 画布。
- `workflow_yjs_updates` / `workflow_yjs_snapshots`：更新积累和快照压缩互补，不是重复表。
- `chat_run_steps`、`model_provider_leases`、`script_checkpoints`、`script_configuration_requests`：运行过程、分布式准入、恢复与幂等所需。
- `storage_cleanup_runs`、`task_events`、`workflow_run_events`、LLM calls：应管理保留与写入频率，不应因“很少读取”直接删掉追踪功能。

执行删除前另查视图/函数/触发器/外部 ETL、迁移版本和备份恢复；本次未覆盖外部系统依赖。删表、加索引或拆修订表都需要新的数据库迁移；此前某功能分支“不需迁移”的结论不能自动用于这轮生产整改。

## 10. 剩余的生产验收与整改顺序

1. 先修统一原子领取、状态及执行权条件更新、取消竞争；用假供应商验证单进程取消与迟到返回、两个逻辑领取者竞争、租约过期、进程崩溃和提交回执丢失。
2. 将调度器拆成有界执行池和独立巡检节奏，避免长任务阻塞其他阶段；保留存储清理与正在生成媒体之间的保护。补服务端撤权与单进程停止/重启恢复。
3. 修分页与历史投影，合并步骤预览持久化，减少累计全文推送与空清理日志；进一步拆开大正文与高频状态，按独立迁移处理修订和附件存储。
4. 增加全局及每租户资源限额、金额预算和可查询的队列状态；Provider 容量参数配置化，依据供应商已有配额信息设置上限，不调用真实 API 探测额度。
5. 在隔离环境使用本地模拟供应商做完整应用压测，覆盖鉴权、数据库、WebSocket 和前端。测试不使用环境中的真实 AI 凭据，不安排真实供应商试跑；mock 结果只验收应用容量，不能证明真实供应商容量。
6. 跨实例消息与 Yjs 同步后移至扩容前；那时再验证多 API/后台进程以及跨实例连接路由。

| 场景 | 负载设计 | 验证重点 |
| --- | --- | --- |
| 在线基线 | 1000 活跃页面，真实页面的 WS、轮询及历史查询 | 请求数/连接数、DB 连接等待、无生成时基础资源消耗 |
| 模拟平台 AI | 50→100→250→500→1000 路生成申请；单一测试通道与多个测试通道分别测 | 准入成功/拒绝/超时、按租户等待公平性、所配置容量的行为；不验证真实供应商配额 |
| 模拟 BYOK | 1000 独立测试 key，全部路由到本地 mock；10% 慢、429、5xx、首包卡住或中断 | 故障租户是否拖累其他租户、取消资源释放 |
| 持续流 | 固定到达速率的开环发送，核对实际达成事件率 | 消息延迟、排队增长、full text/delta 字节、慢客户端背压 |
| 大正文历史 | 20 万字符附件、长轮次、50/200 次修订、百万级消息 | WAL/TOAST、响应字节、分页、列表投影、长事务 |
| 任务混合 | 文本+图片+视频+批量工作台操作 | 串行阻塞消除、轮询延迟、租约续期、无重复调用/重复扣费 |
| 断线与发布 | 批量断网、重连、停止/强杀单实例后重启 | 无永久 streaming、状态补偿、完整结果一致、撤权生效；一期接受发布期间短暂中断 |
| 画布协作 | 分散 1000 画布和少数热点画布分别测 | 房间同步、快照压缩、帧率、同文档锁竞争 |
| 耐久 | 阶梯每级至少 10 分钟，目标负载 30 分钟以上、混合负载至少 2 小时 | heap/RSS/连接/队列/日志是否持续增长，队列是否能排空 |

上线门槛应事先确定。建议从“受控 mock 下普通读取 P95 < 300ms、受理提交 P95 < 500ms、应用内部流转 P95 < 200ms、5xx < 0.1%、无重复外部提交/扣费、无跨租户数据混用、稳态队列不增长”开始讨论；这些是候选 SLO，不是已达到的指标。真实首 Token 延迟要拆成应用排队、供应商排队、供应商生成和转发四部分。

必须采集：按实例及租户的活跃/等待/拒绝请求、队列年龄、任务 lease 冲突/丢失、event-loop delay、CPU、RSS/heap/外部 buffer、子进程数、WS 连接与发送缓冲/断开码、事件端到端延迟、SQL 次数/P95/锁等待/池等待、WAL 字节/死元组/慢查询/复制延迟、Provider RPM/TPM/429、各阶段超时、外部账单与平台账单差额。现有日志、模型 diagnostics 和画布 performance marks 可以复用，但当前没有完整的生产指标闭环。

## 11. 复现方式

在仓库根目录执行。只读脚本默认使用现有 `MINA_DATABASE_URL`，也可设置 `MINA_AUDIT_DATABASE_URL`；其连接强制只读，并只输出聚合、表元数据和匿名化执行计划。文件名固定为本次审计日期，后续复测应先复制证据目录，以免覆盖基线。

```sh
bun scripts/performance/read-only-audit.ts
python3 scripts/performance/table-usage.py
bun scripts/performance/websocket-microbench.ts
```

数据库写入复现只允许显式指定的本地非 5432 端口集群，不使用业务库 URL；会创建随机 schema，并在 finally 中清理自身 schema。它用真实 repository 和准入代码，不调用真实供应商。应单独运行，不与其他数据库压力任务同时运行。

```sh
MINA_PERF_DATABASE_URL=postgres://ubuntu@127.0.0.1:55439/postgres \
  NODE_ENV=test MINA_SCHEDULER_ENABLED=false \
  bun scripts/performance/isolated-diagnostics.ts
```

本次相关测试使用同一隔离集群的随机 schema；测试日志摘要：92 tests / 325 assertions / 5.67s，47 tests / 394 assertions / 36.76s，合计 139 tests 全通过。没有宣称全仓测试、真实浏览器千人压测或真实供应商压测已完成。
