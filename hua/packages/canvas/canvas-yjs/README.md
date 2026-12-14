# @hua/canvas-yjs

Host provider for authoritative canvas rooms. It restores each room from its latest SQLite snapshot and subsequent Yjs updates, and stores each accepted Host transaction as an append-only update.

Canvas nodes use nested Y.Maps. Prompt and text fields use Y.Text. The provider validates node and edge projections before returning them to callers.

The public Host Canvas Service validates M0 text-node add, update, and move batches before calling the provider's single transaction writer. It also binds a canvas to its first Session in SQLite without replacing a prior binding. Client and Agent callers use the public Canvas Service and never submit a raw Yjs update.

Stored node schemas reject unknown fields. Adding a persisted field requires a release that reads both old and new data before writing it, or a migration that upgrades stored data first.

Recovery fails closed on a corrupt snapshot, update, origin, sequence, or node projection. The update log remains available for explicit repair.

Host callers resolve the active canvas with `canvasForSession`. A binding can precede Session creation. Text nodes without a frame start to the right of existing content. The `created` result maps only caller-supplied temporary IDs to new node IDs.
