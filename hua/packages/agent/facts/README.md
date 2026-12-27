# @hua/facts

`@hua/facts` injects a durable, bounded description of the canvas selected by the current Agent Session or its main canvas before each model step. It reads the Host Canvas Service and never writes canvas state.

## Model experience

The first message gives the canvas title, total node count, node type counts, and a `canvas_read` instruction. M1 does not report running or failed task counts until TSK or FLW provides durable state. Later messages contain only user or other external changes since the last recorded sequence. Changes from the same Agent Session and plan changes advance a durable watermark without adding model-visible text. Every facts message stays within the configured 300-token overview or 200-token change budget, folds complete change entries, and tells the model to use `canvas_read` for details.

The snapshot includes a count for every canvas node type. The overview message omits zero counts and groups unrecognized types under `other`.

Before applying the budget, facts keep only the last external write to each node field. Independent changes retain their original order even when they share a transaction sequence.

Facts are inserted after the current user input and before runtime context. A successful message records its canvas sequence and fingerprint in its source and has a matching `hua/facts-injected` audit event. Read failures produce a short corrective message with a stable error code and do not advance the cursor. The source is the recovery authority, so a restored Session does not repeat an accepted facts message. Compacted or pre-migration canvas history causes a fresh overview.

## Host composition

Mount `@hua/facts` after `@hua/canvas` and the token meter. The provider installs one scoped `agent/pre-step` listener per Agent and removes it with the Agent scope. It requires the Host Canvas Service and `ctx.tokenMeter`.

## Tests

Run the focused tests with `source hua/scripts/engineer-env.sh E4 >/dev/null && pnpm exec vitest run hua/packages/agent/facts/tests/facts.spec.ts`.

预处理监听器由当前 preset 持有。空会话切换 preset 后，下一步只调用新作用域可见的监听器。
