# 01 — Domain Model

## 1. Principal, resource, role

- **Principal** = a **user** (`users.id`), carried on every request as
  `AuthActor.userId` (`apps/api/src/modules/accounts/auth-context.ts`).
  We authorize the *acting user*, never the account.
- **Resource** = a `project` or a `workflow` (canvas).
- **Role** is an ordered enum:

  ```text
  viewer  <  editor  <  owner
  ```

  - `owner` is **implicit**, derived from
    `resource.accountId → accounts.ownerUserId`. It is not stored as a
    collaborator row.
  - `editor` and `viewer` are explicit grants.

### Why principal = user, not account

Every product table is `account_id`-scoped, and each account has exactly
one `ownerUserId` (`schema.ts:286`). Today that makes account ≈ user.

If we made collaboration "add users to an account", we would entangle three
independent account-scoped concerns — **credit balance**, **object-storage
key namespace** (`users/{accountId}/...`), and the **billing ledger** — with
per-resource sharing. Sharing is per project/canvas, not whole-account, so
account membership is the wrong grain. Resource-level grants keyed on
`user_id` keep the account as a pure billing/storage tenant and add a thin
authorization layer on top.

## 2. The identity vs ownership split

This is the core refactor. Today a route does:

```ts
const actor = await requireAuthActor(c, accountsService)
await workflowsService.getWorkflow(id, actor.accountId) // 404 unless owner
```

`actor.accountId` is overloaded: it is both *the caller's identity* and
*the data partition to read*. For collaboration these diverge — a user in
account B legitimately reads/writes a workflow owned by account A.

After this design:

| Concern | Source |
|---|---|
| Who is acting (permission, attribution) | `actor.userId` |
| Whose data/storage/credits (reads, billing) | `AccessGrant.ownerAccountId` |

Services stop scoping by `actor.accountId` and instead:

1. authorize via `AccessAuthorizer` (returns role + `ownerAccountId`), then
2. read/write data under `ownerAccountId`, and
3. record `actor.userId` for attribution.

## 3. Inheritance: project → its canvases

Requirement: *a canvas moved into a collaborative project automatically
inherits the project's collaborators; project collaborators can see all of
the project's canvases.*

We implement this by **computation at authorization time, not by copying
rows.** A canvas links to at most one project through the existing
`project_workflows` table (it already has
`project_workflows_workflow_uidx`, so the parent project is unambiguous —
`schema.ts:929`).

Effective workflow access for `userId`:

```text
roles = []
if workflow.account.ownerUserId == userId        → roles += owner
if exists workflow_collaborators(workflow, user)  → roles += that role
project = project_workflows.project_for(workflow)
if project:
    if project.account.ownerUserId == userId          → roles += owner
    if exists project_collaborators(project, user)     → roles += that role
effectiveRole = max(roles)            // none → 404 (treated as not found)
```

Consequences (all free, no migration):

- Drag a canvas into a shared project → every project collaborator can
  immediately open that canvas at their project role.
- Remove the canvas from the project → inherited access disappears; only
  the canvas's own direct grants remain.
- A direct workflow grant can be *higher* than the inherited project grant
  (e.g. project viewer but canvas editor); `max(role)` makes the canvas win.

Projects resolve symmetrically but without an "inherited from" step:

```text
if project.account.ownerUserId == userId          → owner
elif project_collaborators(project, user)          → that role
else                                               → 404
```

## 4. The `AccessAuthorizer` choke point

All access decisions funnel through one port owned by the new
`apps/api/src/modules/collaboration` bounded context:

```ts
export type CollaborationRole = 'viewer' | 'editor' | 'owner'

export interface AccessGrant {
  role: CollaborationRole
  ownerAccountId: string
  source: 'owner' | 'workflow' | 'project'
}

export interface AccessAuthorizer {
  // Throws HttpError 404 (WORKFLOW_NOT_FOUND / PROJECT_NOT_FOUND) when the
  // user has no access at all — "not found" not "forbidden", so existence
  // of private resources is not leaked.
  resolveWorkflowAccess(userId: string, workflowId: string): Promise<AccessGrant>
  resolveProjectAccess(userId: string, projectId: string): Promise<AccessGrant>

  // Convenience guards that throw 403 when the role is insufficient.
  requireWorkflowRole(userId: string, workflowId: string, min: CollaborationRole): Promise<AccessGrant>
  requireProjectRole(userId: string, projectId: string, min: CollaborationRole): Promise<AccessGrant>
}
```

Design rules:

- It **replaces** `WorkflowsService.assertAccountAccess` (`workflows.service.ts:312`)
  and the `workflow.accountId !== accountId` checks in `ProjectsService`
  (`projects.service.ts:241`).
- `WorkflowsService`, `ProjectsService`, `ChatService`, and
  `WorkflowRunsService` depend on the **interface**, injected through
  `apps/api/src/app/dependencies.ts`. They never import the collaborator
  tables. This keeps the ACL concern in one module (decoupling +
  maintainability).
- Resolution is 1–2 indexed reads. On the long-lived Yjs WebSocket it is
  resolved **once per connection** and cached on the connection (see
  [`03-permissions-and-enforcement.md`](./03-permissions-and-enforcement.md)).
- "No access" maps to **404**, not 403, matching the current behavior of
  `assertAccountAccess` and avoiding private-resource enumeration. Role
  *too low for a specific action* (e.g. a viewer calling run) maps to
  **403**.

## 5. Glossary

| Term | Meaning |
|---|---|
| owner account | `resource.accountId`; the billing/storage tenant. Pays for everything. |
| owner user | `owner account.ownerUserId`; implicit `owner` role. |
| collaborator | a user with an explicit `viewer`/`editor` grant on a resource. |
| direct grant | a row in `workflow_collaborators` / `project_collaborators`. |
| inherited grant | access a user has on a canvas *because* they have a project grant. |
| actor | the user performing the current request (`actor.userId`). |
