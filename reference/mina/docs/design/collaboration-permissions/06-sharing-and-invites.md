# 06 — Sharing, Invites & Collaborator Management

## 1. Share-link lifecycle

A share link is one `collaboration_invites` row (see
[`02-data-model.md`](./02-data-model.md)). It is a **bearer capability**, so
it is treated with the same care as session tokens.

### Create (owner only)

`POST /api/collab/invites` with `{ resourceType, resourceId, role,
expiresInHours?, maxUses? }`:

1. `requireWorkflowRole`/`requireProjectRole(actor.userId, resourceId, 'owner')`.
2. Generate a high-entropy raw token (`crypto.randomUUID()`-grade or larger).
3. Persist only `tokenHash`, plus `role`, `accountId` (owner account),
   `createdByUserId`, `expiresAt`, `maxUses`.
4. Return the **raw token / full URL exactly once** in the response; it is
   never retrievable again (mirrors `sessions` token issuance).

The URL is a normal app route, e.g.
`/{join}?token=<raw>` → the web app calls accept.

### Accept (any authenticated user)

`POST /api/collab/invites/:token/accept`:

1. Require authentication (no token in the URL path for the *session* — the
   invite token is the path param; the **session** uses the normal bearer /
   cookie). If unauthenticated, the web app routes to `/login?redirect=...`
   then retries.
2. Look up by `hash(token)`; validate not revoked, not expired, under
   `maxUses`.
3. **Idempotent upsert** of the grant for `actor.userId`:
   - If the user is already the owner or already has an equal/higher role,
     accept is a no-op (still success, navigate to the resource).
   - Otherwise insert/raise the `*_collaborators` row to the invite's role,
     set `invitedByUserId = invite.createdByUserId`.
   - Atomically increment `usedCount` and write/raise the grant in the same
     repository transaction. A grant write failure rolls back the use claim.
4. Return `{ resourceType, resourceId, role }`; the web app navigates to the
   canvas/project.

### Revoke / rotate

`DELETE /api/collab/invites/:id` (owner) sets `revokedAt`. Rotating = revoke
old + create new. Revoking a link does **not** remove already-accepted
collaborators (those are separate grant rows).

## 2. Collaborator management & "view collaborators"

`GET /api/{projects|workflows}/:id/collaborators` (any access role) returns:

- the **owner** (from `accounts.ownerUserId`), marked `source: 'owner'`,
- **direct** collaborators (`source: 'direct'`),
- for a workflow inside a project, the **inherited** project collaborators
  (`source: 'inherited'`, shown read-only with a "via project" badge).

Effective role per user is `max(direct, inherited)` so the displayed role is
what the user can actually do.

Management (owner only):

- `PATCH .../collaborators/:userId { role }` — change a **direct** grant's
  role. Inherited entries are not editable here (manage them on the project).
- `DELETE .../collaborators/:userId` — remove a direct grant. A collaborator
  may remove **themselves** (self-leave) even without `owner`.

## 3. Revocation must propagate to live sessions

A removed/demoted collaborator may currently be connected to the canvas. To
avoid a window where they keep editing:

- On grant removal/downgrade, emit `collaboration.access.changed` over the
  **existing workflow event WebSocket** (`workflow-events.ts`), carrying
  `{ workflowId, userId, newRole|null }`.
- The web client, on receiving it for the current user:
  - `null` → leave the canvas (navigate out with a toast).
  - downgraded to `viewer` → flip to read-only mode and stop the local Yjs
    command layer.
- The **server-side** boundary remains authoritative regardless: the Yjs
  room resolves `canWrite` at connect time, and a forced disconnect can be
  triggered by closing the room connection for that user. For full
  correctness on demotion-without-reconnect, the room can re-check role on
  the access-changed signal and downgrade the connection's `canWrite` /
  close it.

## 4. UI entry points

- **Canvas**: a "Share" button in the canvas header (owners/managers) opens a
  dialog with: link generation (role + expiry), active links list with
  revoke, and the collaborator roster with role controls. A presence avatar
  stack (who's online now) sits beside it (see
  [`05-presence-and-conflict.md`](./05-presence-and-conflict.md)).
- **Project**: the same dialog on the project detail route
  (`/projects/$projectId`), scoped to the project. Project shares cascade to
  all member canvases by inheritance.
- **Projects/canvas grids**: a small "shared" indicator on resources the
  current user accesses via a grant (not owned), and a "Shared with me"
  filter backed by the `*_collaborators_user_idx` indexes.

## 5. Security checklist

- Tokens hashed at rest; raw returned once; high entropy.
- Expiry + optional max-uses + revocation; all checked on accept.
- The max-use claim and grant upsert are one transaction; a bearer link is not
  burned unless access is actually granted.
- Role is fixed by the invite; accept can only ever grant that role.
- Accept requires authentication; no anonymous access.
- "No access" is reported as 404 (no resource enumeration); role-too-low as
  403 (see [`03-permissions-and-enforcement.md`](./03-permissions-and-enforcement.md)).
- Browser WebSocket auth continues to use the HttpOnly session cookie +
  `MINA_ALLOWED_ORIGIN` check; invite tokens never travel as WS subprotocols
  or in media URLs (per the frontend standards).
