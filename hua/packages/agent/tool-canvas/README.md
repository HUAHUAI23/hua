# @hua/tool-canvas

`canvas_add_nodes` adds one or more fully specified text nodes to the canvas bound to the executing Agent's main Session. It calls `canvasForSession` to resolve that binding and makes one `canvas.apply` call for the batch. CNV assigns node IDs and positions. The tool does not accept frame coordinates, creator identity, Session identity, or call IDs from the model.

The tool records `author: 'agent'`, the Agent Session ID, and `rootCallId ?? callId` in the Canvas origin. Successful results contain the committed sequence, assigned node IDs, node type, title, and a short text summary. Versioned `presentationMeta` stores the canvas ID and display data for the Client card. Session replay renders the recorded metadata without querying the Host.

Missing canvas bindings and empty node content return stable `HUA_CANVAS_*` errors with corrective guidance. Canvas validation errors retain their CNV code. If persistence cannot confirm the write, the guidance asks the model to read the canvas before retrying.

## Model experience

The model sees one tool definition with a list of text nodes. Each entry requires a title and complete text. The description says to call it when the user has specified the content, requires an existing main-session canvas, and states that Hua assigns IDs and layout and the operation has no monetary cost. The declaration adds a short schema to the tools header and no system-prompt text, so the system-prompt KV-cache prefix is unchanged. The result returns IDs and short summaries; the complete node text remains in the canvas and can be read by later canvas tools.

The result card is rebuilt from persisted `presentationMeta`. It displays each created ID, title, type, and summary in the active locale.

The tool declaration is 694 serialized characters and adds an estimated 178 tokens to the request's `tools` header under the harness meter's four-characters-per-token heuristic. It adds no system-prompt text, so the system-prompt KV-cache prefix is unchanged. Provider tokenizers may price the schema differently. Successful result text grows with the number and titles of nodes, while each text summary is limited to 120 Unicode code points.

## Limits

This M0 tool adds text nodes only. It requires a canvas already bound to the Agent Session and does not create edges or accept model-supplied frames. CNV supplies node IDs and layout.

## Tests

Run the package tests with `source hua/scripts/engineer-env.sh E4 >/dev/null && pnpm exec vitest run hua/packages/agent/tool-canvas/tests/tool-canvas.spec.ts hua/packages/agent/tool-canvas/tests/tool-canvas-card.client.spec.tsx`.
