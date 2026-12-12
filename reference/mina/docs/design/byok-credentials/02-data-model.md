# 02 — Data Model and Contracts

The schema change is additive for existing installations, but the BYOK model itself is intentionally different from the earlier mutable-row draft. This repository currently manages development databases with `schema.ts` plus `db:push` and has no committed migration baseline, so this feature must not introduce a generated full-schema “first migration.” Existing task and LLM rows are interpreted as `credential_source = system` with no pinned version.

## 1. Shared domain values

```ts
export const AiCapabilitySchema = z.enum(['image', 'video', 'llm'])
export const CredentialSourceSchema = z.enum(['system', 'user'])
export const BillingModeSchema = z.enum(['platform_credit', 'byok'])
export const AiCredentialProviderSchema = z.enum([
  'google',
  'volcengine',
  'openai_compatible',
])
export const AiCredentialStateSchema = z.enum(['active', 'retired'])
export const AiCredentialVerificationStatusSchema = z.enum([
  'unverified',
  'verified',
  'invalid',
])
```

Application validation and database checks both reject unsupported capability/provider combinations:

```text
image -> google | volcengine
video -> google | volcengine
llm   -> openai_compatible
```

## 2. Logical credentials

`ai_provider_credentials` is the account-visible identity. It does not store a secret.

```ts
export const aiProviderCredentials = pgTable(
  'ai_provider_credentials',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    capability: text('capability').$type<AiCapability>().notNull(),
    provider: text('provider').$type<AiCredentialProvider>().notNull(),
    label: text('label').notNull(),
    currentVersionId: text('current_version_id').notNull(),
    state: text('state').$type<AiCredentialState>().notNull().default('active'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('ai_provider_credentials_owner_identity_uidx')
      .on(table.id, table.accountId, table.capability),
    index('ai_provider_credentials_account_capability_idx')
      .on(table.accountId, table.capability, table.state, table.createdAt),
    check('ai_provider_credentials_pair_check', sql`...supported pairs...`),
  ],
)
```

An account may own multiple credentials for the same provider and capability. The previous one-row-per-provider unique index is removed because users may need production/test keys or regional Volcengine deployments.

`currentVersionId` is changed only in the same transaction that inserts a new version. The version table owns the physical FK back to the logical credential; repository tests enforce that the selected version belongs to the row. Avoiding a cyclic database FK keeps inserts straightforward while preserving the invariant at the transaction boundary.

## 3. Immutable versions

`ai_provider_credential_versions` contains the encrypted secret and the exact provider configuration used by an operation.

```ts
export const aiProviderCredentialVersions = pgTable(
  'ai_provider_credential_versions',
  {
    id: text('id').primaryKey(),
    credentialId: text('credential_id').notNull()
      .references(() => aiProviderCredentials.id),
    baseUrl: text('base_url'),
    secretCiphertext: text('secret_ciphertext').notNull(),
    secretIv: text('secret_iv').notNull(),
    secretAuthTag: text('secret_auth_tag').notNull(),
    encryptionKeyVersion: integer('encryption_key_version').notNull(),
    keyPreview: text('key_preview').notNull(),
    providerConfig: jsonb('provider_config')
      .$type<AiCredentialProviderConfig>().notNull(),
    verificationStatus: text('verification_status')
      .$type<AiCredentialVerificationStatus>().notNull().default('unverified'),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    lastErrorCode: text('last_error_code'),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('ai_provider_credential_versions_credential_created_idx')
      .on(table.credentialId, table.createdAt),
  ],
)
```

Immutable fields are never updated: `credentialId`, base URL, encrypted envelope, key preview and provider config. Only verification/usage metadata and `revokedAt` may change.

The provider-config union is:

```ts
type AiCredentialProviderConfig =
  | {
      capability: 'image' | 'video'
      provider: 'google'
      allowedModels: string[]
    }
  | {
      capability: 'image' | 'video'
      provider: 'volcengine'
      allowedModels: string[]
      modelAliases: Record<string, string>
    }
  | {
      capability: 'llm'
      provider: 'openai_compatible'
      mainModel: string
      fastModel?: string
      judgeModel?: string
      supportsStructuredOutputs: boolean
    }
```

Capability/provider are duplicated inside JSON only to make parsing discriminated and auditable; the service verifies they equal the logical credential before insertion.

## 4. Capability settings

```ts
export const accountAiCapabilitySettings = pgTable(
  'account_ai_capability_settings',
  {
    accountId: text('account_id').notNull().references(() => accounts.id),
    capability: text('capability').$type<AiCapability>().notNull(),
    source: text('source').$type<CredentialSource>().notNull(),
    credentialId: text('credential_id'),
    revision: integer('revision').notNull().default(1),
    ...timestamps(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.capability] }),
    foreignKey({
      columns: [table.credentialId, table.accountId, table.capability],
      foreignColumns: [
        aiProviderCredentials.id,
        aiProviderCredentials.accountId,
        aiProviderCredentials.capability,
      ],
    }),
    check('account_ai_capability_settings_source_check', sql`
      (source = 'system' and credential_id is null)
      or (source = 'user' and credential_id is not null)
    `),
  ],
)
```

An absent row behaves as `{ source: 'system', revision: 0 }`. Writes use optimistic concurrency. Retiring a selected credential must update this table to a replacement or explicit system selection in the same transaction.

## 5. Platform settings

```ts
export const platformSettings = pgTable('platform_settings', {
  id: text('id').primaryKey(), // always 'global'
  systemCredentialsEnabled: boolean('system_credentials_enabled')
    .notNull().default(true),
  revision: integer('revision').notNull().default(1),
  updatedByUserId: text('updated_by_user_id').references(() => users.id),
  ...timestamps(),
})
```

The row does not need to be pre-seeded. An absent row resolves from `MINA_SYSTEM_CREDENTIALS_ENABLED`; the public response identifies `source: env` and omits `updatedAt`. The first compare-and-set write creates revision 1.

Readiness is derived, not stored:

- active accounts whose selected binding would be missing/invalid after disable, grouped by capability;
- nonterminal system-bound tasks;
- current platform-settings revision.

The repository calculates capability counts with aggregate SQL rather than loading every active account and credential into application memory.

## 6. Audit events and verification attempts

Credential changes do not fit the closed authentication-event vocabulary, so they use a dedicated table.

```ts
export const aiCredentialAuditEvents = pgTable('ai_credential_audit_events', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  actorUserId: text('actor_user_id').references(() => users.id),
  action: text('action').$type<AiCredentialAuditAction>().notNull(),
  credentialId: text('credential_id'),
  credentialVersionId: text('credential_version_id'),
  outcome: text('outcome').$type<'succeeded' | 'failed'>().notNull(),
  requestIp: text('request_ip'),
  userAgent: text('user_agent'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
})
```

Allowed actions include create, update-label, rotate-version, verify, activate, retire, revoke and platform-switch. Metadata is built from an allowlist and cannot accept request bodies.

Verification rate limiting uses recent `verify` audit events per account and credential. An advisory-locked transaction reserves the audit row before outbound work, so concurrent API instances cannot overrun the window without adding Redis. Platform-switch CAS and its successful audit event commit in one database transaction.

## 7. Existing runtime columns

| Table | Columns | Reference behavior |
|---|---|---|
| `tasks` | `credential_source not null default 'system'`, `credential_version_id text null` | version FK/restrict while task can execute |
| `agent_llm_calls` | same | soft reference for retained trace |
| `script_llm_calls` | same | soft reference for retained trace |
| `script_step_runs` | `credential_source`, `credential_version_id` | pinned LLM step binding |

The domain `Task` keeps these fields in a server-internal execution-binding object. `TaskResponseSchema` does not expose the version ID.

## 8. Secret envelope

```ts
export interface SealedSecret {
  ciphertext: string
  iv: string
  authTag: string
  keyVersion: number
}

export interface SecretBox {
  seal(plaintext: string, aad: string): SealedSecret
  open(sealed: SealedSecret, aad: string): string
}
```

AAD is:

```text
accountId:credentialId:credentialVersionId
```

Environment configuration is an explicit keyring rather than current/previous guesses:

```text
MINA_BYOK_ENABLED=false
MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION=2
MINA_SECRET_ENCRYPTION_KEYS=1:<base64-32-byte-key>,2:<base64-32-byte-key>
```

The current version must exist in the keyring. Old keys remain until every row using them has been re-encrypted or cryptographically shredded. When BYOK is enabled, startup always requires a valid keyring; startup does not perform a conditional database query.

## 9. Public credential contracts

Read models never contain the secret or version ID:

```ts
export const AiCredentialSchema = z.object({
  id: z.string().min(1),
  capability: AiCapabilitySchema,
  provider: AiCredentialProviderSchema,
  label: z.string().min(1).max(80),
  state: AiCredentialStateSchema,
  keyPreview: z.string().min(1),
  verificationStatus: AiCredentialVerificationStatusSchema,
  lastVerifiedAt: IsoDateTimeSchema.optional(),
  lastErrorCode: z.string().optional(),
  lastUsedAt: IsoDateTimeSchema.optional(),
  providerConfig: AiCredentialPublicProviderConfigSchema,
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
})
```

Create and rotate inputs use a discriminated union:

```ts
export const CreateAiCredentialSchema = z.discriminatedUnion('provider', [
  GoogleCredentialInputSchema,
  VolcengineCredentialInputSchema,
  OpenAiCompatibleCredentialInputSchema,
]).and(z.object({
  label: z.string().min(1).max(80),
  apiKey: z.string().min(8).max(512),
  activate: z.boolean().default(false),
}))
```

The concrete schemas constrain capability/provider pairs and bound both model allowlists and alias maps. `UpdateAiCredentialSchema` distinguishes a label-only update from an optional `newVersion` payload; the server never requires users to re-enter the key for a label change. A `newVersion` may also omit `apiKey` (`AiCredentialVersionUpdateSchema`, 2026-10-12): the server then seals the saved key into the new version, but only when every address (base URL, site URLs, custom paths) is unchanged; otherwise it answers `AI_CREDENTIAL_KEY_REQUIRED`. Models, aliases and helper models change freely; a saved key is never sent somewhere new without being typed again.

Selection, retire, rotate and revoke perform their final validity checks while holding database locks. Capability-selection changes are serialized per account/capability. Revoke carries the version observed by the service into the repository and fails on a concurrent rotation instead of revoking a different current version; revoked versions reject later success/failure status rewrites.

Settings responses contain one item per capability and an optimistic revision. Credential overview also carries the public platform capability flags needed by the source selector.

## 10. Platform contracts

```ts
export const PublicAiPlatformSettingsSchema = z.object({
  byokEnabled: z.boolean(),
  systemCredentialsEnabled: z.boolean(),
  creditBillingEnabled: z.boolean(),
  revision: z.number().int().nonnegative(),
  source: z.enum(['env', 'database']),
  updatedAt: IsoDateTimeSchema.optional(),
})

export const PlatformAiReadinessSchema = z.object({
  settings: PublicAiPlatformSettingsSchema,
  missingByCapability: CapabilityCountSchema,
  invalidByCapability: CapabilityCountSchema,
  activeSystemTaskCount: z.number().int().nonnegative(),
})

export const UpdatePlatformAiSettingsSchema = z.object({
  systemCredentialsEnabled: z.boolean(),
  expectedRevision: z.number().int().nonnegative(),
  force: z.boolean().default(false),
})
```

`byokEnabled` controls route/navigation exposure. `creditBillingEnabled` is explicit even though it initially equals `systemCredentialsEnabled`; keeping both in the public platform contract avoids frontend modules deriving platform policy independently.

## 11. Task catalog contracts

`TaskCostEstimateSchema` and `TaskModelDescriptorSchema` gain `billingMode`. A BYOK estimate returns zero platform cost without requiring a platform pricing rule for a user-only model. Credential identifiers remain server-internal.
