# 07 — Implementation Plan

The work is tracked in `helloagents/plan/202609041408_byok_credentials/task.md` and is deliberately split into database, backend runtime, security and frontend groups. The feature remains dark until all four groups meet their gates.

## 0. Design baseline

Before code changes:

- freeze immutable-version, owner-account, no-fallback, derived-billing and kill-switch invariants;
- define operation boundaries for tasks, Agent, Screenwriting and workflows;
- enumerate current Screenwriting step and selection entry points;
- remove mutable delete/rollback/test assumptions from the old proposal.

Gate: all eight documents agree on table names, public/private fields, lifecycle and rollout semantics.

## 1. Database group

1. Add shared credential/platform contracts and exports.
2. Add logical credential, immutable version, normalized setting, platform setting and audit tables.
3. Add internal source/version columns to tasks and LLM/step-run records.
4. Update repository ports/adapters and test doubles.
5. Verify schema generation, but do not commit a full-schema first migration from this feature branch; preview and apply `db:push` only to an explicitly selected disposable or staging database.

Gate:

- existing rows read as system source;
- cross-account/capability references are rejected;
- rotating a credential creates a new row and keeps old versions readable;
- public schemas cannot serialize a secret or version ID;
- contracts typecheck and schema-generation smoke check pass;
- no unsafe full-schema baseline is introduced into the current migration-less repository.

## 2. Backend runtime group

1. Implement versioned credential repository, CRUD service, resolver and account routes.
2. Integrate task creation, estimate, catalog, provider context and client factories.
3. Integrate Agent per-run binding and no-charge trace behavior.
4. Integrate Screenwriting step-run and selection-assistant bindings.
5. Split risk/billing guard behavior and move workflow preflight behind snapshot analysis.
6. Wire dependencies with feature-off compatibility.

Gate:

- queued tasks use their original version after rotation/source switch;
- BYOK task/LLM calls produce traces but no hold/capture/ledger;
- collaborators resolve the durable resource owner's account;
- Agent and Screenwriting multi-call runs use one binding;
- mixed workflows require balance only when a reachable capability uses platform credit;
- API tests and typecheck pass.

## 3. Security group

1. Implement AES-256-GCM keyring and AAD-bound envelopes.
2. Enforce fixed Google/Volcengine endpoints and custom-LLM endpoint policy.
3. Route custom endpoint traffic through the safe transport.
4. Add distributed verification limits, audit events and safe status updates.
5. Implement platform readiness, optimistic write and strong outbound kill switch.
6. Map provider authentication failures to terminal credential invalidation.

Gate:

- key rotation/AAD/cross-tenant tests pass;
- private and reserved destinations, unsafe redirects and oversized responses are blocked;
- logs, responses and audits contain no key material;
- 401/403 does not enter generic retry;
- two service instances observe verification limits and platform disable consistently.

## 4. Frontend group

1. Add account credential client, query hooks, three capability cards and provider forms.
2. Add save-and-enable, rotate, verify, activate, retire and revoke flows.
3. Add admin platform readiness/disable page with revision-conflict recovery.
4. Make navigation and billing/storage shell platform-aware.
5. Display billing mode in model/estimate generation surfaces.
6. Add complete English/Simplified Chinese copy and component tests.

Gate:

- secrets are not restored from query data and are cleared after mutation;
- retirement cannot leave an impossible active selection;
- BYOK cost copy is driven by server billing mode;
- storage remains visible when credit billing is hidden;
- web tests and typecheck pass.

## 5. Repository verification

Run at minimum:

```bash
bun --filter @mina/contracts test
bun --filter @mina/contracts typecheck
bun --filter @mina/api test
bun --filter @mina/api typecheck
bun --filter @mina/web test
bun --filter @mina/web typecheck
bun run check:boundaries
bun run build
```

Run schema-application validation against a disposable database only. Do not run `db:push`, reset or drop commands against an unverified database URL. Until the repository establishes a formal migration baseline, production rollout needs an operator-reviewed schema diff and backup rather than a generated full-schema first migration.

The final audit searches for plaintext secret fields in response schemas/loggers, credential-version IDs in public task contracts, raw custom-endpoint `fetch` calls and unconditional positive-balance checks on BYOK entry points.

## 6. Deployment

1. Back up the target database, review the additive Drizzle diff and apply it through the repository's current `db:push` rollout process.
2. Deploy feature-off backend containing version readers and system-only compatibility.
3. Deploy frontend with route/navigation hidden while feature-off.
4. Enable BYOK for internal accounts and observe auth failures, latency and ledger-negative checks.
5. Enable account routes and UI broadly.
6. Preview readiness, migrate intended accounts and only then consider disabling platform credentials.

`MINA_BYOK_ENABLED` controls exposure and new BYOK creation. It must not make already pinned user operations unreadable after the feature has been enabled in production; compatibility readers remain deployed through the retention window.

## 7. Rollback

Turning `systemCredentialsEnabled` on does not move an account from `user` to `system`. Correct rollback is:

1. hide/disable new BYOK mutations;
2. stop creating new user-bound operations;
3. drain or explicitly revoke/cancel nonterminal user-bound work;
4. transactionally change intended capability settings to system;
5. keep immutable-version resolution until all retained executable rows are terminal;
6. roll back UI/runtime code only after that compatibility window.

Never delete version rows as an application rollback mechanism.

## 8. Completion criteria

The feature is complete only when:

- all four engineering groups are implemented and tested;
- the eight design documents match code and contracts;
- Drizzle schema generation reports no unaccounted code drift, no unsafe baseline migration is committed, and route trees are current;
- knowledge-base API/data/module/ADR documentation and changelog are updated;
- no plan task remains unchecked or lacks an explicit failure/skip reason;
- rollback can be executed without losing the ability to finish or inspect pinned operations.
