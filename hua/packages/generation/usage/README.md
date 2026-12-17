# @hua/usage

客户端可从 `@hua/usage/types` 导入 `huaUsage.summary` 的查询类型 `UsageQuery` 和返回类型 `UsageSummary`。

Host service that stores external-call usage records in the local SQLite database and exposes session and time-range summaries over Typert Remote. Usage rows are local runtime data and are not registered for cloud backup.

Generation task settlements produce one idempotent call record. Committed Assistant messages with provider token usage produce one token record keyed by Session event sequence. `hua/generation/call-finished` accepts provider-call records with source, model, metric quantity, reference cost, latency, and outcome. `huaUsage.summary` filters by optional session id and the half-open `[from, to)` time range.
