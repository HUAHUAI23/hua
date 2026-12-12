# 06 — Engineering Map

This map records the landed implementation relative to repository baseline `dc5d0d3`. It includes both Screenwriting model entry points and the current ownership/idempotency boundaries; paths removed from the original proposal are intentionally absent.

## 1. Database group

### Shared contracts

Create:

```text
packages/contracts/src/modules/ai-credentials/credential.schemas.ts
packages/contracts/src/modules/ai-credentials/platform.schemas.ts
packages/contracts/tests/ai-credentials.test.ts
```

Modify:

```text
packages/contracts/src/index.ts
packages/contracts/package.json
packages/contracts/src/modules/tasks/task.schemas.ts
packages/contracts/src/modules/tasks/model-catalog.schemas.ts
packages/contracts/src/modules/agent/llm-trace.schemas.ts
packages/contracts/src/modules/screenwriting/run.schemas.ts
```

Contracts add capability/provider discriminated credential inputs, masked read models, settings revisions, platform readiness and public `billingMode`. Internal credential version IDs do not appear in task responses.

### Drizzle schema and rollout

Modify:

```text
apps/api/src/db/schema.ts
docs/setup-and-operations.md
```

The repository currently uses `db:push` and has no committed migration baseline. Do not commit a generated full-schema first migration as part of this feature; use an operator-reviewed additive schema diff until a formal baseline exists.

Add tables:

```text
ai_provider_credentials
ai_provider_credential_versions
account_ai_capability_settings
platform_settings
ai_credential_audit_events
```

Add internal columns:

```text
tasks.credential_source
tasks.credential_version_id
agent_llm_calls.credential_source
agent_llm_calls.credential_version_id
script_llm_calls.credential_source
script_llm_calls.credential_version_id
script_step_runs.credential_source
script_step_runs.credential_version_id
```

Modify repository mappings/tests:

```text
apps/api/src/modules/tasks/tasks.drizzle-repository.ts
apps/api/src/modules/tasks/tasks.drizzle-repository.test.ts
apps/api/src/modules/agent/repositories/llm-calls.repository.ts
apps/api/src/modules/agent/repositories/drizzle-llm-calls.repository.ts
apps/api/src/modules/screenwriting/runtime.repository.ts
apps/api/src/modules/screenwriting/runtime.drizzle-repository.ts
apps/api/src/test/doubles/screenwriting/fake-screenwriting-runtime.repository.ts
```

## 2. Backend runtime group

### Credential management

Create:

```text
apps/api/src/modules/ai-credentials/ai-credentials.repository.ts
apps/api/src/modules/ai-credentials/ai-credentials.drizzle-repository.ts
apps/api/src/modules/ai-credentials/ai-credentials.service.ts
apps/api/src/modules/ai-credentials/ai-credentials.routes.ts
apps/api/src/modules/ai-credentials/credential-resolver.ts
apps/api/src/modules/ai-credentials/credential-errors.ts
apps/api/src/modules/ai-credentials/*.test.ts
```

The repository owns transactions that create a logical credential plus version and optionally activate it. Resolver queries join version to logical credential and filter expected account/capability/provider before decrypting.

### Tasks and providers

Create:

```text
apps/api/src/modules/tasks/execution-binding.ts
```

Modify:

```text
apps/api/src/modules/tasks/tasks.service.ts
apps/api/src/modules/tasks/tasks.routes.ts
apps/api/src/modules/tasks/lifecycle.ts
apps/api/src/modules/tasks/models/model-spec.ts
apps/api/src/modules/tasks/models/provider-router.ts
apps/api/src/modules/tasks/models/model-catalog.service.ts
apps/api/src/modules/tasks/providers/google/common/client.ts
apps/api/src/modules/tasks/providers/google/image/gemini.spec.ts
apps/api/src/modules/tasks/providers/google/video/veo.spec.ts
apps/api/src/modules/tasks/api-formats/volcengine-ark/client.ts
apps/api/src/modules/tasks/api-formats/volcengine-ark/seedream.caller.ts
apps/api/src/modules/tasks/api-formats/volcengine-ark/seedance.caller.ts
```

Tests/doubles affected:

```text
apps/api/src/modules/tasks/tasks.service.test.ts
apps/api/src/modules/tasks/models/model-catalog.service.test.ts
apps/api/src/modules/tasks/providers/model-specs.test.ts
apps/api/src/modules/tasks/providers/provider-mappers.test.ts
apps/api/src/modules/tasks/providers/media-resolving-task-provider.test.ts
apps/api/src/test/app.ts
```

Task creation moves idempotency lookup before billing resolution, persists immutable binding and uses zero-cost pricing for BYOK. `ProviderRouter` injects per-call credentials while leaving scheduler and lifecycle ports stable.

### Agent/chat LLM

Modify:

```text
apps/api/src/modules/chat/ai-chat-provider.ts
apps/api/src/modules/chat/assistant-responder.ts
apps/api/src/modules/chat/chat.repository.ts
apps/api/src/modules/chat/chat.drizzle-repository.ts
apps/api/src/modules/chat/chat-mappers.ts
apps/api/src/modules/chat/chat.routes.ts
apps/api/src/modules/chat/chat.service.ts
apps/api/src/modules/agent/agent-responder.ts
apps/api/src/modules/agent/core/chain-module.ts
apps/api/src/modules/agent/core/runtime/llm-stream.ts
apps/api/src/modules/agent/core/runtime/llm-trace.ts
apps/api/src/modules/agent/repositories/llm-calls.repository.ts
apps/api/src/modules/agent/repositories/drizzle-llm-calls.repository.ts
apps/api/src/modules/agent/services/llm-trace.service.ts
```

The durable chat-assistant run stores the source/version binding before execution. `AgentResponder.isEnabled()` remains a synchronous construction-time availability check; actual account binding and the strong system switch are resolved when each run executes. Test fakes and every `Pick<ChainRuntimeDeps, ...>` compile seam carry the binding fields.

### Screenwriting LLM

Modify:

```text
apps/api/src/modules/screenwriting/capability/model-gateway.ts
apps/api/src/modules/screenwriting/capability/ai-sdk-model-gateway.ts
apps/api/src/modules/screenwriting/engine/step-runner.ts
apps/api/src/modules/screenwriting/runtime.repository.ts
apps/api/src/modules/screenwriting/runtime.drizzle-repository.ts
apps/api/src/modules/screenwriting/services/script-stages.service.ts
apps/api/src/modules/screenwriting/services/script-documents.service.ts
apps/api/src/modules/screenwriting/services/script-llm-trace.service.ts
apps/api/src/modules/screenwriting/screenwriting.routes.ts
```

Tests:

```text
apps/api/src/modules/screenwriting/capability/ai-sdk-model-gateway.test.ts
apps/api/src/modules/screenwriting/engine/stage-machine.test.ts
apps/api/src/modules/screenwriting/services/script-stages.service.test.ts
```

Both stage-step execution and selection-assistant generation must receive bindings. Current stage ownership and validation-recovery changes remain intact.

### Workflow and guard

Modify:

```text
apps/api/src/modules/security/operation-guard.ts
apps/api/src/modules/tasks/tasks.routes.ts
apps/api/src/modules/workflows/workflows.routes.ts
apps/api/src/modules/workflows/workflows.service.ts
apps/api/src/modules/screenwriting/screenwriting.routes.ts
```

Workflow preflight moves after snapshot creation and extracts reachable image/video capabilities. LLM is checked independently at Agent/Screenwriting entry points. Services keep final authoritative checks to close route/service races.

### Dependency graph

Modify:

```text
apps/api/src/app/dependencies.ts
apps/api/src/app/api-router.ts
apps/api/src/client.ts
apps/api/src/index.test.ts
apps/api/src/test/app.ts
```

Feature-off construction resolves new operations through system credentials. If a complete keyring is retained, the account resolver remains wired so already-pinned BYOK work can drain; feature-on startup requires and validates that keyring synchronously. The dependency graph wires repositories, resolver, model bindings, provider router and routes in both modes.

## 3. Security group

Create:

```text
apps/api/src/lib/crypto/secret-box.ts
apps/api/src/lib/crypto/secret-box.test.ts
apps/api/src/modules/ai-credentials/credential-endpoint.ts
apps/api/src/modules/ai-credentials/credential-endpoint.test.ts
apps/api/src/modules/ai-credentials/credential-http-transport.ts
apps/api/src/modules/ai-credentials/credential-http-transport.test.ts
apps/api/src/modules/ai-credentials/platform-settings.repository.ts
apps/api/src/modules/ai-credentials/platform-settings.drizzle-repository.ts
apps/api/src/modules/ai-credentials/platform-settings.service.ts
apps/api/src/modules/ai-credentials/platform-settings.routes.ts
apps/api/src/modules/ai-credentials/platform-settings*.test.ts
```

Modify:

```text
apps/api/src/config/env.ts
.env.example
packages/i18n/src/api-errors.ts
```

The endpoint policy is asynchronous when DNS is involved. Custom-endpoint clients must use the safe transport rather than raw global `fetch`. Verification rate limits and management audit use PostgreSQL so behavior is shared across instances.

## 4. Frontend group

Create:

```text
apps/web/src/features/account/api/ai-credentials.client.ts
apps/web/src/features/account/components/ai-credentials-panel.tsx
apps/web/src/features/account/components/platform-ai-panel.tsx
apps/web/src/features/account/domain/ai-credentials.ts
apps/web/src/features/account/hooks/use-ai-credentials.ts
apps/web/src/routes/account.ai-credentials.tsx
apps/web/src/routes/account.platform-ai.tsx
```

Modify:

```text
apps/web/src/features/account/api/account-keys.ts
apps/web/src/app/app-shell.tsx
apps/web/src/routeTree.gen.ts
apps/web/src/features/agent-settings/domain/generation-profile-defaults.ts
apps/web/src/features/workflow-canvas/forms/field-groups/ModelConfigToolbar.tsx
packages/i18n/messages/en.json
packages/i18n/messages/zh-Hans.json
packages/i18n/src/api-errors.ts
```

Saving credentials invalidates every model/cost/default query, not only the model list. Secret-bearing create/update mutations have zero cache retention and clear component state after success; endpoint/model-policy edits require key re-entry and append a version.

Tests cover form parsers, navigation/storage policy, model defaults and billing labels; API route tests cover authentication, tenant isolation and administrator enforcement. Web typecheck/build validate both panels and generated routes, and the existing root `bun run test` includes the web workspace.

## 5. Explicitly unchanged boundaries

- `TaskProvider` remains the scheduler/lifecycle port.
- `MediaResolvingTaskProvider` continues to wrap provider output resolution.
- `TaskLifecycle` keeps hold/capture guards and does not branch on credential source.
- Existing billing ledger schemas remain unchanged.
- Workflow graph storage format does not gain credential data.
- Existing Screenwriting method snapshots and document validation semantics remain unchanged.

## 6. Removal list

The implementation deletes or avoids:

- mutable in-place secret replacement;
- hard credential deletion while executable records reference a version;
- public task credential IDs;
- `AI_CREDENTIAL_REJECTED` as a duplicate runtime auth error;
- `AssistantChatResponder.isEnabledForAccount` expansion of an unused port;
- arbitrary Google/Volcengine base URLs;
- process-local platform-switch correctness claims;
- account-only Screenwriting binding memoization;
- the stale assertion that repository tests do not run web tests.
