# @hua/canvas

Host Canvas Service Definition shared by the Client Remote Controller, Agent tools and canvas provider. The Host assigns each call origin and owns validation and mutation of canvas data. The Client receives snapshots and submits operations without direct Y.Doc writes.

Host 支持文本、上传、图像、视频、文档引用节点与两类分组。通过 `group` 组合非空、无重复且同父级的节点，`ungroup` 将成员还给原父级。普通组可包含流程组，其他组嵌套均拒绝。分组保留绝对画布坐标，移动不能更改归属。

Host callers resolve the active canvas with `canvasForSession`. A binding can precede Session creation. Text nodes without a frame start to the right of existing content. The `created` result maps only caller-supplied temporary IDs to new node IDs.

`fingerprint` hashes the canonical node and edge projection. `describeChanges` returns bounded per-sequence changes and can exclude a trusted origin author. Cursors invalidated by compaction or rows created before change details were recorded return stable Canvas errors so callers can rebuild their watermark.

`undo` 和 `redo` 按连接回退或恢复一次用户操作，也可指定主会话的一次 Agent 调用。空栈不增加画布序号。

`canUndoAgentCall`、`undoAgentCall` 和 `redoAgentCall` 仅接受画布与调用 ID。Host 按画布主会话匹配已记录的 Agent 写入。未绑定或不匹配返回 `unknown-call`，可撤销返回 `available`，撤销成功返回 `undone`。重做仅在 `already-undone` 状态下执行，成功后返回 `available`。重复撤销、变更被覆盖、Host 重启分别返回 `already-undone`、`superseded`、`history-cleared`。
