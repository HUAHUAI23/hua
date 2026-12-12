# ADR-0004：本地优先的数据，独立的 hua.db

- 状态：已接受（2026-12-12；实体级的归属见 [09 数据归属](../09-data-placement.md)）
- 日期：2026-12-12

## 决定

1. 创作数据（画布、资产、文档、任务、媒体、Agent 会话）以本地为事实来源；订阅云空间的用户会持续备份到云端（ADR-0012）。不做分享与协作。
2. 关系数据存放在独立的 `hua.db`（`node:sqlite`，WAL），不使用 harness 的 `storage-sqlite`（它是 JSON 文档 KV，不适合任务队列与关系查询），也不与 harness 的 Session 日志混在一起。
3. 需要备份的表使用 UUIDv7、`updated_at`、`deleted_at` 墓碑、`rev`、`origin_device_id`，写入时自动记录 `cloud_outbox`（ADR-0012）；媒体使用 sha256 内容寻址。
5. 画布内容以 Yjs 二进制更新存入 hua.db（追加日志 + 快照），JSON 只作为导出格式（见 [09 §4](../09-data-placement.md)）。
6. 本地负责基础的数据安全：每日 `VACUUM INTO` 自动备份、启动完整性检查、媒体回收站。
4. 节点运行态与任务记录存在 SQLite 关系表中，不进 Y.Doc。

## 理由

离线可用、隐私、生成成本由用户承担；云端规模与合规范围最小。
