# @hua/usage

Host service that stores external-call usage records in the local SQLite database and exposes session and time-range summaries over Typert Remote. Usage rows are local runtime data and are not registered for cloud backup.

Generation task settlements produce one idempotent call record. Committed Assistant messages with provider token usage produce one token record keyed by Session event sequence. `hua/generation/call-finished` accepts provider-call records with source, model, metric quantity, reference cost, latency, and outcome. `huaUsage.summary` filters by optional session id and the half-open `[from, to)` time range.
