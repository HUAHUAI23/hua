# 05 — Conflict Resolution & Presence Cursors

## 1. Conflict resolution: no new code

Multi-user concurrency is already solved by the CRDT substrate. The
permission layer **only gates who may emit ops**; it does not change how ops
merge. We rely on the existing guarantees documented in
[`../workflow-canvas-collaboration/02-ideal-sync-model.md`](../workflow-canvas-collaboration/02-ideal-sync-model.md):

- **Single source of truth** = the Yjs ydoc; React is a one-way projection.
- **Unidirectional causality** = the server broadcasts each update once,
  excluding the sender (`broadcast(room, ..., input.connection)`).
- **Idempotent operators** = Yjs `(clientId, clock)` identity; replays are
  no-ops; reconnect uses state-vector diff.
- **Field-level merge**: positions/sizes are last-writer-wins `Y.Map`
  entries (conflict is rare and visually obvious); text fields use `Y.Text`;
  lists (`mediaSlots`) use `Y.Array` so concurrent inserts both survive.

The only collaboration-specific addition is **viewer read-only enforcement**
(drop inbound doc updates from viewers — see
[`03-permissions-and-enforcement.md`](./03-permissions-and-enforcement.md)).
That is consistent with the model: the server refuses to apply/relay an
unauthorized op rather than fabricating a correction, so no broadcast loop or
divergence is introduced.

Runtime facts (task/run status) and chat are **not** in the ydoc — they are
server-authoritative WS event streams + REST (`05-runtime-event-stream`,
`workflow-canvas-media-preview-architecture` memory). They have no
client-vs-client conflict by construction. Presence (below) is also separate
from the document.

## 2. Presence cursors: light up what already exists

The pipeline is mostly built and currently unused for real users:

- `apps/web/src/features/workflow-canvas/sync/workflow-presence.ts` — a
  Zustand store with `local` + `peers` and `WorkflowAwarenessState`
  (`cursor`, `selection`, `dragging`, `viewport`, `user`).
- `apps/web/src/features/workflow-canvas/sync/yjs/yjs-awareness.ts` —
  `applyLocalWorkflowAwareness` / `readRemoteWorkflowAwareness` (keys peers
  by `state.user.id`).
- `apps/web/src/features/workflow-canvas/sync/yjs/yjs-sync.ts` — already
  wires `provider.awareness` to the store: pushes local state and reads
  remote on `'update'`.
- Server already relays awareness (`workflow-yjs-room.service.ts`
  `messageAwareness` branch).

Three gaps to close:

### Gap 1 — real identity (today it is fake)

`workflow-presence.ts` builds `user` as `{ name: 'Local user', id: random
sessionStorage uuid, color: derived }`. Replace with the authenticated user:

- `id = actor.userId` (stable across tabs/sessions; lets peers dedupe).
- `name` = the user's display name from the auth/session profile.
- `color` = deterministic from `userId` (keep the existing palette hash so a
  user has the same color everywhere).

Feed identity from the auth context into the presence store on canvas mount
(a small `usePresenceIdentity()` that seeds `local.user`).

### Gap 2 — cursor publishing (the field exists but is never written)

`WorkflowAwarenessState.cursor` is typed but there is **no `setLocalCursor`
action and no publisher** — only `dragging`/`selection`/`viewport` are
published. Add:

- `setLocalCursor(cursor)` on the store.
- `publishLocalCursor(point)` throttled with the existing
  `createAnimationFrameThrottle` (rAF), called from the ReactFlow
  pane `onPointerMove` handler (convert screen → flow coords via the
  viewport, store flow coords so peers render correctly at any zoom).
- Clear the cursor on pointer leave / blur.

Selection and dragging are already published from
`use-canvas-interaction-handlers.ts` / `use-workflow-flow-handlers.ts`.

### Gap 3 — the render overlay (does not exist)

New `CollaboratorCursorsLayer` component, mounted as a ReactFlow
`<Panel>` / viewport-transformed overlay inside the canvas:

- Reads `peers` from `useWorkflowPresenceStore`.
- For each peer with a `cursor`: render a labeled cursor (name + user color),
  transforming the peer's flow coordinates to screen via the current local
  viewport (so everyone sees it in the right place regardless of their own
  pan/zoom).
- For each peer `selection.nodeIds`: draw a colored ring/outline on those
  nodes (a thin overlay keyed by node id, or a per-node CSS ring driven by a
  selector — avoid GPU-heavy effects per the frontend standards; use
  `ring-*`/`border-*`, not blur/drop-shadow).
- While a peer is `dragging`, optionally render ghost rectangles at
  `dragging.positions` in the peer color.
- Presence is ephemeral: no persistence, no billing, and **allowed for
  viewers** (a viewer's cursor is visible to others). This matches the
  "facts vs document" boundary — presence never touches the ydoc.

### Avatars / "who's here"

A small presence avatar stack in the canvas header, derived from
`peers` (+ self), shows who is currently on the canvas with their color.
Distinct from the *collaborator list* (the ACL roster) in
[`06-sharing-and-invites.md`](./06-sharing-and-invites.md): presence = who is
connected right now; collaborators = who has a grant.

## 3. Performance & stability notes

- Cursor updates are rAF-throttled; viewport already 200ms-throttled;
  selection on change only. Awareness payloads are tiny and ephemeral.
- The overlay reads from a Zustand selector and renders absolutely-positioned
  lightweight nodes; it must not re-render the React Flow graph.
- Awareness state is dropped automatically by `y-protocols/awareness` on
  disconnect/timeout, so stale cursors clear themselves.
