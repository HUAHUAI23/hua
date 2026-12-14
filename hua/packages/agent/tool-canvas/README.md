# @hua/tool-canvas

`canvas_read` reads a bounded summary or selected node details from the canvas bound to the executing Agent's main Session. Summary reads are paged with `offset` and `limit`; full reads require explicit node IDs. The tool reads one Host snapshot and never queries the Client mirror.

`canvas_add_nodes` adds one or more fully specified text nodes to the canvas bound to the executing Agent's main Session. It calls `canvasForSession` to resolve that binding and makes one `canvas.apply` call for the batch. CNV assigns node IDs and positions. The tool does not accept frame coordinates, creator identity, Session identity, or call IDs from the model.

`canvas_update_node` updates the explicitly provided text fields and/or frame of one existing text node. It resolves the Agent Session, validates the patch with the shared contracts, and makes one `canvas.apply` transaction. The origin uses the root tool call so the Host can group the change for undo. The tool never fills omitted fields or accepts identity, runtime, or output-version fields.

All three tools record the Agent Session and root call in the Host origin for writes. Successful results contain stable IDs, sequence numbers, and concise summaries. Versioned `presentationMeta` stores only display data for Client cards. Session replay renders the recorded metadata without querying the Host.

Missing canvas bindings, unknown node IDs, invalid ranges, and rejected operations return stable `HUA_CANVAS_*` errors with corrective guidance. Internal failures do not expose storage paths, SQL, or stack traces.

## Model experience

The model sees three tool definitions. `canvas_read` is the read-only entry point for summaries and selected full nodes. `canvas_add_nodes` accepts a list of text nodes with concise titles and complete text. `canvas_update_node` accepts a stable node ID and only the text fields or frame that should change. Descriptions state the main-session prerequisite and that these actions have no monetary cost. The declarations add tool-header tokens and no system-prompt text, so the system-prompt KV-cache prefix is unchanged.

Result cards are rebuilt from persisted `presentationMeta`. The read card displays the page and node IDs, the add card displays each created ID, title, type, and summary, and the update card displays the changed node and fields. Cards never query current Host state during replay.

## Limits

These M1 tools require a canvas already bound to the Agent Session. `canvas_read` returns a summary page or explicitly selected full nodes. Summary pages contain at most 100 nodes and expose `nextOffset` when more nodes remain. `canvas_add_nodes` adds text nodes and does not create edges or accept model-supplied frames. `canvas_update_node` currently updates text-node title/text and the frame of a text node because the available CNV operation slice accepts those fields. Image-generation and local-upload node mutations remain outside this slice. CNV remains responsible for IDs, validation, persistence, and layout.

## Tests

Run the package tests with `source hua/scripts/engineer-env.sh E4 >/dev/null && pnpm exec vitest run hua/packages/agent/tool-canvas/tests/tool-canvas.spec.ts hua/packages/agent/tool-canvas/tests/tool-canvas-card.client.spec.tsx`.
