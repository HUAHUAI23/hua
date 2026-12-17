# @hua/usage

客户端可从 `@hua/usage/types` 导入 `huaUsage.summary` 的查询类型 `UsageQuery` 和返回类型 `UsageSummary`。

Host service that stores external-call usage records in the local SQLite database and exposes session and time-range summaries over Typert Remote. Usage rows are local runtime data and are not registered for cloud backup.

Committed Assistant messages with provider token usage produce one token record keyed by Session event sequence. Each actual generation start, poll, and remote cancellation produces one hua/generation/call-finished record with its operation type. Unsent tasks and task settlement produce no provider-call record, and the successful result operation may carry the task's reference cost estimate once. huaUsage.summary filters by optional session id and the half-open [from, to) time range, then groups totals by currency and metric so different units are not added together.
