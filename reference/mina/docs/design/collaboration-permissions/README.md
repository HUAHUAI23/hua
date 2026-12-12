# Project & Canvas Collaboration Permissions

This directory specifies the **authorization, sharing, billing-attribution,
and presence** layer for Mina projects and workflow canvases.

The real-time CRDT collaboration substrate already exists
(`apps/api/src/modules/workflows/collaboration`, `docs/design/workflow-canvas-collaboration`).
What is missing is the layer that decides **who** may join a canvas/project,
**what** they may do there, **whose** credits pay for what they do, and how
their **cursor/selection** is shown to others.

## Feasibility (short answer: yes, and the hard parts are already built)

| Capability needed | Status in current code |
|---|---|
| N-client CRDT merge / conflict resolution | **Done** — `WorkflowYjsRoomService` passthrough model, see [`../workflow-canvas-collaboration/02-ideal-sync-model.md`](../workflow-canvas-collaboration/02-ideal-sync-model.md) |
| Awareness (cursor/selection) relay | **Done server-side** — awareness branch in `workflow-yjs-room.service.ts` |
| Owner-pays billing | **De-facto already true** — `run.accountId = workflow.accountId` (`workflow-runs.service.ts:142`) |
| A single access choke point | **Exists, but account-scoped** — `WorkflowsService.assertAccountAccess` (`workflows.service.ts:312`) |
| Cross-user grants / share links | **New** (this design) |
| Viewer vs editor enforcement | **New** (this design) |
| Cursor identity + render overlay | **Partly built, unused** — `workflow-presence.ts` store exists; no real identity, no `setLocalCursor`, no overlay component |

So this is a **"add an authorization layer and light up existing presence"**
project, not a collaboration rewrite.

## The one architectural move everything else depends on

Today `actor.accountId` means **both** "who I am" **and** "whose data this
is", because account ≈ user (`accounts.ownerUserId`, `auth-context.ts`).
Collaboration requires splitting these:

- **identity / permission** → `actor.userId`
- **data / storage / billing** → the resource **owner account**
  (`AccessGrant.ownerAccountId`)

Every other decision in these docs follows from that split.

## Reading order

| # | File | Purpose |
|---|------|---------|
| 1 | [`01-domain-model.md`](./01-domain-model.md) | Principal/resource/role model, project→canvas inheritance, the `AccessAuthorizer` choke point |
| 2 | [`02-data-model.md`](./02-data-model.md) | New tables, contracts, `client.ts` registration, migration |
| 3 | [`03-permissions-and-enforcement.md`](./03-permissions-and-enforcement.md) | Capability matrix; server enforcement at the Yjs WS hot path and REST; chat opening-up |
| 4 | [`04-billing-attribution.md`](./04-billing-attribution.md) | Owner-pays + acting-user attribution; ledger `actor_user_id`; thread/run homing |
| 5 | [`05-presence-and-conflict.md`](./05-presence-and-conflict.md) | Why conflict resolution needs no new code; real identity; cursor publishing; the `CollaboratorCursorsLayer` |
| 6 | [`06-sharing-and-invites.md`](./06-sharing-and-invites.md) | Share-link lifecycle, collaborator management, revocation propagation |
| 7 | [`07-implementation-plan.md`](./07-implementation-plan.md) | Milestones M1–M5, tests, rollout order |

## Implementation status (2026-06-23)

Implemented and covered by `bun run check` (553 API tests pass, web builds):

- **Authorization kernel** — `apps/api/src/modules/collaboration`: `CollaborationAccessAuthorizer`
  (single choke point), `DrizzleCollaborationRepository`, hashed-token invites,
  collaborator grants, project→canvas inheritance. Tables added to `schema.ts`.
- **Route-layer enforcement** — workflows/projects/runs/events/chat routes resolve the
  actor's grant via the authorizer and operate under `grant.ownerAccountId`; mutations
  require `editor`, management requires `owner`. Services stayed account-scoped (the
  `accountId` argument is now "the owner account the route resolved").
- **Viewer read-only on the Yjs WS** — `WorkflowYjsRoomService.handleMessage` drops inbound
  document updates from viewer connections (`canWrite=false`) while still serving outbound
  sync and accepting awareness.
- **Chat collaboration** — chat routes own authorization; shared-canvas threads are homed on
  the owner account (`created_by_user_id` attributes the actor); viewers read, editors write.
- **Billing** — owner-pays is the implemented model (`run.accountId = workflow.accountId`,
  AI charges hit the owner-homed thread). `chat_threads.created_by_user_id` records the actor.
- **Frontend** — `apps/web/src/features/collaboration` (API client, hooks, `ShareDialog`,
  `ShareButton`), `/join/$token` accept route (token in the path so it survives the login
  redirect), and presence cursors (`CollaboratorCursorsLayer` + real identity + pointer
  publishing).
- **Read-only convergence for viewers** — a `canvas-permissions-store` (`canEdit`, set from
  `viewerRole`) drives it: the Yjs command choke points (`withYDoc`/`withNodeFrameYDoc`)
  no-op for viewers (writes can never take effect locally, so no divergence), and the visible
  controls disable — node drag/connect/add-menu, the run button (`RunControls`), the chat
  composer, and the whole config dock (a disabled `fieldset` shows values read-only). Viewers
  can still pan/zoom, inspect node config, and view media.
- **Collaborator media + workflow-linked resource access** — collaborators load a canvas's
  media by fetching tasks/resources/previews, which were account-scoped. A unified
  convergence point, `CollaborationResourceAccess`, maps a workflow-linked resource to its
  workflow and authorizes via the `AccessAuthorizer`, returning the owner account to read
  under: `GET /api/tasks/:id`, `:id/resources`, and cancel now resolve through it; the
  projects preview hydrator is account-agnostic (keyed by already-authorized workflow ids,
  which may span owners); and `/api/media-objects/:id` plus `:id/content` authorize
  cross-account reads only when the media object is explicitly workflow-linked
  (`media_objects.workflow_id`) or task-linked to an accessible workflow. Strangers and
  collaborators trying unrelated owner media still 404.
- **Collaborator uploads are owner-owned + attributed** — media uploaded inside a shared
  canvas (config dock slots, chat attachments) is created under the **workflow owner account**
  (so every collaborator can see it and storage/billing stay under the owner), with the
  uploading user recorded in `media_objects.created_by_user_id`. `POST /api/media-objects`
  takes an optional `workflowId`; when present it requires `editor` and homes the object on the
  owner account. Without it, uploads stay under the uploader's account (asset library, etc.).
- **Invite accept is transactional** — accepting a link first short-circuits users who already
  have equal-or-greater access, then atomically claims one invite use and writes/raises the
  collaborator grant in the same repository transaction. A failed grant write cannot burn a
  max-use share link.
- **Live access changes** — changing/removing a collaborator publishes
  `workflow.collaboration.access.changed` (per affected canvas) over the workflow event WS.
  The client, when it is the affected user, refetches the canvas role (driving the read-only
  UI) and reconnects the collaboration socket so the server re-resolves write permission (or
  kicks a revoked viewer) — no manual refresh needed.
- **Shared with me** — `ProjectsService.listOverview(userId, accountId)` merges resources
  shared via collaboration grants (shared projects with their canvases, plus shared
  standalone canvases not already shown under a visible project) into the projects overview,
  so a collaborator sees shared work in their list, not only via the direct link.

Deferred (documented follow-ups, not blocking):

- `billing_transactions.actor_user_id` / `workflow_runs.actor_user_id` ledger attribution
  columns (owner-pays + thread/`created_by_user_id` attribution already answer "who pays /
  who started it"; per-row run attribution is an additive enhancement).
- Server-side mid-connection enforcement of a live demotion on the Yjs room: today the client
  reconnects on the `workflow.collaboration.access.changed` event so the server re-resolves
  `canWrite`; a client that ignores the event keeps its stale connection until reconnect (the
  authorizer at connect remains authoritative for new connections).
- Per-collaborator spend caps, and a visual "shared" badge / owner-only action gating on
  shared resources in the projects grid (shared resources are visible; their owner-only
  actions are still server-enforced with 403).

## TL;DR

- **Model**: resource-level ACL keyed on `user_id`, roles `viewer`/`editor`
  (`owner` implicit). `project_collaborators`, `workflow_collaborators`,
  `collaboration_invites` (hashed tokens). **Not** multi-user accounts.
- **Inheritance**: computed, not copied. A canvas's effective access =
  its own grants ∪ its project's grants, via the existing
  `project_workflows` link. Moving a canvas into a shared project grants
  all project collaborators access immediately; moving it out revokes.
- **Choke point**: one `AccessAuthorizer` port replaces `assertAccountAccess`
  and returns `{ role, ownerAccountId, source }`. Workflows/projects/chat/runs
  services depend on the port, never on the collaborator tables.
- **Permissions**: capability matrix enforced **on the server** in two places
  — viewer connections are read-only on the Yjs WS (inbound doc updates
  dropped, awareness still accepted), and REST mutations require
  `role >= editor` (management requires `owner`). UI hiding is UX only.
- **Billing**: **payer = resource owner account** (single credit/storage/
  ledger sink, already the case); **actor = the acting user**, recorded as
  `actor_user_id` for attribution. Only editors can spend.
- **Conflict resolution**: unchanged — the existing CRDT guarantees handle
  it. The permission layer only gates *who may emit ops*.
- **Cursors**: reuse the existing awareness pipeline; add real user identity,
  pointer-move cursor publishing, and a `CollaboratorCursorsLayer` overlay.
