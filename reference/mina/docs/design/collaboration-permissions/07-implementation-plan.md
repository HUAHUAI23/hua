# 07 — Implementation Plan

Milestones are ordered so each one is independently shippable and keeps the
owner-only path green throughout. The split between *identity* and *data
ownership* (M1) is the foundation; everything else builds on the authorizer.

## M1 — Authorization kernel (behavior-preserving)

- Add `project_collaborators`, `workflow_collaborators`,
  `collaboration_invites` to `schema.ts` (`db:push`).
- New `apps/api/src/modules/collaboration`: `AccessAuthorizer`
  implementation + `collaborators.repository.ts` (Drizzle) + bounded-context
  test doubles.
- Replace `WorkflowsService.assertAccountAccess` and the
  `accountId !==` checks in `ProjectsService` with the authorizer; thread
  `ownerAccountId`/`role` through to callers.
- Wire the authorizer in `apps/api/src/app/dependencies.ts`.
- **Exit criteria**: full `bun run check` green; owner-only behavior
  unchanged; authorizer unit tests cover owner / direct / inherited /
  `max(role)` / no-access(404).

## M2 — Sharing & collaborator management

- Contracts module `packages/contracts/src/modules/collaboration` + types.
- `invites.repository.ts`, `collaboration.service.ts`,
  `collaboration.routes.ts`; mount under `/api/collab`; register routes in
  `apps/api/src/client.ts`.
- `GET collaborators` (with inherited badges) + role PATCH/DELETE +
  self-leave.
- Web: Share dialog (link create/list/revoke), collaborator roster,
  "Shared with me" indicators; `accept` redemption route + login redirect.
- **Exit criteria**: request-level tests for create/accept/revoke/list and
  the owner-only guards; accept is idempotent and respects expiry/max-uses.

## M3 — Permission enforcement

- REST/chat `editor`/`owner` guards per the matrix
  (`createRun`, chat writes, move-canvas, manage).
- Chat reads opened to workflow collaborators; thread homing prepared
  (account = owner, `created_by_user_id` set).
- Yjs WS: resolve role on `onOpen`, tag connection `canWrite`, drop inbound
  doc updates from viewers (keep awareness + outbound sync).
- Web: `useCanvasPermissions`, read-only canvas/chat for viewers, "View
  only" badge, Yjs command no-op guard.
- **Exit criteria**: tests that a viewer's REST mutations 403 and a viewer's
  inbound Yjs update is not persisted/broadcast, while their awareness is.

## M4 — Billing attribution

- Add `actor_user_id` to `billing_transactions` (+ index),
  `workflow_runs.actor_user_id`, `chat_threads.created_by_user_id`.
- Pass `ownerAccountId` (not `actor.accountId`) into run/billing; set
  `actor_user_id` on holds/captures/refunds and AI usage; home shared-canvas
  threads on the owner.
- `GET /api/billing/transactions` optional `actorUserId` filter +
  "spend by collaborator" view.
- **Exit criteria**: tests that a collaborator-triggered run/AI charge debits
  the owner account and records the actor; viewers never produce charges.

## M5 — Presence cursors

- Real identity in `workflow-presence.ts` (userId/name/color from auth).
- `setLocalCursor` + rAF `publishLocalCursor` from pane `onPointerMove`;
  clear on leave/blur.
- `CollaboratorCursorsLayer` overlay (cursors + name labels + selection
  rings + optional drag ghosts) and a presence avatar stack in the header.
- `collaboration.access.changed` event on the workflow event WS; client
  reacts (leave / flip to read-only); room downgrades `canWrite` on signal.
- **Exit criteria**: two-client manual/e2e check — cursors, selection rings,
  live revoke→read-only, viewer cursor visible to others.

## Cross-cutting

- **Docs**: update `docs/architecture.md` (Accounts & Auth / Task &
  Workflow Core) once M1–M4 land, and `docs/setup-and-operations.md` if any
  env var is added. Update the audit report if this changes the engineering
  baseline.
- **i18n**: add semantic message keys for the share dialog, roles, "View
  only", and the `COLLABORATION_ROLE_REQUIRED` error in both `en` and
  `zh-Hans`; compile Paraglide.
- **Testing**: every new route gets a Bun request-level test; the authorizer
  and invite lifecycle get unit tests; presence/permission web logic gets
  focused specs. Run `bun run check` before each milestone merge.

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| Splitting identity/ownership touches many call sites | M1 is behavior-preserving and fully tested before any sharing is exposed |
| Viewer write slips through a non-Yjs path | Canvas mutation is Yjs-only; REST has no canvas-write route; both surfaces guarded |
| Owner credits drained by a collaborator | Only editors can spend; attribution surfaced; per-collaborator caps designed as a later increment |
| Demoted user keeps editing until reconnect | `collaboration.access.changed` event + room `canWrite` re-check on signal |
| Typed client drift | `client.ts` `ClientSchema` updated in the same change as each new route (hand-maintained by convention) |
