# 01 — Domain Model

## 1. Vocabulary

### Capability

```ts
export type AiCapability = 'image' | 'video' | 'llm'
```

The set is closed for this release. Image and video are task-provider capabilities; LLM covers Agent chat and the independent screenwriting runtime.

### Credential source and billing

```ts
export type CredentialSource = 'system' | 'user'
export type BillingMode = 'platform_credit' | 'byok'

export const billingModeForSource = (source: CredentialSource): BillingMode =>
  source === 'user' ? 'byok' : 'platform_credit'
```

`BillingMode` is derived and cannot be saved independently from the source. A user-key operation cannot be charged as platform credit, and a system-key operation cannot be labelled BYOK.

### Logical credential

A logical credential is the account-owned selectable object:

```ts
export interface AiProviderCredential {
  id: string
  accountId: string
  capability: AiCapability
  provider: AiCredentialProvider
  label: string
  currentVersionId: string
  state: 'active' | 'retired'
}
```

It contains no secret. A label-only edit changes this object; a secret or provider configuration edit creates a version.

### Immutable credential version

```ts
export interface AiProviderCredentialVersion {
  id: string
  credentialId: string
  baseUrl?: string
  encryptedSecret: SealedSecret
  providerConfig: AiCredentialProviderConfig
  verificationStatus: 'unverified' | 'verified' | 'invalid'
  revokedAt?: string
  createdAt: string
}
```

Version contents never change. Operational metadata such as verification status, last error and last-used time may be updated without changing the secret/configuration snapshot.

### Capability setting

Each account has one effective selection per capability:

```ts
export type AccountAiCapabilitySetting =
  | { capability: AiCapability; source: 'system'; credentialId?: never; revision: number }
  | { capability: AiCapability; source: 'user'; credentialId: string; revision: number }
```

Absent rows mean `source = system`, preserving current installations. A write materializes the row and increments its revision.

## 2. Providers and configuration

```ts
export type AiCredentialProvider = 'google' | 'volcengine' | 'openai_compatible'
```

Allowed combinations are explicit:

| Capability | Provider | Version configuration |
|---|---|---|
| image | google | optional allowed model IDs; fixed endpoint |
| image | volcengine | registry-model to Ark model/deployment mapping; fixed endpoint |
| video | google | optional allowed model IDs; fixed endpoint |
| video | volcengine | registry-model to Ark model/deployment mapping; fixed endpoint |
| llm | openai_compatible | HTTPS base URL, required main model, optional fast/judge models, structured-output capability |

Every other capability/provider pair is rejected by contracts and service validation.

For image/video, an empty allowed-model list means every Mina registry model served by that provider, but a Volcengine version still needs a usable upstream alias mapping. For LLM, `mainModel` is always required; an empty model array is not a valid substitute.

## 3. Effective selection

Resolution uses three inputs: billable account, capability and, when known, expected provider.

| Platform system credentials | Account source | User credential | Effective result |
|---|---|---|---|
| on | system | any | system / platform credit |
| off | system | any | `AI_SYSTEM_CREDENTIALS_DISABLED` |
| on or off | user | active and compatible | pinned user version / BYOK |
| on or off | user | missing | `AI_CREDENTIAL_MISSING` |
| on or off | user | retired | `AI_CREDENTIAL_RETIRED` |
| on or off | user | invalid | `AI_CREDENTIAL_INVALID` |
| on or off | user | revoked | `AI_CREDENTIAL_REVOKED` |
| on or off | user | provider mismatch | `AI_CREDENTIAL_PROVIDER_MISMATCH` |

There is no fallback edge from a failed user selection to system.

## 4. Ownership

The billable owner is derived from the durable resource:

- Direct task and estimate: task input account already represents the billable account.
- Workflow: workflow owner account, even when an accepted collaborator starts the run.
- Chat/Agent: chat thread or target resource owner.
- Screenwriting: script owner account.
- Account settings: authenticated account owner.

The actor is still used for authentication, risk checks and audit. The owner account is used for credential resolution and provider spend.

All pinned resolution takes the expected owner, capability and provider. A version ID alone is never sufficient authority.

## 5. Durable binding rules

### Image and video tasks

Task creation resolves the current version once and persists:

```ts
interface TaskExecutionBinding {
  credentialSource: CredentialSource
  credentialVersionId?: string // internal only
}
```

Every later start/poll/cancel reopens that immutable version. Switching the capability setting or creating a new credential version does not alter the task.

### Agent

`AgentResponder` resolves one LLM binding after the assistant run has been created and before the first chain call. The binding travels in runtime input and every chain helper uses it. A retry that creates a new assistant run resolves the then-current version.

### Screenwriting

Creating the unique running `script_step_run` is the execution claim. The creator resolves and persists one credential version before model execution. Automatic repair and main/fast/judge tiers use model IDs from that version. A later request reopens the step's pinned binding.

The selection assistant is a separate, short operation. It resolves once per request and records the version in its trace.

### Workflow

A workflow run does not freeze every future task credential at run creation. Each executable node freezes its binding when `WorkflowNodeExecutor` creates the durable task. This lets long workflows intentionally pick up a newly selected version for nodes that have not yet created tasks, while already created tasks remain stable.

Workflow balance preflight evaluates the snapshot's reachable executable node capabilities. It requires positive platform balance if at least one required capability currently resolves to `platform_credit`; each task performs the final authoritative check at creation.

## 6. Lifecycle and revocation

| State/action | New operations | Pinned operations |
|---|---|---|
| active + unverified | allowed; first real success verifies | allowed |
| active + verified | allowed | allowed |
| active + invalid | rejected until a new version is written | existing calls fail with provider auth error |
| retired logical credential | rejected | version remains usable |
| revoked version | rejected | rejected immediately |

Retiring the active credential requires one atomic choice:

- activate a compatible replacement; or
- explicitly switch the capability to system, which can itself be unavailable when the platform switch is off.

The service never silently performs that choice.

## 7. Platform switch semantics

`systemCredentialsEnabled` is an outbound kill switch, not just a UI preference.

- New system selections and operations fail while disabled.
- Before every system-key provider request, the router/binding checks the current database setting.
- Already queued system-bound tasks may therefore fail with `AI_SYSTEM_CREDENTIALS_DISABLED`.
- User-key requests are unaffected.
- Disabling the switch never rewrites account selections; re-enabling restores prior system selections only.

Because this is a safety switch, a process-local cache that can remain stale is not an acceptable source of truth.

## 8. Billing and trace invariants

### Tasks

BYOK task pricing preserves metric and usage estimates but sets estimated and actual platform cost to zero. Existing lifecycle guards then naturally skip hold and capture. The task row remains fully observable.

### LLM calls

Agent and Screenwriting record provider, model, tokens, latency, request evidence and credential source. User-source traces stop before platform pricing and ledger writes.

### Guard behavior

Risk checks always run for actor and billable owner. Balance checks run only when the resolved billing policy includes platform credit. Route guards do not make the final billing decision before credential resolution.

## 9. Error behavior

Configuration errors use BYOK-specific codes such as missing, invalid, retired, provider mismatch, endpoint rejected and system credentials disabled. Provider runtime 401/403 continues to use the existing provider-auth failure classification and additionally marks the exact user version invalid on a best-effort basis.

User credential errors are terminal for the current provider attempt. They do not enter the generic transient retry loop and never disclose upstream response bodies or secret fragments.
