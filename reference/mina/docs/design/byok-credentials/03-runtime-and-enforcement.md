# 03 — Runtime and Enforcement

## 1. Module boundary

```text
apps/api/src/modules/ai-credentials/
  ai-credentials.repository.ts
  ai-credentials.drizzle-repository.ts
  ai-credentials.service.ts
  ai-credentials.routes.ts
  credential-resolver.ts
  credential-errors.ts
  credential-endpoint.ts
  credential-http-transport.ts
  platform-settings.repository.ts
  platform-settings.drizzle-repository.ts
  platform-settings.service.ts
  platform-settings.routes.ts
```

Consumers depend on narrow ports rather than CRUD services.

```ts
export interface AiCredentialResolver {
  resolveActive(input: {
    accountId: string
    capability: AiCapability
    expectedProvider?: AiProvider
  }): Promise<ResolvedProviderCredential>

  resolvePinned(input: {
    accountId: string
    capability: AiCapability
    expectedProvider: AiProvider
    credentialVersionId: string
  }): Promise<ResolvedProviderCredential>

  resolveSystem(input: {
    capability: AiCapability
    expectedProvider?: AiProvider
  }): Promise<ResolvedProviderCredential>

  billingMode(accountId: string, capability: AiCapability): Promise<BillingMode>
  describe(accountId: string): Promise<Record<AiCapability, CapabilityBinding>>
}
```

`billingMode` and `describe` never decrypt. `resolveActive` first validates logical ownership and compatibility, then reads/decrypts its current immutable version. `resolvePinned` requires the expected account, capability and provider; accepting a version ID alone is forbidden.

## 2. Resolved bindings

```ts
export type ResolvedProviderCredential =
  | {
      source: 'system'
      billingMode: 'platform_credit'
      capability: AiCapability
      provider: AiProvider
    }
  | {
      source: 'user'
      billingMode: 'byok'
      accountId: string
      credentialId: string
      credentialVersionId: string
      capability: AiCapability
      provider: AiProvider
      apiKey: string
      baseUrl?: string
      providerConfig: AiCredentialProviderConfig
    }
```

Plaintext keys exist only in the resolved value's request scope. They are never stored in shared caches, dependency singletons, errors or structured logs.

System bindings contain no environment secret. `resolveSystem()` reads the authoritative platform setting before the existing environment-configured client is invoked.

## 3. Image/video task path

### 3.1 Creation and idempotency

`TasksService.createTask` is the authoritative source for credential selection and billing. Route-level guards perform actor/risk checks only.

Order matters:

1. Validate actor and basic request.
2. Resolve an existing idempotent task and return it unchanged.
3. Parse task configuration and identify capability/provider/model.
4. Resolve the resource-owner account's active binding.
5. Check provider and allowed-model compatibility.
6. Check positive balance only for `platform_credit`.
7. Build pricing and persist the immutable execution binding.

```ts
const existing = await this.findIdempotentTask(input)
if (existing) return existing

const parsed = spec.parseConfig(input.config)
const credential = await this.credentials.resolveActive({
  accountId: input.accountId,
  capability: capabilityFromTaskKind(parsed.kind),
  expectedProvider: parsed.provider,
})

assertCredentialServesModel(credential, parsed.model)

const pricingInput = spec.getPricingInput(parsed)
const pricing = credential.billingMode === 'byok'
  ? zeroCostPricing(pricingInput)
  : (await this.estimateParsedConfigCost(parsed, pricingInput)).pricing

if (credential.billingMode === 'platform_credit') {
  await this.billingService?.requirePositiveBalance(input.accountId)
}
```

The server attaches a non-enumerable-in-JSON symbol binding while repository rows persist the two concrete columns:

```ts
withTaskExecutionBinding(task, credential.source === 'user'
  ? { source: 'user', credentialVersionId: credential.credentialVersionId }
  : { source: 'system' })
```

The public task response exposes `billingMode`, not `credentialVersionId`.

### 3.2 Pricing behavior

BYOK preserves billing metric and usage amount while setting platform costs to zero:

```ts
const zeroCostPricing = (input: PricingInput): TaskPricing => ({
  billingMetric: input.billingMetric,
  usageAmount: input.usageAmount,
  estimatedCost: 0,
  currency: 'credit',
})
```

Existing lifecycle behavior remains useful:

- no hold when estimated cost is zero;
- no capture without a hold ID;
- actual cost derived from a zero estimate remains zero.

`TaskLifecycle` does not receive a BYOK-specific branch. Tests must nevertheless prove start/poll/cancel failures, cancellation and terminal settlement do not create ledger activity for a user binding.

### 3.3 Deferred execution

`ProviderRouter` reopens the pinned version and builds call context:

```ts
private async contextFor(task: Task): Promise<ProviderCallContext> {
  const capability = capabilityFromTaskKind(task.config.kind)
  const spec = this.registry.getForTask(task)
  const binding = task.executionBinding.source === 'user'
    ? await this.credentials.resolvePinned({
        accountId: task.accountId,
        capability,
        expectedProvider: spec.provider,
        credentialVersionId: task.executionBinding.credentialVersionId,
      })
    : await this.credentials.resolveSystem({
        capability,
        expectedProvider: spec.provider,
      })

  return { credential: binding }
}
```

Every model spec accepts the same second argument:

```ts
export interface ProviderCallContext {
  credential: ResolvedProviderCredential
}

start(task, context): Promise<ProviderStartResult>
poll(task, context): Promise<ProviderPollResult>
cancel?(task, context): Promise<void>
```

`TaskProvider`, `MediaResolvingTaskProvider` and scheduler/lifecycle interfaces remain stable; `ProviderRouter` is the injection boundary.

### 3.4 Client factories

Provider specs stop owning one environment-built client and instead own a factory:

```ts
export interface GoogleClientFactory {
  forCall(context: ProviderCallContext): Promise<GoogleProviderClient>
}
```

For `system`, `ProviderRouter` has already resolved the strong kill switch for that start/poll/cancel call before the spec uses its environment client. For `user`, the spec creates a per-call client with the resolved key and fixed provider endpoint.

Volcengine receives `providerConfig.modelAliases` from the pinned version. It must never combine a user key with a platform channel's aliases, addresses or key.

### 3.5 Provider outcomes

Provider factories/router report outcomes through a best-effort observer:

```ts
export interface CredentialUsageObserver {
  reportSuccess(versionId: string): Promise<void>
  reportAuthFailure(versionId: string, errorCode: string): Promise<void>
}
```

- An accepted provider response marks an unverified version verified and updates last-used time.
- A user-key 401/403 marks that version invalid and returns the provider's existing auth-failure result.
- Observer storage failures are discarded without secret-bearing context and never replace or replay the provider result; aggregate failure metrics may be added independently.
- Authentication failures are terminal; timeout/5xx behavior keeps existing retry classification.

## 4. Estimates and model catalog

`POST /api/tasks/estimate` receives the authenticated/billable account ID. BYOK estimates return `billingMode: byok` and zero platform cost even when Mina has no pricing rule for a user-only model.

Availability is the intersection of:

```text
model registered in Mina
AND selected credential can serve provider/model
AND (
  user binding is usable
  OR system binding has an actual configured provider key and active pricing rule
)
```

Active pricing alone does not prove a system provider is configured. The catalog service receives a system-provider availability port derived from validated environment configuration.

Changing a credential or capability setting invalidates catalog, estimate and generation-profile reads on the frontend.

## 5. Agent LLM path

### 5.1 Binding resolver

```ts
export interface ChatModelBinding {
  model: LanguageModel
  credentialSource: CredentialSource
  credentialVersionId?: string
  modelId: string
  providerName: string
}

export interface ChatModelBindingResolver {
  resolveForAccount(accountId: string): Promise<ChatModelBinding>
}
```

For system source, the resolver checks the platform kill switch before returning the environment model. For user source, it resolves the current LLM credential and creates an OpenAI-compatible model using the version's base URL, key and `mainModel`.

Arbitrary OpenAI-compatible endpoints are not assumed to support native structured output. Chains that require it reject a version whose `supportsStructuredOutputs` is false; text-only chains can continue.

### 5.2 Assistant run boundary

`AgentResponder.streamAssistantMessage` resolves once after the run/account context is known:

```ts
const modelBinding = await this.modelBindings.resolveForAccount(input.accountId)
return executor({ ...input, modelBinding }, onDelta)
```

`ChainRuntimeInput` carries the binding. `llm-stream.ts`, protocol completion, messages and semantic recall use input binding rather than a process-global model factory.

`AssistantChatResponder.isEnabled()` is removed. Availability is account-specific and execution already has a classified `AI_NOT_CONFIGURED` path.

### 5.3 Agent trace and billing

Every LLM trace record requires `credentialSource`; user records also persist the internal version ID. The trace row is inserted before pricing/charge logic. For user source, the service returns after trace persistence and writes no platform ledger transaction.

## 6. Screenwriting LLM path

### 6.1 Step runs

The current runtime's unique running `script_step_run` remains the model-execution claim. The creator resolves the LLM binding and persists its source/version before the gateway call. Requests that reuse the running row do not call the model.

The gateway receives an explicit binding:

```ts
generate(input: ScriptModelRequest & { modelBinding: ScriptModelBinding }): Promise<...>
```

`ScriptModelBinding` contains main/fast/judge model IDs from one immutable credential version. Automatic repair reopens the step run's pinned version. No account-scoped process cache is used.

### 6.2 Selection assistant

`ScriptDocumentsService` selection generation is a separate LLM entry point. It resolves once per request, passes the binding to the gateway and records source/version in `script_llm_calls`.

### 6.3 Trace

`ScriptLlmTraceSink.record` requires source and optional internal version. `ScriptLlmTraceService` preserves trace evidence and skips pricing/ledger for user source, mirroring Agent behavior.

## 7. Operation guard

Risk and billing checks are separated conceptually:

```ts
await operationGuard.assertActorAllowed({ actorAccountId, billableAccountId, ... })
await operationGuard.assertBillingAllowed({
  billableAccountId,
  billingModes,
})
```

Risk, storage and account-state checks always run. Positive balance is required once when any requested capability resolves to `platform_credit`. A user-only request does not require a positive platform balance.

Routes that cannot know the exact capability perform risk checks only. The service that owns parsed config or a workflow snapshot performs the authoritative balance check.

## 8. Workflow preflight

The workflow route must not call the old unconditional balance guard before `WorkflowsService` sees the graph.

After snapshot creation, the service collects distinct capabilities from reachable executable nodes:

```ts
const capabilities = collectRequiredAiCapabilities(snapshot, scopeGroupNodeId)
const modes = await Promise.all(
  capabilities.map((capability) => credentials.billingMode(ownerAccountId, capability)),
)
await operationGuard.assertBillingAllowed({ billableAccountId: ownerAccountId, billingModes: modes })
```

Uploads and non-AI nodes do not add capabilities. `WorkflowNodeExecutor` still calls `TasksService.createTask`, which resolves the final binding when each task is materialized.

## 9. Platform settings runtime

Public authenticated reads return only effective flags and revision. Admin reads additionally calculate readiness. Admin writes are compare-and-set operations:

```text
expectedRevision mismatch -> 409 PLATFORM_SETTINGS_CONFLICT
disable with readiness gaps and force=false -> 409 PLATFORM_AI_NOT_READY
otherwise update revision and audit actor
```

The setting is not held in a stale process-local cache. Each system-key outbound call reaches `PlatformSettingsService.assertOutboundAllowed()` through `AiCredentialResolver.resolveSystem()`. If later profiling proves this material, use database notifications or a shared revision cache without weakening the close-to-immediate kill guarantee.

## 10. Dependency creation and feature flag

`createAppDependencies()` remains synchronous. It constructs `SecretBox` whenever a complete keyring is present. `MINA_BYOK_ENABLED=true` requires that keyring, while a disabled feature may retain it so compatibility readers can drain already pinned user operations. A partial keyring is always rejected. There is no database-conditional startup query.

Routes, frontend capability advertisement and new user-key resolution remain disabled while the feature flag is false. Existing system-only provider construction continues to work in that state, while a retained complete keyring lets `resolvePinned` reopen already durable user versions during rollback or drain.

The BYOK exposure flag never bypasses platform policy: once the global system-credential switch has a persisted value, that value remains authoritative even while BYOK management is disabled.

## 11. Failure matrix

| Failure | Behavior |
|---|---|
| system switch off | explicit disabled error before outbound system request |
| user selection has no credential | missing error; no fallback |
| logical credential retired | no new operation; pinned versions remain usable |
| pinned version revoked | operation fails immediately |
| provider mismatch/model disallowed | configuration error before outbound request |
| user provider 401/403 | existing provider auth error; version marked invalid; no generic retry |
| timeout/429/5xx | existing provider-specific retry classification |
| verification rate limit | 429 without contacting provider |
| observer/audit write failure after provider result | log safe metadata; preserve real provider result |
