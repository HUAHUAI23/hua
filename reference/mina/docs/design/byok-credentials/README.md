# BYOK Credentials

> **Superseded in part (2026-10-08):** a capability no longer selects one credential, and runs and tasks no longer pin a version at creation. A capability set to `user` uses every usable connection of the account as a pool, split by each connection's weight; the channel is chosen per submission (media) or per call (language models), with failover. See [AI channel pools](../ai-channel-pool/README.md). Encryption, versioning, verification and the endpoint rules below are unchanged.


> Date: 2026-09-04
> Status: accepted — engineering implementation tracked in `helloagents/plan/202609041408_byok_credentials/`
> Scope: account-owned credentials for image, video and LLM calls

## Purpose

Mina currently builds provider clients from deployment environment variables and charges the resource owner's platform-credit balance. This design adds account-scoped Bring Your Own Key (BYOK) without changing the ownership model of projects, workflows, tasks, chats or scripts.

The design uses a logical credential with immutable secret/configuration versions. New operations resolve the logical credential's current version; durable operations persist the selected version and never drift when the account edits or switches credentials.

## User outcomes

- An account can configure separate credentials for `image`, `video` and `llm`.
- Each capability can explicitly select `system` or one account-owned credential.
- A collaborator-triggered operation uses the resource owner's binding and therefore the resource owner's provider spend.
- BYOK calls show that the provider bills the user's key, create no platform-credit hold and write no platform-credit ledger transaction.
- The platform can preview readiness and disable every system-key outbound call without disabling BYOK.
- Secrets are encrypted at rest, never returned after write and never placed in public task or trace contracts.

## Non-negotiable invariants

1. **No fallback:** a selected user credential that is missing, invalid, retired or incompatible fails explicitly; it never falls back to a system key.
2. **Owner billing:** resolution uses the billable resource owner's account, not necessarily the actor's account.
3. **Immutable execution binding:** a task or durable LLM run stores an immutable credential-version ID. Later account edits do not change that binding.
4. **Emergency override:** the platform system-credential switch is checked before every system-key outbound call and may stop an already queued system-bound operation.
5. **Derived billing:** `system -> platform_credit`; `user -> byok`. Billing mode is not independently writable.
6. **Trace without charge:** BYOK usage retains task/LLM traces while platform hold, capture and ledger writes are skipped.
7. **Provider compatibility:** a resolved binding must match account, capability and expected provider before a secret is decrypted or used.
8. **Server-only identity:** public APIs may expose source/billing mode and a masked key preview, but not internal version IDs or plaintext secrets.

## Scope decisions

### Provider endpoints

- Google image/video credentials use Mina's fixed official Google endpoint.
- Volcengine image/video credentials use Mina's fixed official Ark endpoint and versioned model-alias mappings.
- OpenAI-compatible LLM credentials may configure a custom HTTPS base URL and are subject to the hardened outbound endpoint policy.

This first release deliberately does not support custom Google or Volcengine proxy URLs. That removes most SSRF exposure and avoids combining a user key with platform-owned deployment aliases.

### Operation boundaries

| Operation | Binding lifetime |
|---|---|
| Image/video task | Task creation through start, poll and cancel |
| Agent assistant run | One assistant run and all of its chain LLM calls |
| Screenwriting step | One `script_step_run`, including main/fast/judge calls and automatic repair |
| Screenwriting selection assistant | One selection request |
| Workflow run | Each task node resolves when its durable task is created; workflow preflight examines the snapshot's required capabilities |

### Credential lifecycle

- Editing only a label updates the logical credential.
- Editing a key, endpoint or provider model configuration creates a new immutable version.
- `retired` stops new operations but preserves versions needed by durable work.
- `revoked` stops both new and pinned operations and is used for compromised keys.
- Physical secret deletion happens only after no retained executable record needs the version, or as part of explicit cryptographic shredding.

## Documents

- [01 — Domain model](./01-domain-model.md)
- [02 — Data model and contracts](./02-data-model.md)
- [03 — Runtime and enforcement](./03-runtime-and-enforcement.md)
- [04 — Frontend](./04-frontend.md)
- [05 — Security](./05-security.md)
- [06 — Engineering map](./06-engineering-map.md)
- [07 — Implementation plan](./07-implementation-plan.md)

## Rollout boundary

Database and backend support deploy with BYOK routes hidden behind a feature flag. The frontend is enabled only after task, LLM, billing and security tests pass. A rollback must stop new BYOK operations and drain or retain compatibility for pinned versions; enabling system credentials alone does not change accounts that explicitly selected `user`.
