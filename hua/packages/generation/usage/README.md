# @hua/usage

生成模型用 `UNPRICED` 表示未知价格。账本记录实际调用和数量，将币种和金额留空。同一提交尝试按回执 ID 去重，零元报价仍按原币种记零。

后台模块通过 `ctx.huaUsage.registerReservations` 登记按会话读取预留的函数。Host 的 `runReservations` 同时返回对应调用已入账的分笔金额，策略按同一币种扣除这部分。

客户端可从 `@hua/usage/types` 导入 `huaUsage.summary` 和 `huaUsage.breakdown` 的查询与返回类型（`UsageQuery`、`UsageSummary`、`UsageBreakdownQuery`、`UsageBreakdown` 等）。

Host service that stores external-call usage records in the local SQLite database and exposes session and time-range summaries over Typert Remote. Usage rows are local runtime data and are not registered for cloud backup.

Host 可用 `recordUsage(ctx, input)` 单独写入用量，或在已有写事务中调用 `recordUsageInTransaction(db, input)`，将用量与运行终态一起提交。两者都按 `callRef` 去重。

Host 通过 `huaUsage.generationCharges(sessionId, taskIds)` 读取本会话指定生成任务的入账参考费用。缺少回执时标记金额待核实，币种不同不合计。

Host 的 `pendingTaskCosts(ctx, sessionId)` 读取该会话仍在途的生成估价，排除同一次提交已入账的费用，包括实际金额为零的回执。恢复时按任务 ID 和提交次数识别旧版 start、poll 已入账记录，重复回执不再收费。

用量服务启动时重放未入账的生成回执，查询会话预留时也会重试该会话的回执。失败时按同一次提交的在途估价与待入账实收的较大值占用额度。调用方应在查询预留之后读取用量汇总。

每次提交的 LLM 尝试通过 `assistant/message` 或 `assistant/attempt` 记录用量。同一会话事件序号只写入一次，重试产生独立的事件记录。优先采用上游报告的总 token 数。没有总量时，合计已报告的未缓存输入、缓存读写与输出。推理 token 已包含在输出中。失败尝试使用当前请求的路由归属，缺少路由或用量时不写入。没有明确失败或取消的终止原因时，结果记为 `unknown`。

Each actual generation start, poll, and remote cancellation produces one hua/generation/call-finished record with its operation type. Unsent tasks and task settlement produce no provider-call record, and the successful result operation may carry the task's reference cost estimate once. huaUsage.summary filters by optional session id and the half-open [from, to) time range, then groups totals by currency and metric so different units are not added together.

用量页以 `daily: true` 请求本地自然日、来源与模型分组的调用数。任务按最后一次调用归属日期，仅统计已交付的输出文件。无任务的成功记录按图片或视频件数计，不把时长换算为条数。
