# 整个性能优化分支的发布核对

本文记录提交前的审查状态；后续 Git 提交不表示已经部署、迁移或通过千路容量验收。真实库采样和专用线上诊断资料仅保留在本地，最终纳入仓库的文件以 Git 提交记录为准。

2026-09-27。当前分支 `lokk`，本地 HEAD 与本地 `main` 均为 `6a5e31f`，优化仍在工作区，尚未提交。采样时有 120 个已跟踪文件修改、119 个未跟踪文件，包含业务代码、测试、配置、文档和证据；并不是 239 个业务实现文件。完整路径见 [逐文件清单](branch-change-inventory.md)，哈希见 [审查快照](evidence/branch-release-inventory.json)。本次审查文件在快照采集后生成，不计入上述数量。

**发布结论：不能只替换代码直接正式上线；当前也未达到 1000 人同时生成的验收要求。** 一期采用单实例本身不是这次拒绝给出上线承诺的原因，不要求先引入 Redis/MQ。数据库升级、前后端协议同步、发布工具准备和已观测到的容量问题需要分别处理。

本次核对只读取本地代码和已保存证据，没有连接生产数据库、执行业务库迁移、部署或调用真实 AI。线上精确 commit 仍未知，下面是当前优化工作区相对本地基线的变更，不能保证已经列出线上更早版本升级至今的所有历史迁移。

## 实现范围

| 范围 | 主要入口 | 当前实际改动 |
| --- | --- | --- |
| 任务执行、取消与恢复 | `modules/tasks/tasks.service.ts`、`tasks.drizzle-repository.ts`、`lifecycle.ts`、新增 `provider-receipt.ts` | 可用槽位内领取；私有执行权和续租；条件状态更新；提交意图及结果回执；已知结果只恢复保存；取消/失败退款的事务一致性 |
| 调度及媒体处理 | `app/background-scheduler.ts`、任务 providers/output、`remote-media-fetcher.ts`、新增 HTTP/process 工具 | 启动与轮询独立有界池；本地调用中止；HTTP 体积、媒体读取与抽帧期限保护。尚未实现执行槽位释放后的立即补领 |
| 聊天持久化与恢复 | `modules/chat/chat.service.ts`、`chat.drizzle-repository.ts`、新增 `assistant-run-recovery.ts`、`coalescing-step-writer.ts` | 历史分页；预览合并落盘；独立心跳；崩溃后的未知请求不自动重发，完整已保存回复继续本地持久化 |
| 聊天流和前端 | 新增 `live-chat-stream.ts`、contracts 的 `stream-text.ts` / `step-event-buffer.ts`、前端 agent-chat hooks/cache/timeline | 增量协议 v2、尝试与序号、有界尾部快照、步骤事件及浏览器更新合并、缺失消息恢复 |
| WebSocket 与单实例停机 | 新增 `server-lifecycle.ts`、`realtime-socket-budget.ts`；API/Docker 入口、Yjs room、重连 hooks | 连接/缓冲/入站预算；慢连接断开；退避重连；停止接单及领取、排空、画布落盘、最后关闭数据库。事件总线仍为进程内 |
| 附件正文独立存储 | 新增 `attachment-text.repository.ts`、Drizzle 实现、`script-attachment-storage.ts`；聊天/剧本服务及预览组件 | 正文独立保存、消息和轮次保存引用、预览按需读取、权限及正文完整性验证、旧数据迁移与恢复 |
| 剧本事件与状态轮询 | 新增 `script-event-stream.ts`、`checks-polling.ts`；runtime 仓储、routes、hooks | 事件分页补读；运行中状态只查阶段必要字段；终态仍返回完整稿件；轮询退避及取消 |
| 剧本 Token 与失败续生成 | StepRunner、validation 仓储、模型网关、共享错误分类、前端 `step-retry.ts` | 取消本地累计 Token 拦截、服务商超限提示、内部调用前错误分类、已完成集复用、严格重复参考去重 |
| 配置、测试与审查工具 | `.env.example`、`config/env.ts`、`scripts/test-offline.py`、`scripts/performance/`、测试及文档 | 并发/停止等配置、无外网测试、临时 PostgreSQL、mock 服务负载、浏览器验证及源码指纹 |

API 路径均在 `apps/api/src/` 下。更详细的分批证据见 [实施记录](implementation-status.md)；早期批次说明代表当时状态，当前负载结论以 [mock 测评](mock-load-assessment.md) 为准。

## 数据库结构：修改 1 张表，新增 2 张表

依据 [schema.ts](../../apps/api/src/db/schema.ts) 和三个手写升级入口核对。

| 表 | 结构变化 | 用途 |
| --- | --- | --- |
| `tasks` | 新增可空 `lease_token text`、`lease_expires_at timestamptz`；新增 `tasks_execution_lease_idx(status, lease_expires_at)`；新增两个租约字段必须同时为空或同时非空的 CHECK | 防止过期执行者写回、重复领取和取消状态被覆盖 |
| `task_provider_receipts`，新增 | `task_id` 主键并引用 tasks；`account_id` 外键；`submission_token`；文本 `state`；`result`、`finalized_output`、`processed_output` 三个 JSONB；创建/更新时间；状态及结果一致性 CHECK | 保存提交意图、服务商结果及本地处理进度，避免恢复时重复付费提交 |
| `attachment_texts`，新增 | `id` 主键；account/media 外键；来源/正文哈希、解析器、字数、页数、`text` 正文及创建时间；来源组合索引；长度、页数和哈希 CHECK | 聊天与剧本共用的不可变附件正文 |

没有删表、删列或新增数据库枚举。以上共新增 2 个显式普通索引；两张新表的主键还会建立主键索引。回执表使用文本状态加 CHECK，不是数据库 enum。

这是手写增量升级脚本，不是新增的 Drizzle 版本迁移文件；API 启动不会自动执行它们，不能仅根据“没有 Drizzle 迁移文件”推断无需升级。

在**备份、停止旧 API/调度器及其他写入端、核对目标数据库后**，从包含完整源码和依赖的仓库根目录执行：

```sh
bun --filter @mina/api db:upgrade:task-execution
bun --filter @mina/api db:upgrade:task-provider-receipts
bun --filter @mina/api db:upgrade:attachment-texts
```

这些命令是真实写库操作，本次未执行。新代码依赖上述结构；仅发布新 API 而不升级数据库，会在相关任务和附件查询/写入时失败。应先在生产库副本上核对和演练，不能使用 reset/drop/full-schema 初始迁移代替定向升级。

## 另有旧 JSONB 数据迁移

建表默认不改旧正文。旧数据正文分离是独立步骤：

| 存量位置 | 迁移前后 |
| --- | --- |
| `chat_message_parts.content` | 文件 `extracted` 正文移入新表，片段保留 `extractedRef` |
| `script_session_messages.body` | 附件 `text` 改为 `textRef` |
| `script_generation_rounds.record` | 附件 `text` 改为 `textRef`；目标草稿和校验快照不在本次拆分范围 |

在停止所有写入的维护窗口，从 `apps/api` 目录分别执行：

```sh
bun run db:upgrade:attachment-texts --backfill-chat --writers-stopped
bun run db:upgrade:attachment-texts --backfill-script --writers-stopped
```

新 API 兼容旧内嵌正文，因此 backfill 可安排在另一个停止写入的窗口；未迁移的历史记录不会获得减重收益。`--writers-stopped` 仅表示操作人已停写，不会自动停服务。迁移逐页提交、可重跑，不能当作一个全库原子事务。它不补写旧步骤名称、不调用模型，也不自动清理正文表。

如果要退回不识别正文引用的旧版，必须用本版本恢复脚本处理所有已使用引用的数据，包括新版本上线后新写的数据，不能只回滚镜像：

```sh
bun run db:upgrade:attachment-texts --restore-script --writers-stopped
bun run db:upgrade:attachment-texts --restore-chat --writers-stopped
```

恢复前仍需停写并核对备份；正文表保留。完整步骤和旧任务未知提交的处理边界见 [操作记录](implementation-runbook.md)。

## 当前发布缺口与容量证据

1. **发布内容尚未固化。** `lokk` 没有相对本地 main 的新提交；直接推送已有提交不会包含工作区优化，新仓储和升级入口中还有未跟踪文件。需要将完整代码与脚本纳入一个可追踪的发布版本。
2. **当前 Docker 运行镜像缺少三个新升级 CLI。** [Dockerfile](../../Dockerfile) 运行阶段只复制了原来的 `upgrade-sms-auth.ts` 与 `upgrade-system-settings.ts`。可从完整源码的独立迁移环境升级，也可先补齐镜像中的新入口；目前不能假定在运行容器内执行新增 package scripts 会成功。现有 workspace 检查只检查 package.json 的 COPY，不能发现这个缺口。
3. **前后端必须配套。** 聊天流协议已变为 v2，附件改为正文引用；还包含新的错误阶段及可选预算字段。单实例维护窗口应停止旧版本、完成结构升级后启动配套 API/Web，并刷新旧浏览器页面，避免继续运行旧客户端。
4. **千路生成已观测失败，尚未修复。** 独立凭据通道 1000 路同时输出，两次分别有 137/149 路续租失败；自然进入的 1000 请求虽全部完成，活动峰值只有 130、首字 P95 约 64 秒。平台共享通道的默认 4 路运行/64 等待使 1000 次申请中 916 次内部限流失败；这不是供应商扣费或 Token 配额返回的 429。
5. **短任务调度仍有空槽等待。** 生产默认 5 秒 Cron 的 20 个 100ms mock 任务终态 P95 约 21.5 秒。当前未实现释放槽位后立即补领。加速调度的压测吞吐不能当作生产默认吞吐。
6. **完整生产验收仍有缺口。** 现有证据没有覆盖生产体量副本迁移、正式登录/代理完整链路、大画布和长历史混合负载、两小时耐久及真实上游行为。媒体全局资源公平调度、未知提交人工对账和保留期等也未完成。已通过的单元、集成和局部浏览器测试不能替代这些范围。

本次重新比对了压测保存的 10 个 API 核心源码哈希：聊天服务/仓储/流、任务服务/仓储/生命周期、供应商准入队列、停机、WS 预算及 DB schema 均与压测时相同。因此近期剧本 Token 修复不能被解释为已经解决上述聊天容量问题。最新 Token 专项有 191 项不同测试通过，见 [专项证据](evidence/token-recovery-verification.json)，该计数不是全分支最新全量上线验收。

## 发布建议

先进入预发布环境：固化版本和迁移工具，备份并在副本演练结构升级、正文迁移及恢复，验证配套镜像和浏览器，再用 mock 验证本次实际准备开放的并发、等待时间、续租错误及积压恢复。

如果目标仍是 1000 人同时 AI 生成，应先修复准入/数据库积压/续租和任务补领，再复跑对应场景。若一期只开放低并发试用，也需要先明确并验证该并发范围；本次 500 路短时 mock 成功不能直接被当作生产安全阈值。全程可以继续使用无付费 mock，无需用环境中的聊天 API 压测。
