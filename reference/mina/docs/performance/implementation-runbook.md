# 一期整改的测试与迁移操作

当前是逐批实现阶段，完整范围与尚未完成的验收见 [执行记录](implementation-status.md)。此文件的迁移命令供最终发布使用，本次未执行到业务数据库。

## 不调用真实 AI 的测试

在仓库根目录运行，需要 Linux、bubblewrap、Bun 和 PostgreSQL 本地程序。隔离不可用则直接失败，没有回退到真实环境的路径。

```sh
python3 scripts/test-offline.py apps/api/src/modules/tasks
python3 scripts/test-offline.py apps/api/src/modules/chat
python3 scripts/test-offline.py apps/api/src/app/background-scheduler.test.ts apps/api/src/modules/storage
python3 scripts/test-offline.py apps/api/src/test/offline-isolation.test.ts
python3 scripts/test-offline.py --typecheck-api
```

入口清空继承环境，禁用 Bun 自动环境加载及应用 dotenv 加载，遮蔽根目录、apps、packages 下的环境文件；在只有 loopback 的独立网络命名空间创建临时 PostgreSQL。PID 命名空间随入口退出回收子进程。测试数据库含合成数据，各数据库套件使用随机 schema。

本地 HTTP/WS 假供应商仍可正常运行；外部网络不可达。它没有修改当前工作区的真实环境文件或业务数据库。

现有微基准也可在相同隔离下运行：

```sh
python3 scripts/test-offline.py --script scripts/performance/isolated-diagnostics.ts
python3 scripts/test-offline.py --script scripts/performance/websocket-microbench.ts
```

任务/JSONB 诊断的修改后输出写入 `evidence/isolated-diagnostics-current.json`，保留原始缺陷证据。WS 微基准仍是局部微基准，不能代替鉴权、应用业务、持久化、浏览器及耐久验收。

## 任务执行权和供应商回执迁移

新增：`tasks.lease_token`、`tasks.lease_expires_at`、成对空值约束、状态/租约索引。业务重试继续使用 `next_retry_at`，不再用它充当执行租约。私有 token 不出现在任务 JSON 接口中。

最终发布时先停止旧 API/调度进程并备份数据库，再在 API 的目标数据库配置下执行：

```sh
bun --filter @mina/api db:upgrade:task-execution
bun --filter @mina/api db:upgrade:task-provider-receipts
```

第二个命令增加 `task_provider_receipts`，保存提交意图、供应商回执、媒体保存结果及后处理结果；不向旧 running 任务伪造“尚未提交”的证明。这两个升级均可重复执行，必须先于新 API 启动完成。

然后启动新版本并验证任务领取、取消、轮询与持久状态。已有 `running` 任务有供应商 ID 时继续查询；无 ID 且无成功回执时进入未知提交状态，不能一律重置为 queued 重提。正常的新提交会先保存意图。

成功结果的本地恢复复用回执，不重发生成。未知提交目前每 60 秒检查本地回执，仍受运行期限限制；人工对账入口和回执保留期尚待实施。不要把未知提交直接作为“供应商未扣费”处理。取消/失败与本地预占退款已使用同一事务，但本地退款不等于供应商退款。本地请求已支持中止，可用取消回调的等待已限制；当前模型适配器尚未实现供应商远端取消 API，不能承诺外部任务已经停止。

回退先停止新进程，保留新列、回执表和数据，再恢复兼容版本；不要为了回退删除任务、执行权列或待对账回执。原旧版本仍有执行权缺陷，回退不构成生产稳定性验收。

并发初值在 `.env.example`：`MINA_TASK_START_CONCURRENCY=4`、`MINA_TASK_POLL_CONCURRENCY=8`。它们是进程内资源预算，需在最终 mock 容量验收后调整，不代表真实供应商额度。

单次执行预算由 `MINA_TASK_EXECUTION_TIMEOUT_SECONDS` 配置，未设置时为供应商 HTTP 超时加 120 秒；取消回调的等待预算 `MINA_TASK_CANCEL_TIMEOUT_SECONDS` 默认 5 秒。HTTP JSON 请求与响应体上限 16 MiB，抽帧每次最多 60 秒，单次视频下载上限沿用 `MINA_MEDIA_UPLOAD_MAX_BYTES`。这些限制先控制单次资源，整体媒体并发、公平排队和实测生产参数仍待后续验收。

第三批的额外检查也必须使用隔离入口：

```sh
python3 scripts/test-offline.py apps/api/src/lib/http/abortable-response.test.ts apps/api/src/lib/process/run-command.test.ts apps/api/src/modules/tasks/providers/provider-cancellation.integration.test.ts apps/api/src/modules/tasks/providers/provider-control.test.ts
```

## 单实例停止与恢复

默认运行一个 API 业务进程。API 入口和 Docker 的 web/API 合并入口均处理 SIGTERM/SIGINT：停止新请求和领取，关闭 WS（1012），等待已有工作，保存画布，最后关闭数据库。`MINA_SHUTDOWN_GRACE_SECONDS=30` 控制第一阶段等待；后续中止、画布、原生连接和数据库各自有最多约 5 秒的收尾预算，因此默认容器至少给 60 秒。增大应用等待时同时增大容器停止超时。

`GET /api/health/live` 表示进程仍在服务；`GET /api/health/ready` 表示接受工作。停机后 readiness 返回 503 或监听已关闭；普通请求若仍到达处理器会得到 503 和 Retry-After。健康检查不会访问 AI，也暂不代表数据库可用、队列没有积压。

正常退出码为 0；不得不超时中止或收尾失败时为 1，应检查生命周期日志。已确认的任务回执和已保存聊天结果继续复用。第五批已关闭聊天强杀后的自动重发：过期运行没有完整持久回复时标记 `CHAT_RUN_INTERRUPTED`，只能由用户主动重试；有完整回复时只继续本地保存。无法确认的远端用量仍需对账。单实例发布期间存在不可用窗口，不以本次实现承诺无损发布或真实供应商不重复计费。

画布更新先落日志，再广播；停机合并失败仍保留更新日志，新实例可以重放。大量房间的合并可能超过收尾预算，应记录非零退出并在容量验收中测定，不能只因少量房间测试通过就提高到 1000 用户承诺。

本批验证入口：

```sh
python3 scripts/test-offline.py apps/api/src/app/server-lifecycle.test.ts apps/api/src/app/server-lifecycle.integration.test.ts apps/api/src/app/server-entrypoints.integration.test.ts
python3 scripts/test-offline.py apps/api/src/modules/chat/chat.service.test.ts apps/api/src/modules/workflows/collaboration/workflow-yjs-room.service.test.ts
```

入口测试启动真实 API/Docker 启动脚本的本地子进程，只请求 readiness，发送 SIGTERM 后检查退出；不启动真实生成或访问外网。另有本地 WS 异步写入、忽略中止的请求、真实 PostgreSQL 关闭顺序及画布重建验证。没有对运行中的业务实例发送停止信号。

## 聊天强杀和未知结果恢复

运行状态先于生成写入数据库；恢复不能把 `running` 解释为“供应商还没接到请求”。没有完整回复的 stale 运行会失败并保留人工重试入口，即使实际崩溃发生在调用前，也不会猜测性重发。完整回复沿用现有 `generated_response`，恢复仅继续本地保存，并重置本地保存期限，仍受尝试次数上限约束。

旧版本已入队的重试，如果有错误标记且没有完整回复，也按未知结果处理；定期恢复和直接领取都有保护。领取每次最多处理 50 条旧记录，再由调度继续推进。用户点击重试会清除旧错误标记并开始新尝试，这可能产生新的供应商费用。明确 429 拒绝保留当前模型调用内的有界重试；网络、超时、5xx 不自动重发；整个聊天链只有已有完整回复时才自动恢复。

本批没有数据库结构变更；错误码和中英文提示需要前后端配套发布。使用旧版本回退会重新引入未知请求自动重发风险，回退前应先停止调度并核对遗留状态。

```sh
python3 scripts/test-offline.py apps/api/src/modules/chat/chat-crash-recovery.integration.test.ts apps/api/src/modules/chat/chat-reliability.integration.test.ts
python3 scripts/test-offline.py apps/api/src/modules/agent/core/runtime/protocol-completion.test.ts apps/api/src/modules/agent/core/runtime/llm-stream.test.ts
```

强杀测试使用真实子进程、临时 PostgreSQL 和本地 HTTP 假供应商，在“请求已到达但结果未保存”和“完整结果已保存但消息未提交”处发送 SIGKILL。分别用平台和 BYOK 来源标记验证公共恢复路径，检查恢复后模型调用次数为零；没有验证真实供应商鉴权、扣费或原生幂等。恢复会等待运行过期或超过期限，未引入进程存活探测。此测试不是并发容量证明。


## 实时连接预算与事件回放

生产 WS 必须使用 `ServerLifecycle.websocket`，不可重新换回裸 Hono handler，否则会绕过发送与入站预算。API 和 Docker 现已共用该入口。当前阈值定义于 `apps/api/src/lib/http/realtime-socket-budget.ts`；`lifecycle.realtime.snapshot()` 提供连接数、累计/峰值原生缓冲、入站在途数/字节、拒绝数和发送字节，未添加用户 ID 等无限增长标签。尚未接入统一监控导出。

过载连接用 1013 关闭；过大帧用 1009。普通事件客户端在 1009 后刷新 HTTP 状态并停止反复重连，在 1013 后随机退避重连。丢失的工作流/聊天终态通过 HTTP 持久状态恢复，剧本按客户端已接收的 sequence 分页补读，Yjs 仍使用状态向量同步。第七批已提供聊天运行中的有界尾部快照，详见下节；Yjs 重连策略仍待处理，不能把断开保护或尾部快照当成无损中间 Token 回放。

剧本 HTTP 事件调用方需要处理 `nextSequence`：继续请求 `?sinceSequence=<nextSequence>&limit=100`，直到响应没有 nextSequence。WS 自行以 50 条每页补读。此次不删除历史事件、不修改表和索引；未来引入保留期时必须补游标窗口/快照协议。

```sh
python3 scripts/test-offline.py apps/api/src/app/realtime-backpressure.integration.test.ts apps/api/src/lib/http/realtime-socket-budget.test.ts apps/api/src/modules/screenwriting/script-event-stream.test.ts
python3 scripts/test-offline.py --script scripts/performance/realtime-browser.ts
```

浏览器入口使用已安装的本地 Chromium（`/home/ubuntu/.cache/ms-playwright`），不下载依赖、不启动真实供应商；若未安装则明确失败。使用全新临时 profile，并随隔离进程清理。当前 browser probe 验证生产 hooks 与本地合成 WS 的行为，不含真实登录链路或完整页面性能。

实现时核对了 [Bun WebSocket 背压语义](https://bun.sh/docs/runtime/http/websockets) 和 [Chrome Headless 启动方式](https://developer.chrome.com/docs/automation-and-testing/headless)，并以当前本地 Bun 1.3.11 / Chromium 149 实际行为验证；不把文档默认值当成本项目的容量结论。


## 聊天协议 v2 发布和复验

前后端同步部署，采用一期单实例的停止旧进程、启动新版本方式，并刷新已经打开的浏览器页面。新客户端要求 connected/delta/snapshot 的 protocol 为 2；旧客户端无法解析新增量，不能只更新其中一端后继续使用旧页面。没有新增聊天数据库迁移；前面任务执行权/回执迁移的要求仍成立。

`chat.message.delta` 的 offset 是本次尝试中已发布的 UTF-16 长度，sequence 从 1 递增；快照包含相同运行/尝试、最新序号、保留起点、总长度及最多 20000 单元的尾部。正常完成以持久消息为准，前端不得把尾部快照当作完整文档保存。新 HTTP `GET /api/chat/threads/:threadId/messages/:messageId` 按原线程权限校验，仅供消息恢复/按需读取；它不会调用模型。

活动预览在本进程内保留，退出/取消/终态释放；1024 是预览条目保护阈值，不是允许 1024 路 AI 调用的容量配置。缺序补读每连接只允许一个在途 HTTP；超过 8 个待处理消息时关闭重连，补读失败每秒再试且每次 10 秒超时，关闭连接会中止请求。重连历史刷新也有 10 秒预算。真实 AI 的全局公平准入和完整 UI 性能仍需后续实施；内部步骤事件发送及前端合并已在第八批接入，见下节。

```sh
python3 scripts/test-offline.py apps/api/src/modules/chat apps/web/src/features/workflow-canvas/agent-chat
python3 scripts/test-offline.py --script scripts/performance/chat-stream-browser.ts
python3 scripts/test-offline.py --script scripts/performance/realtime-browser.ts
```

新浏览器结果写入 `evidence/chat-stream-browser.json`；普通事件回归现在写入 `evidence/realtime-browser-current.json`，第六批原 `realtime-browser.json` 保留。两个入口仍只连接本地假数据。没有使用环境中的聊天 API，网络隔离不允许出站访问真实服务。

缓存合并依据当前 [TanStack Query structuralSharing 文档](https://tanstack.com/query/latest/docs/framework/react/reference/useQuery) 与本地竞态测试实现。关联查询依据 [Drizzle 自定义 SQL 文档](https://orm.drizzle.team/docs/sql) 并核对本地生成 SQL；语法文档不能代替真实数据库的租户/尝试一致性测试。


## 内部步骤事件与历史时间线

步骤预览在服务端和浏览器各按 50ms 合并，服务端生命周期事件及时发送。64 个待处理步骤达到上限会先刷新，故它是内存保护，不是每秒包数的承诺。模型运行器原有约 80ms 节流，保持不变；数据库预览合并也独立于 WS 合并。取消、断线、卸载释放缓冲和计时器。

新步骤事件包含 attempt；前端兼容旧事件的序号区间，并以尝试和每步骤序号拒绝迟到更新。持久消息身份与步骤快照共同用于重连恢复；正文增量更新不能把上一轮的 runTimeline 带入新尝试。时间线缓存依赖不可变的查询对象：修正历史数据时提供新对象，不能原地修改已经写入 React Query 的快照。

```sh
python3 scripts/test-offline.py apps/api/src/modules/chat/chat-step-events.test.ts apps/api/src/modules/chat/chat.service.test.ts apps/web/src/features/workflow-canvas/agent-chat
python3 scripts/test-offline.py --script scripts/performance/chat-step-browser.ts
```

浏览器结果写入 `evidence/chat-step-browser.json`，保留第七批两个浏览器证据文件。该入口使用本地模拟步骤、实际服务端/前端合并器及实际 hook/store；它没有渲染完整生产画布，也不是千用户压测。真实聊天、图片、视频 API 不参与任何上述验证。


## 聊天附件正文迁移与回退

第九批新增 `attachment_texts`，这轮**需要数据库结构升级**。前面“不新增聊天迁移”描述针对第七、八批，不能覆盖本批。只提供迁移及隔离验证，本次没有对业务库执行以下操作。

1. 准备可恢复的数据库备份，确认正文迁移所需磁盘/WAL 余量。采用一期单实例维护窗口，停止 API/worker/其他写入端，确保只有一个迁移进程。
2. 在 `apps/api` 目录执行 `bun run db:upgrade:attachment-texts`：只创建表、约束和来源索引，原聊天正文不变。也可由已审查的统一 schema 发布流程建立等价结构；不要同时运行两种迁移方式。
3. 执行 `bun run db:upgrade:attachment-texts --backfill-chat --writers-stopped`。参数表示操作者已经停止写入，并不会替你停止服务。每页默认 25 条；输出成功页计数和最后片段 ID。正文从现有数据库复制，不读取原文件、不调用模型、也不补写步骤名称。失败页回滚，修复所报告行后可从头重跑；会跳过已经只有引用的行。
4. 部署配套 API/前端，刷新旧页面。新 API 的读路径同时支持旧内嵌正文和新引用，生产依赖统一注入正文仓储。存量未迁移消息仍携带全文，只有完成 backfill 才能让这些历史页减重。
5. 抽检历史附件预览、共享访问权限、准备与发送、模型输入构造。上述自动验证全部使用本地假数据；上线人工验证是否允许真实生成由实际发布安排决定，本次不会调用真实 API。

需要回退到不理解引用的旧版本时，先再次停止所有写入端，使用**本版本迁移代码**执行 `bun run db:upgrade:attachment-texts --restore-chat --writers-stopped`，确认完成后再切换旧 API/前端。恢复会按哈希、UTF-16 字数、页数和归属验证正文，并将其放回当前消息片段；其他元数据保留。缺少或损坏的正文会阻断该页，不能跳过后宣称回退完成。正文表保持原样，不自动删表，不删除媒体或历史记录。单个事务失败只撤销该页，整个多页操作不是一个大事务；如需整体回退应运行 restore，而不是仅回滚代码。

建表与迁移都会产生 WAL；旧 JSONB 的空间回收取决于后续数据库维护，这里不自动执行 `VACUUM FULL`。正文缓存可由上传准备产生，未发送附件也可能留下记录；本批不启用自动清理，保留期、引用扫描和账户配额需要后续实现。第九批迁移覆盖 `chat_message_parts` 中的文件提取；第十批增加剧本入口，见下节。

离线复验：

```sh
python3 scripts/test-offline.py apps/api/src/modules/chat apps/api/src/modules/media/attachment-texts.integration.test.ts apps/api/src/modules/agent/core/runtime apps/api/src/test/offline-isolation.test.ts
python3 scripts/test-offline.py apps/api/src/modules/media/attachment-texts.integration.test.ts apps/api/src/modules/collaboration/collaboration.routes.test.ts apps/web/src/features/workflow-canvas/agent-chat apps/web/src/lib/document-text.spec.ts
python3 scripts/test-offline.py --script scripts/performance/chat-attachment-browser.ts
```

浏览器结果为 `evidence/chat-attachment-browser.json`；不复写前几批浏览器样本。该验证没有千用户并发或生产数据库数据。清理与过期响应处理依据 [React Effect 文档](https://react.dev/reference/react/useEffect)，批次事务的连接与回滚语义核对了 [Postgres.js 事务文档](https://github.com/porsager/postgres#transactions)；实际行为由临时 PostgreSQL 与本地 Chromium 验证。


## 剧本附件迁移与回退

沿用第九批 `attachment_texts` 表，无额外表结构变更；尚未安装该表时先运行默认建表命令。所有操作仍只提供代码和临时数据库验证，未执行到业务库。

停止全部写入端、备份并确认 WAL/磁盘余量后，在 `apps/api` 运行：

```sh
bun run db:upgrade:attachment-texts --backfill-script --writers-stopped
```

聊天与剧本是独立动作，不能在一次调用中组合多个 backfill/restore 标志。剧本先处理会话消息再处理生成轮次，每页默认 10 行；数据来自库内旧正文，不调用聊天 API 或读取源附件文件。单页失败整体回滚，先前成功页保留，修复后可从头重跑。归属、来源哈希、正文哈希、长度或页数不一致时停止，不能跳过后认定迁移完成。轮次目标正文和校验快照没有随本迁移拆分。

回退旧版前使用本版本代码、停止写入并执行：

```sh
bun run db:upgrade:attachment-texts --restore-script --writers-stopped
bun run db:upgrade:attachment-texts --restore-chat --writers-stopped
```

需恢复所有已使用引用的功能范围后再回退 API/前端，包括新版写入的消息。正文表保留；单页事务并不代表整个双阶段迁移原子完成。部署配套前后端后刷新浏览器，检查历史预览和编辑附件关联。剧本历史预览可读取已保存正文，新生成/重试仍要求源媒体处于可用状态。

第十批修复原生 Postgres.js CLI 的 JSON 参数重复序列化，实际 CLI 和 Drizzle 两条入口均已验证对象类型及往返恢复。离线复验：

```sh
python3 scripts/test-offline.py apps/api/src/modules/screenwriting apps/api/src/modules/media/attachment-texts.integration.test.ts apps/api/src/modules/chat/chat-document-storage.test.ts apps/web/src/features/screenwriting apps/api/src/test/offline-isolation.test.ts
python3 scripts/test-offline.py --script scripts/performance/script-attachment-browser.ts
```

浏览器证据写入 `evidence/script-attachment-browser.json`。这些检查使用本地模拟响应和临时数据库，不能代替千用户容量验收。


## 阶段状态轮询发布与复验

本批无需新增数据库迁移，前面任务回执、附件正文的迁移要求不变。工作台状态 hook 请求 `GET /api/scripts/:id/stages/:stage/checks?view=poll`；不带参数仍返回完整检查，其他 `view` 值拒绝。运行中 `detail=progress` 表示未加载校验/草稿，`stale=true` 是保守的不可确认状态，不能解释为已经发现正文变更。阶段不再运行时返回 `detail=full` 并重新计算原有过期判断和可执行操作。接口按账户/剧本/阶段读取，响应 `Cache-Control: no-store`。

默认完整接口用于明确需要完整检查的操作；轻量状态不是文档或校验快照备份。单实例升级后刷新页面，配套客户端启用轻量查询；旧客户端继续使用完整接口，功能兼容但没有轮询减重收益。

正常运行轮询约 1.5–2 秒，错误退避带随机间隔；401/403/404 和确定的参数错误不持续重试。单次请求 10 秒，超时后按退避或用户刷新恢复，切换和卸载会取消请求。浏览器取消不能保证终止已发出的数据库查询。查询取消语义依据 [TanStack Query 文档](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation)，SQL 投影核对 [Drizzle partial select 文档](https://orm.drizzle.team/docs/select) 并由实际 SQL 日志验证。

```sh
python3 scripts/test-offline.py apps/api/src/modules/screenwriting apps/web/src/features/screenwriting apps/api/src/test/offline-isolation.test.ts
python3 scripts/test-offline.py --script scripts/performance/script-checks-browser.ts
```

浏览器使用已有本地 Chromium，不下载程序、不读取真实凭据、不调用真实聊天 API。结果写入 `evidence/script-checks-browser.json`。本批未执行生产压测或业务库操作；完整目标草稿/校验快照仍由原记录保存，生成时写放大与终态大响应尚需后续改造。
