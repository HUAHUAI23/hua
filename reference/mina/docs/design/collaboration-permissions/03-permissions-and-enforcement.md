# 03 — Permissions & Enforcement

## 1. Capability matrix

| Capability | viewer | editor | owner |
|---|:--:|:--:|:--:|
| Open canvas; read nodes/edges/previews | ✅ | ✅ | ✅ |
| Read run/task status (event stream + history rail) | ✅ | ✅ | ✅ |
| See collaborator cursors / selections (presence) | ✅ | ✅ | ✅ |
| Read chat threads & messages | ✅ | ✅ | ✅ |
| Mutate canvas (move/add/edit/delete nodes, edges, media slots) | ❌ | ✅ | ✅ |
| Create workflow run / node task | ❌ | ✅ | ✅ |
| Send / retry chat; create/rename thread | ❌ | ✅ | ✅ |
| Edit story assets / generation profile (resource-scoped) | ❌ | ✅ | ✅ |
| Move canvas in/out of a project; rename/delete resource | ❌ | ❌ | ✅ |
| Manage collaborators & share links | ❌ | ❌ | ✅ |

Two principles:

1. **The server is the authority.** UI hides actions a role cannot perform,
   but that is purely for UX. Every capability above is enforced server-side
   so a crafted client cannot bypass it.
2. **Two enforcement surfaces**: the Yjs collaboration WebSocket (canvas
   mutation) and the REST/chat routes (everything else). They are
   independent and both required.

## 2. Enforcement surface A — the Yjs WebSocket (canvas mutation)

The canvas document is mutated **only** over the collab WebSocket, never via
REST (per the ideal sync model). So viewer write-protection lives here.

### Current flow
`workflow-collaboration.routes.ts` authenticates the socket and calls
`workflowsService.getWorkflow(workflowId, actor.accountId)` (owner-only
today), then hands the connection to `WorkflowYjsRoomService.connect` /
`.handleMessage`.

### Changes

1. **Resolve access once, on `onOpen`**, via
   `AccessAuthorizer.resolveWorkflowAccess(actor.userId, workflowId)`
   (replacing the account-scoped `getWorkflow`). Store the resulting
   `role`/`canWrite` on the connection context. No per-message re-resolve
   (performance + the room is already keyed per workflow).

2. **Tag the room connection** with `canWrite = role !== 'viewer'`. The
   `WorkflowRoomConnection` type and `connect`/`handleMessage` inputs gain a
   `canWrite` flag.

3. **In `handleMessage`, gate the document-write branch only.** In
   `workflow-yjs-room.service.ts` the sync branch that handles
   `messageYjsUpdate` / `messageYjsSyncStep2` with non-empty `update` is the
   single place that persists + applies + broadcasts. For a viewer
   connection:
   - **drop** the inbound update: do **not** `persistUpdate`, do **not**
     `Y.applyUpdate`, do **not** `broadcast`.
   - Still serve **outbound** sync (`syncStep1`, the reply encoder, and
     broadcasts originated by others) so the viewer stays in sync.
   - Still accept **awareness** messages (`messageAwareness`) so the
     viewer's cursor/selection is visible to others.

   This is consistent with Rule 1 of the ideal model: *the server never
   fabricates a correction op.* It simply refuses to apply/relay an
   unauthorized one. A buggy/malicious viewer that keeps a local edit just
   sees it never propagate; the next `syncStep1` re-aligns them.

4. **Read-only handshake safety.** A user demoted from editor to viewer may
   reconnect holding local ops in their ydoc; their `SyncStep2` would carry
   those. Because step 3 drops *all* inbound doc content for viewers
   (both `Update` and `SyncStep2` payloads), those stale ops cannot land.

### Why not enforce in REST?
There is no REST canvas-mutation endpoint to gate — canvas writes are
exclusively Yjs. Keeping enforcement at the one mutation transport avoids a
second, drift-prone rule set.

## 3. Enforcement surface B — REST & chat

All state-changing REST routes switch from `actor.accountId` scoping to
`AccessAuthorizer` + a role assertion, and operate on `ownerAccountId`:

| Route | Guard |
|---|---|
| `POST /api/workflows/:id/runs` (`createRun`) | `requireWorkflowRole(userId, id, 'editor')`; run under `ownerAccountId` |
| `GET /api/workflows/:id` / `:id/runs` / node tasks | `resolveWorkflowAccess` (any role); read under `ownerAccountId` |
| `PATCH/DELETE /api/workflows/:id` | `owner` |
| `POST /api/projects/:id/workflows` etc. (move canvas) | `owner` of project **and** `owner` of the canvas |
| `DELETE /api/workflows/:id/runs/:runId` (cancel) | `editor` |

### Chat (`apps/api/src/modules/chat/chat.service.ts`)

Chat is workflow-scoped, so it must open up beyond `account_id`:

- **Thread/message reads** (`getThread`, `listThreads`, `getMessage`,
  history): currently `findThreadById(accountId, threadId)`. Change to load
  the thread by id, then authorize via the thread's `workflowId`
  (`resolveWorkflowAccess`, any role). A collaborator can read all threads on
  a shared canvas.
- **Writes** (`createThread`, `appendMessage`/send, `retry`, `rename`):
  require `editor` on the thread's workflow.
- **Thread homing for billing**: a new thread created on a shared canvas is
  stored with `account_id = workflow ownerAccountId` and
  `created_by_user_id = actor.userId` (see
  [`04-billing-attribution.md`](./04-billing-attribution.md)). This keeps AI
  token charges on the owner while attributing the conversation to the
  collaborator.
- Threads with no `workflowId` (if any) remain strictly personal
  (account-scoped) — unchanged.

## 4. Frontend gating (UX, not security)

- The canvas/project load response includes `viewerRole`
  (see [`02-data-model.md`](./02-data-model.md)). A small
  `useCanvasPermissions()` hook exposes `canEdit` / `canManage`.
- Viewers: disable the add menu, node form inputs, run controls, the chat
  composer (read-only thread view), and drag handles; show a "View only"
  badge. The Yjs commands layer (`sync/yjs/*`) becomes a no-op for viewers
  as a second guard, but the server drop in §2 is the real boundary.
- Managers see the "Share" entry and collaborator list; others do not.

## 5. Error semantics

- No access at all → `404 WORKFLOW_NOT_FOUND` / `PROJECT_NOT_FOUND`
  (no enumeration), matching today's `assertAccountAccess`.
- Authenticated but role too low for the action → `403` with a stable code
  such as `COLLABORATION_ROLE_REQUIRED` and primitive params
  `{ required: 'editor' }`, localized via `@mina/i18n` per the API rules.
