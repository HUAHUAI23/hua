# @hua/canvas

Host Canvas Service Definition shared by the Client Remote Controller, Agent tools and canvas provider. The Host assigns each call origin and owns validation and mutation of canvas data. The Client receives snapshots and submits operations without direct Y.Doc writes.

M0 implements Host-owned canvas creation, listing, reads, first-session binding, and atomic text-node add, update, and move operations. M1 expands operations to media nodes and edges, deletion, and conflict-checked text-range edits. Runtime and generation state belongs to SQLite services and is excluded from CanvasSnapshot.

Host callers resolve the active canvas with `canvasForSession`. A binding can precede Session creation. Text nodes without a frame start to the right of existing content. The `created` result maps only caller-supplied temporary IDs to new node IDs.

`fingerprint` hashes the canonical node and edge projection. `describeChanges` returns bounded per-sequence changes and can exclude a trusted origin author. Cursors invalidated by compaction or rows created before change details were recorded return stable Canvas errors so callers can rebuild their watermark.

`canUndoAgentCall` reports `available`, `history-cleared`, `superseded`, `already-undone`, or `unknown-call`. `undoAgentCall` accepts only a canvas ID and recorded call ID, then applies the Host's in-memory Yjs undo item for that Agent origin. A later canvas edit supersedes an available item, and a Host restart clears its undo history.
