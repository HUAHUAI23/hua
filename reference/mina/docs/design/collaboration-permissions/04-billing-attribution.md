# 04 — Billing & Attribution

**Decision (locked): the resource owner account pays; the acting user is
recorded for attribution; only editors can spend.**

## 1. Why owner-pays

Three account-scoped concerns make per-actor billing expensive and fragile:

- **Credits** — `accounts.credit_balance` is the single read model;
  `BillingService` locks the account row `FOR UPDATE` per mutation.
- **Holds & ledger** — `billing_holds` and `billing_transactions` are
  account-scoped with account-scoped idempotency keys (`schema.ts:305`+).
- **Storage** — object-storage keys are `users/{accountId}/...`; outputs,
  media objects, and previews all live under the owner account.

If a collaborator's own account paid, every task hold, output media object,
and ledger row would have to be re-homed across accounts mid-flow — a large
correctness surface for little product gain.

Crucially, **owner-pays is already the de-facto behavior**:

- `WorkflowRunsService.createRunFromSnapshot` sets
  `run.accountId = workflow.accountId` (`workflow-runs.service.ts:142`), so
  the task hold and capture already hit the owner.
- AI chat charges hit `thread.accountId`.

So owner-pays is mostly *keeping* current behavior while making it correct
under collaboration.

## 2. What changes

### a) Keep runs/tasks on the owner — make it explicit

`createRun` is called with `actor.accountId` today and that *happens* to
equal the owner. After the choke-point refactor it is called by a
collaborator, so:

- Authorize with `requireWorkflowRole(actor.userId, id, 'editor')`.
- Load the workflow's `ownerAccountId` from the grant and pass **that** as
  the run/billing account (do **not** pass `actor.accountId`).
- Set `workflow_runs.actor_user_id = actor.userId`.

The hold/capture path is otherwise unchanged.

### b) Home shared-canvas chat threads on the owner

In `ChatService.createThread`, when the thread has a `workflowId`:

- `account_id = resolveWorkflowAccess(actor.userId, workflowId).ownerAccountId`
- `created_by_user_id = actor.userId`

AI calls already bill `input.accountId` (the chain run's account, derived
from the thread). With the thread homed on the owner, token charges land on
the owner automatically — no change to `llm-trace.service.ts` billing logic,
only to which account the thread carries.

### c) Attribution column on the ledger

Add `billing_transactions.actor_user_id` and populate it on every
collaboration-incurred charge (task hold/capture/refund and AI usage). The
charge stays under the owner `account_id`; `actor_user_id` answers "who ran
this up". Index `(account_id, actor_user_id, created_at)` powers a
"spend by collaborator" view following the existing structured-column,
cursor-paginated screening pattern (never JSON scans) per the API rules.

`actor_user_id` flows in via the existing metadata path: the run/thread
carries it, lifecycle code copies it onto the hold and the settlement
transactions. For legacy/owner-only activity it equals the owner user.

## 3. Spend guardrails

- **Editors only.** Viewers cannot create runs, node tasks, or chat sends
  (enforced in [`03-permissions-and-enforcement.md`](./03-permissions-and-enforcement.md)).
  Granting `editor` is therefore explicitly "this person may spend my
  credits"; the share UI should say so.
- **Insufficient balance** is an owner-account condition and surfaces the
  same way it does today (hold creation fails) — the acting collaborator
  sees a normal "insufficient credits" error for the owner's account, not
  their own.
- **Out of scope for v1 (design hooks only):** per-collaborator spend caps,
  collaborator-funded "bring your own credits", and owner spend
  notifications. The `actor_user_id` column is the foundation that makes
  these incremental later.

## 4. What the owner sees

The billing transaction list (`GET /api/billing/transactions`) gains an
optional `actorUserId` filter. The overview can show "spend by collaborator"
grouped on the indexed column. No new ledger or financial event type is
introduced — attribution is a dimension on the existing append-only ledger.
