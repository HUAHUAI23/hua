# @hua/tool-canvas

`canvas_read` reads a bounded summary or selected node details from the canvas bound to the executing Agent's main Session. Summary reads are paged with `offset` and `limit`; full reads require explicit node IDs. The tool reads one Host snapshot and never queries the Client mirror.

`canvas_add_nodes` adds one or more fully specified text or image-generation nodes to the canvas bound to the executing Agent's main Session. It calls `canvasForSession` to resolve that binding and makes one `canvas.apply` call for the batch. CNV assigns node IDs and positions. An optional `section` (kind, `scriptId`, episode) names the managed episode section that owns the batch. The same `apply` call finds or creates it and places every new node in it, so one undo reverts both. The result and card metadata carry `sectionNodeId`. The Host checks only the ID format, because the canvas does not read scripts. The tool does not accept frame coordinates, creator identity, Session identity, or call IDs from the model.

`canvas_update_node` updates the explicitly provided text fields and/or frame of one existing text node. It resolves the Agent Session, validates the patch with the shared contracts, and makes one `canvas.apply` transaction. The origin uses the root tool call so the Host can group the change for undo. The tool never fills omitted fields or accepts identity, runtime, or output-version fields.

画布结构工具共用当前会话绑定的画布，每次调用提交一个可撤销的草稿事务。用 `canvas_connect` 指定 source、target 和 kind，媒体边另传 targetSlot，视频接续使用 continuation。用 `canvas_group` 将同一父级下的节点编组，默认返回可交给 `flow_run` 的流程组 ID。用 `canvas_remove_nodes` 一次删除多个普通节点和关联边。托管分区不能解组。传入普通组或流程组 ID 会解组，保留未列出的成员。三者均不提交生成任务。

读取托管分区时，`canvas_read` 的 `full` 结果在 `data.config.section` 中保留种类和分集。模型看到的完整 JSON 由 Session 的 `tool/result` 消息记录，回放无需再查询画布。摘要和卡片只显示节点基本信息。

All writes record the Agent Session and root call in the Host origin. Successful results contain stable IDs, sequence numbers, and concise summaries. Versioned `presentationMeta` stores only display data for Client cards. Session replay renders the recorded metadata without repeating tool execution.

Missing canvas bindings, unknown node IDs, invalid ranges, and rejected operations return stable `HUA_CANVAS_*` errors with corrective guidance. Internal failures do not expose storage paths, SQL, or stack traces.

## Model experience

The model sees six tool definitions. `canvas_read` is the read-only entry point for summaries and selected full nodes. `canvas_add_nodes` accepts titled nodes with text (default) or `nodeType: "image_generation"` and a required prompt. Optional image model and size map to `model` and `params.size`. Adding a node does not submit a generation job. `canvas_update_node` accepts a stable node ID and only the text fields or frame that should change. Descriptions state the main-session prerequisite and that these actions have no monetary cost. The declarations add tool-header tokens and no system-prompt text, so the system-prompt KV-cache prefix is unchanged.

工具卡片由 `@hua/ui-cards` 注册，通过 `@hua/tool-canvas/types` 解析历史结果。撤销可用性由 Host 查询提供。

## Limits

These tools require a canvas already bound to the Agent Session. `canvas_read` returns a summary page or explicitly selected full nodes. Summary pages contain at most 100 nodes and expose `nextOffset` when more nodes remain. `canvas_add_nodes` adds text and image-generation nodes and does not create edges or accept model-supplied frames. `canvas_update_node` currently updates text-node title/text and the frame of a text node because the available CNV operation slice accepts those fields. Updates to image-generation and local-upload nodes remain outside this slice. CNV remains responsible for IDs, validation, persistence, and layout.

## Tests

Run the package tests with `source hua/scripts/engineer-env.sh E4 >/dev/null && pnpm exec vitest run hua/packages/agent/tool-canvas/tests/tool-canvas.spec.ts hua/packages/agent/tool-canvas/tests/tool-canvas-card.client.spec.tsx`.

工具由 Hua preset 在自己的作用域注册，继承该 preset 的 Agent 可以进一步限制可见工具。根作用域不能直接挂载此插件。
