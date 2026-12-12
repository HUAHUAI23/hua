# 02 — Data Model

All tables are additive. Development uses `db:push` with no committed
migrations (see the agent-collaboration docs and `architecture.md`), so no
backfill script is required: the implicit `owner` role is derived from the
existing `accounts.ownerUserId`, and existing private resources keep working
because the owner always resolves.

## 1. New tables (`apps/api/src/db/schema.ts`)

### `project_collaborators`

```ts
export const projectCollaborators = pgTable(
  'project_collaborators',
  {
    projectId: text('project_id').notNull().references(() => projects.id),
    userId: text('user_id').notNull().references(() => users.id),
    role: text('role').$type<CollaborationGrantRole>().notNull(), // 'viewer' | 'editor'
    invitedByUserId: text('invited_by_user_id').references(() => users.id),
    ...timestamps(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index('project_collaborators_user_idx').on(table.userId), // "projects shared with me"
  ],
)
```

### `workflow_collaborators`

```ts
export const workflowCollaborators = pgTable(
  'workflow_collaborators',
  {
    workflowId: text('workflow_id').notNull().references(() => workflows.id),
    userId: text('user_id').notNull().references(() => users.id),
    role: text('role').$type<CollaborationGrantRole>().notNull(),
    invitedByUserId: text('invited_by_user_id').references(() => users.id),
    ...timestamps(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowId, table.userId] }),
    index('workflow_collaborators_user_idx').on(table.userId),
  ],
)
```

`role` here is only `'viewer' | 'editor'`; `owner` is never stored.

### `collaboration_invites` (share links)

```ts
export const collaborationInvites = pgTable(
  'collaboration_invites',
  {
    id: text('id').primaryKey(),
    resourceType: text('resource_type').$type<'project' | 'workflow'>().notNull(),
    resourceId: text('resource_id').notNull(),
    accountId: text('account_id').notNull().references(() => accounts.id), // owner account, for scoping/listing
    role: text('role').$type<CollaborationGrantRole>().notNull(),         // role granted on accept
    tokenHash: text('token_hash').notNull(),                              // hash only, never the raw token
    createdByUserId: text('created_by_user_id').notNull().references(() => users.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    maxUses: integer('max_uses'),     // null = unlimited
    usedCount: integer('used_count').notNull().default(0),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('collaboration_invites_token_hash_uidx').on(table.tokenHash),
    index('collaboration_invites_resource_idx').on(table.resourceType, table.resourceId),
  ],
)
```

Token handling mirrors the established security posture for `sessions` and
the oauth tables (`schema.ts:264`+): the raw token is returned to the
creator **once** (embedded in the share URL); only `tokenHash` is persisted.
Accept validates `hash(token)`, `revokedAt IS NULL`,
`expiresAt > now() OR expiresAt IS NULL`, and `maxUses IS NULL OR usedCount < maxUses`.
For a new/lower-access recipient, the repository claims one use and
inserts/raises the collaborator grant in the same transaction, so a failed
grant write cannot consume a max-use bearer link.

## 2. Attribution columns on existing tables

To answer "who incurred this cost" without a new ledger (see
[`04-billing-attribution.md`](./04-billing-attribution.md)):

- `billing_transactions.actor_user_id text` (nullable) + index
  `(account_id, actor_user_id, created_at)` for "spend by collaborator".
- `workflow_runs.actor_user_id text` (nullable) — who triggered the run.
- `chat_threads.created_by_user_id text` (nullable) — who started the thread
  (the thread's `account_id` stays the **owner** account; see below).
- `media_objects.created_by_user_id text` (nullable) — who uploaded a media
  object into an owner-owned shared workflow.
- `media_objects.workflow_id text` (nullable) + `media_objects_workflow_idx`
  — the workflow a slot/chat upload is attached to. Cross-account media reads
  require this explicit workflow link, or a `source_task_id` that maps to an
  accessible workflow; having any grant somewhere under the owner account is
  not sufficient.

These are nullable and default to the owner user for legacy rows, so they
do not require backfill.

## 3. Contracts (`packages/contracts/src/modules/collaboration/`)

New module, exported through the package entrypoint, following the existing
per-module layout (`accounts`, `projects`, `workflows`, …):

- `collaboration.schemas.ts`
  - `CollaborationRoleSchema` = `enum(['viewer','editor','owner'])`
  - `CollaborationGrantRoleSchema` = `enum(['viewer','editor'])`
  - `CollaboratorSchema` = `{ userId, displayName, role, source: 'direct'|'inherited'|'owner', invitedByUserId? }`
  - `CollaboratorListResponseSchema` = `{ owner, collaborators[] }`
  - `CreateInviteInputSchema` = `{ role, expiresInHours?, maxUses? }`
  - `InviteSchema` / `InviteResponseSchema` (carries the **raw token / URL
    once** on create only)
  - `AcceptInviteResponseSchema` = `{ resourceType, resourceId, role }`
  - `UpdateCollaboratorInputSchema` = `{ role }`
- Inferred TS types only; no server imports leak to the web app.

Also extend the workflow/project response DTOs (or add a sibling field) so
the canvas/project UI receives the **viewer's effective role** without a
second round-trip — e.g. `WorkflowResponse.viewerRole: CollaborationRole`.

## 4. API surface

Owned by the new `apps/api/src/modules/collaboration/collaboration.routes.ts`,
mounted under `/api/collab` in `apps/api/src/app/api-router.ts`:

```text
POST   /api/collab/invites                         # owner creates a share link (resourceType+resourceId+role)
GET    /api/collab/invites?resourceType&resourceId # owner lists active links
DELETE /api/collab/invites/:id                     # owner revokes/rotates
POST   /api/collab/invites/:token/accept           # authenticated user redeems → upserts grant

GET    /api/projects/:id/collaborators             # owner+collaborators view (with inherited badges)
PATCH  /api/projects/:id/collaborators/:userId     # owner changes role
DELETE /api/projects/:id/collaborators/:userId     # owner removes (or self-leave)

GET    /api/workflows/:id/collaborators
PATCH  /api/workflows/:id/collaborators/:userId
DELETE /api/workflows/:id/collaborators/:userId
```

Every route resolves access through `AccessAuthorizer`. Management routes
require `owner`; `GET collaborators` requires any access; `accept` only
requires authentication plus a valid token.

Each new route must be hand-registered in the typed `ClientSchema` in
`apps/api/src/client.ts` (the typed client is hand-maintained, not derived —
see `chat-multithread-and-model-availability` memory and existing entries
for `/api/projects/...`).

### List semantics

Collaborator rosters and active-invite lists are **complete-scope by product
contract** (you always show everyone with access / every live link), not
growing user-history surfaces. They read by resource — collaborator rows use
the `(resourceId, userId)` primary-key prefix and invites use
`collaboration_invites_resource_idx (resource_type, resource_id)` — so they are
bounded and indexed without cursor pagination, matching the documented
story-asset-board exception in the API rules. The `*_collaborators_user_idx`
indexes exist for a future "shared with me" reverse lookup.

## 5. Repositories & test doubles

- `collaborators.repository.ts` (+ Drizzle impl) — grant upsert/list/delete,
  and the join reads used by the authorizer.
- `invites.repository.ts` (+ Drizzle impl) — invite CRUD by id and by
  `tokenHash`, atomic invite-use claim plus collaborator upsert on accept.
- Bounded-context test doubles under
  `apps/api/src/test/doubles/collaboration/` (per the testing standard — do
  not extend a catch-all fake).
