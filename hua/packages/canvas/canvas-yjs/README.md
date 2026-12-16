# @hua/canvas-yjs

Host provider for authoritative canvas rooms. It restores each room from its latest SQLite snapshot and subsequent Yjs updates, and stores each accepted Host transaction as an append-only update.

Canvas nodes use nested Y.Maps. Prompt and text fields use Y.Text. The provider validates node and edge projections before returning them to callers.

The public Host Canvas Service validates M0 text-node add, update, and move batches before calling the provider's single transaction writer. It also binds a canvas to its first Session in SQLite without replacing a prior binding. Client and Agent callers use the public Canvas Service and never submit a raw Yjs update.

Host 以连接 ID 隔离用户撤销栈，`captureTimeout` 默认 500 毫秒。Agent 的 Yjs UndoManager 按主会话与调用 ID 隔离，同一调用的写入一起撤销。后续写入覆盖相同字段或更改新增节点时，整次调用失效，其他字段的编辑仍然保留。

迁移 v4 把日志中可恢复的 Agent 调用索引到 `canvas_agent_calls`。索引与后续更新同事务写入，在压缩后保留。Host 重启只恢复索引，已知调用返回 `history-cleared`。升级前已压缩且没有日志的调用无法识别。

Stored node schemas reject unknown fields. Adding a persisted field requires a release that reads both old and new data before writing it, or a migration that upgrades stored data first.

Recovery fails closed on a corrupt snapshot, update, origin, sequence, or node projection. The update log remains available for explicit repair.

Migration version 3 adds `changes_json` to new update rows. Rows from earlier migrations retain an empty value and are reported as unavailable history when a caller requests their details. Snapshot compaction invalidates cursors before its `last_seq`. Callers must read a new overview and establish a new cursor.

Host callers resolve the active canvas with `canvasForSession`. A binding can precede Session creation. Text nodes without a frame start to the right of existing content. The `created` result maps only caller-supplied temporary IDs to new node IDs.

Host 配置 `maxFrameBytes` 默认 1 MiB，限制单个未压缩的画布下行 JSON 帧。WebSocket 上下行的 item 使用相同的封装，按当前流的封装字节数、序号和 base64 编码长度计算帧大小。没有封装的载体只计算值。超过预算时，Host 在发送前结束流，客户端用现有镜像的 state vector 重新请求二进制差量快照，再从快照序号订阅。

Host 配置 `ackTimeoutMs` 默认 30 秒。每发送一笔更新后单独等待确认。超时会正常结束订阅，客户端以镜像状态向量重取差量。空闲画布不计时。

卡片定位前调用只读 Remote 方法 `hasNode` 检查目标。画布或节点不存在时返回 `false`。
