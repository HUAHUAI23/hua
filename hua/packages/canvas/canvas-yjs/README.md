# @hua/canvas-yjs

Host provider for authoritative canvas rooms. It restores each room from its latest SQLite snapshot and subsequent Yjs updates, and stores each accepted Host transaction as an append-only update.

Canvas nodes use nested Y.Maps. Prompt and text fields use Y.Text. The provider validates node and edge projections before returning them to callers.

The public Host Canvas Service validates M0 text-node add, update, and move batches before calling the provider's single transaction writer. It also binds a canvas to its first Session in SQLite without replacing a prior binding. Client and Agent callers use the public Canvas Service and never submit a raw Yjs update.

Each room tracks Agent transactions by call ID in a Host-memory Yjs UndoManager. `undoAgentCall` persists the undo update and reports `undone`; a restarted provider reports `history-cleared`, a later edit reports `superseded`, and a repeated undo reports `already-undone`. Client remotes expose only the target canvas and call ID, so callers cannot choose an author or Session identity.

Stored node schemas reject unknown fields. Adding a persisted field requires a release that reads both old and new data before writing it, or a migration that upgrades stored data first.

Recovery fails closed on a corrupt snapshot, update, origin, sequence, or node projection. The update log remains available for explicit repair.

Migration version 3 adds `changes_json` to new update rows. Rows from earlier migrations retain an empty value and are reported as unavailable history when a caller requests their details. Snapshot compaction invalidates cursors before its `last_seq`. Callers must read a new overview and establish a new cursor.

Host callers resolve the active canvas with `canvasForSession`. A binding can precede Session creation. Text nodes without a frame start to the right of existing content. The `created` result maps only caller-supplied temporary IDs to new node IDs.

Host 配置 `maxFrameBytes` 默认 1 MiB，限制单个未压缩的画布下行 JSON 帧。WebSocket 上下行的 item 使用相同的封装，按当前流的封装字节数、序号和 base64 编码长度计算帧大小。没有封装的载体只计算值。超过预算时，Host 在发送前结束流，客户端用现有镜像的 state vector 重新请求二进制差量快照，再从快照序号订阅。

Host 配置 `ackTimeoutMs` 默认 30 秒。每发送一笔更新后单独等待确认。超时会正常结束订阅，客户端以镜像状态向量重取差量。空闲画布不计时。
