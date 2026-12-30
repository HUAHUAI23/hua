import type { StudioOperationRecord } from '../modules/series/studio-operation-record'
import { knowledgeContextSnapshots } from './knowledge-schema'
import type { AccountGenerationDefaultsConfig, BrowserAccessConfig, RuntimeTuningConfig, SystemProviderConfig, SystemProvider, SystemModelOption } from '@mina/contracts/modules/admin'
import type { SealedSecret } from '../lib/crypto/secret-box'
import type { ModelEndpointLimits } from '@mina/contracts/schemas/model-call'
import type { ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import type { MoguReferralConfig } from '@mina/contracts/schemas/mogu-referral'
import type { MediaReviewBindingStatus, MediaReviewConnectionType, MediaReviewErrorCode, MediaReviewFailureDetail } from '@mina/contracts/modules/media-review'
import type { LanguageModelPick, LanguageModelPrice, LanguageModelRelayNames } from '@mina/contracts/modules/language-models'
/** Declares the relational schema shared by Mina API repositories and db:push. */
import type { AuthPolicy, PlatformPackKind } from '@mina/contracts/modules/admin'
import type { User } from '@mina/contracts/modules/accounts'
import type { InvitePolicyConfig, MembershipAccessConfig, MembershipOrderStatus, MembershipSource, MembershipImportIssue, VoucherRewardType, VoucherCodeStatus } from '@mina/contracts/modules/growth'
import type { PaymentCheckout, PaymentCloseReason, PaymentCurrency, PaymentEnvironment, PaymentEventKind, PaymentEventSource, PaymentMethodStatus, PaymentProvider, PaymentStatus } from '@mina/contracts/modules/payments'
import type { ScriptAutoWrite,ScriptCheckpointRecord,ScriptCheckpointSummary,ScriptGenerationTargetTask,ScriptRollbackPreview } from '@mina/contracts/modules/screenwriting'
import type {
AiCapability,
AiCredentialProvider,
AiCredentialPublicProviderConfig,
AiCredentialState,
AiCredentialVerificationStatus,
CredentialSource,
} from '@mina/contracts/modules/ai-credentials'
import type {
BillingHoldStatus,
BillingPaymentProvider,
BillingSourceType,
BillingTopUpStatus,
BillingTransactionMetadata,
BillingTransactionStatus,
BillingTransactionType,
} from '@mina/contracts/modules/billing'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { ActiveRunRecord, PendingUserTurnRecord } from '../modules/agent-kernel/public/runtime-state'
import type { CompositionTimeline, MediaCompositionStatus } from '@mina/contracts/modules/media/composition'
import type {
  AgentArtifactRef, AgentAutonomy, AgentBrief, AgentFocus, AgentGateKind, AgentGatePayload, AgentGateResolution, AgentGateStatus, AgentJobStatus,
  AgentPlanItem, AgentSessionStatus, AgentWorkMode, AgentWorkStatus,
} from '@mina/contracts/modules/agent-kernel'
import type { AutoCompaction, CarryCompression, CompactionTrigger, LaneCarry, LaneStatus, ReferenceContent, SeedRange } from '@mina/contracts/modules/free-chat'
import type { LlmCallPurpose,LlmTraceMessage } from '@mina/contracts/modules/agent/llm-trace'
import type {
AgentChainContextOverride,
AgentDefaultContextSettings,
} from '@mina/contracts/modules/agent/context-settings'
import type {
ImageGenerationDefaults,
VideoGenerationDefaults,
} from '@mina/contracts/modules/agent/generation-profile'
import type {
AgentPlanStatus,
CompileReport,
PlanGraph,
PlanItemStatus,
} from '@mina/contracts/modules/agent/plan-graph'
import type {
NodeMediaViewState,
WorkflowEdgeData,
WorkflowNodeData,
WorkflowNodeType,
} from '@mina/contracts/modules/canvas'
import type { NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'
import type { WorkflowMediaLinkConnection } from '@mina/contracts/modules/media'
import type { MediaObjectDeleteOrigin, MediaObjectKind } from '@mina/contracts/modules/media/media-object'
import type {
StorageCleanupRunStatus,
StorageCleanupScope,
StorageCleanupTrigger,
StorageRetentionPolicy,
RuntimeRetentionPolicy,
} from '@mina/contracts/modules/storage'
import type { PricingRule } from '@mina/contracts/modules/pricing'
import type {
NodeExecutionOutput,
ResourceKind,
ResourceRole,
TaskConfig,
TaskCost,
TaskKind,
TaskMode,
TaskStatus,
} from '@mina/contracts/modules/tasks'
import type {
WorkflowRunMode,
WorkflowRunNodeState,
WorkflowRunStatus,
} from '@mina/contracts/modules/workflows'
import type {
RunIntent,
ChatMessagePart,
ChatThreadPurpose,
ChatMessageRole,
ChatRunStepData,
ChatRunStepKind,
ChatMessageStatus,
ChatThreadStatus,
} from '@mina/contracts/modules/chat'
import type {
AssetScopeType,
StoryAssetImageProfile,
StoryAssetProductionRecipe,
StoryAssetProductionContext,
StoryAssetType,
} from '@mina/contracts/modules/story-assets'
import type { EpisodeAssetSource, EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import type {
ScriptBatchOutlineEntry,
ScriptBatchStatus,
ScriptBatchSummary,
} from '@mina/contracts/modules/series/script-batch'
import type {
DocumentTarget,
StoryDocumentActorType,
StoryDocumentChangeKind,
StoryDocumentFormat,
StoryDocumentProposalDecision,
StoryDocumentProposalStatus,
StoryDocumentType,
} from '@mina/contracts/modules/series/story-document'
import type {
PlaybookEpisodic,
PlaybookSection,
PlaybookStep,ScriptStagePreset,ScriptValidationConfigRecord,
ScriptValidationRunRecord,
ScriptGenerationRoundRecord,ScriptStageRun,ScriptDocumentActorType,
ScriptDocumentChangeKind,
ScriptDocumentProposalDecision,
ScriptDocumentProposalStatus,
ScriptDocumentType,
ScriptEpisodeSize,
ScriptModelTier,
ScriptStepRouting,
ScriptPlaybookSnapshot,
ScriptRunEventType,
ScriptSessionMessageBody,
ScriptSessionMessageKind,
ScriptSessionMessageRole,
ScriptStageRunStatus,
ScriptStatus,
ScriptStepRunOutputStatus,
ScriptStepRunStatus,
ScriptViolation
} from '@mina/contracts/modules/screenwriting'
import type { StylePromptProfile } from '@mina/contracts/modules/agent/style-profile'
import type { StyleLibraryStatus, StyleLibraryMediaRole } from '@mina/contracts/modules/style-library'
import type {
MarketContent,
MarketCoverage,
MarketCoverTemplate,
MarketDraft,
MarketExample,
MarketKind,
MarketListingStatus,
MarketLocale,
MarketReportAction,
MarketReportReason,
MarketReportStatus,
MarketReportTarget,
MarketRiskFlag,
MarketSettlementStatus,
MarketPurchaseStatus,
MarketTagScope,
MarketTrialScope,
MarketVersionStatus,
MarketVisibility,
PromptSource,
} from '@mina/contracts/modules/market'
import type { MinaLocale } from '@mina/i18n'
import { sql } from 'drizzle-orm'
import type { ModelCallDiagnostics } from '@mina/contracts/schemas/model-call'
import type { ChainCallerContext, ChatGeneratedResponse } from '@mina/contracts/modules/chat'
import {
bigint,
boolean,
smallint,
bytea,
check,
date,
foreignKey,
index,
integer,
jsonb,
numeric,
pgTable,
primaryKey,
text,
timestamp,
unique,
uniqueIndex,
type AnyPgColumn,
type PgTableExtraConfigValue,
} from 'drizzle-orm/pg-core'

export type MediaObjectStatus = 'uploading' | 'ready' | 'failed' | 'deleted'
export type MediaObjectOrigin = 'user_upload' | 'task_output' | 'external_import' | 'system_generated'
export type MediaObjectPurpose =
  | 'task_input'
  | 'task_output'
  | 'workflow_slot'
  | 'temporary'
  | 'preview'
  | 'chat_attachment'
  | 'public_library'
  | 'asset_library'
  | 'story_asset'
  | 'market_cover'
export type MediaObjectRetention = 'temporary' | 'task_scoped' | 'project_scoped' | 'library'
export type ChatAssistantRunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export type ChatRunStepState = 'running' | 'complete' | 'failed'
export type AssetLibraryItemStatus = 'active' | 'archived' | 'deleted' | 'unavailable'
export type AssetLibrarySourceType = 'local_upload' | 'workflow_output' | 'external_import' | 'system'
export type AssetTagSource = 'system' | 'custom'
export type AssetSystemTagKey = 'other' | 'person' | 'scene' | 'object' | 'style' | 'sound_effect' | 'image_style' | 'video_style'
export type OAuthClientType = 'public' | 'confidential'
export type OAuthConsentStatus = 'granted' | 'revoked'
export type OAuthGrantType = 'authorization_code' | 'refresh_token' | 'client_credentials'
export type OAuthProvider = 'google' | 'github'
export type OAuthResponseType = 'code'
export type SessionRevocationReason = 'logout' | 'rotation' | 'security' | 'expired'
export type CollaborationGrantRole = 'viewer' | 'editor'
export type CollaborationResourceType = 'project' | 'workflow'
export type AccountStatus = 'active' | 'restricted' | 'blocked'
export type AuthEventKind =
  | 'register_attempt'
  | 'register_success'
  | 'register_blocked'
  | 'login_success'
  | 'login_failure'
  | 'login_locked'
  | 'ip_blocked'
  | 'admin_moderation'
export type RiskStatus = 'normal' | 'suspicious' | 'blocked'
export type AiCredentialAuditAction =
  | 'credential.create'
  | 'credential.label_update'
  | 'credential.rotate'
  | 'credential.verify'
  | 'credential.activate'
  | 'credential.split_update'
  | 'credential.limits_update'
  | 'credential.retire'
  | 'credential.restore'
  | 'credential.delete'
  | 'credential.revoke'
  | 'platform.preview'
  | 'platform.update'

const timestamps = () => ({
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    username: text('username'),
    email: text('email'),
    phone: text('phone'),
    displayName: text('display_name'),
    avatarStorageKey: text('avatar_storage_key'),
    avatarMimeType: text('avatar_mime_type'),
    avatarUpdatedAt: timestamp('avatar_updated_at', { withTimezone: true }),
    preferredLocale: text('preferred_locale'),
    preferredTheme: text('preferred_theme').$type<NonNullable<User['preferredTheme']>>(),
    role: text('role').$type<User['role']>().notNull().default('user'),
    /** Granted by an administrator: this user sees AI work details the way admins do. */
    aiProcessVisible: boolean('ai_process_visible').notNull().default(false),
    /** Assigned only by admins; used for this user's direct invitees visiting Mogu. */
    moguInviteCode: text('mogu_invite_code'),
    status: text('status').$type<AccountStatus>().notNull().default('active'),
    riskStatus: text('risk_status').$type<RiskStatus>().notNull().default('normal'),
    /**
     * The blacklist entry, kept on the user row rather than in a side table so
     * the login gate answers "is this account banned" from the row it already
     * has to read. A null `blockedUntil` while `status = 'blocked'` is a
     * permanent ban; a timestamp is a ban that lifts by itself.
     */
    blockedAt: timestamp('blocked_at', { withTimezone: true }),
    blockedUntil: timestamp('blocked_until', { withTimezone: true }),
    blockedReason: text('blocked_reason'),
    /** Deliberately not a foreign key: the record outlives the administrator. */
    blockedByUserId: text('blocked_by_user_id'),
    registeredIpAddress: text('registered_ip_address'),
    registeredCountry: text('registered_country'),
    registeredRegion: text('registered_region'),
    registeredCity: text('registered_city'),
    registeredUserAgent: text('registered_user_agent'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('users_email_uidx').on(table.email),
    uniqueIndex('users_username_uidx').on(table.username),
    uniqueIndex('users_phone_uidx').on(table.phone),
    // Every administration list is platform-wide, so none of the account-scoped
    // indexes elsewhere in this schema can serve it. These three cover the
    // console's default page (newest first), its status tab and its role tab.
    index('users_active_created_idx').on(table.deletedAt, table.createdAt, table.id),
    index('users_status_created_idx').on(table.deletedAt, table.status, table.createdAt, table.id),
    index('users_role_created_idx').on(table.deletedAt, table.role, table.createdAt, table.id),
    // The blacklist reads only blocked rows, and the release sweep reads only
    // the ones whose deadline has passed; both stay off the full user table.
    index('users_blocked_idx').on(table.blockedUntil, table.blockedAt).where(sql`${table.status} = 'blocked'`),
    check('users_phone_format_check', sql`${table.phone} is null or ${table.phone} ~ '^\\+861[3-9][0-9]{9}$'`),
  ],
)

export const authSettings = pgTable('auth_settings', {
  id: text('id').primaryKey(),
  policy: jsonb('policy').$type<AuthPolicy>().notNull(),
  revision: integer('revision').notNull(),
  updatedByUserId: text('updated_by_user_id').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/** Shared across API replicas. Keys contain HMACs, never raw phone numbers or OTPs. */
export const authRateLimits = pgTable('auth_rate_limits', {
  key: text('key').primaryKey(),
  count: integer('count').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (table) => [index('auth_rate_limits_expiry_idx').on(table.expiresAt)])

export const smsChallenges = pgTable('sms_challenges', {
  key: text('key').primaryKey(),
  id: text('id').notNull(),
  codeHash: text('code_hash').notNull(),
  attemptsRemaining: integer('attempts_remaining').notNull(),
  active: boolean('active').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (table) => [index('sms_challenges_expiry_idx').on(table.expiresAt)])

export const userPasswordCredentials = pgTable(
  'user_password_credentials',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id),
    passwordHash: text('password_hash').notNull(),
    passwordVersion: integer('password_version').notNull().default(1),
    mustResetPassword: boolean('must_reset_password').notNull().default(false),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    failedLoginWindowStartedAt: timestamp('failed_login_window_started_at', { withTimezone: true }),
    lastFailedAt: timestamp('last_failed_at', { withTimezone: true }),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    ...timestamps(),
  },
)

export const oauthAccounts = pgTable(
  'oauth_accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    provider: text('provider').$type<OAuthProvider>().notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    email: text('email'),
    profile: jsonb('profile').$type<Record<string, unknown>>(),
    accessTokenHash: text('access_token_hash'),
    refreshTokenHash: text('refresh_token_hash'),
    tokenType: text('token_type'),
    scope: text('scope'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('oauth_accounts_user_idx').on(table.userId),
    uniqueIndex('oauth_accounts_provider_account_uidx').on(table.provider, table.providerAccountId),
  ],
)

export const oauthClients = pgTable(
  'oauth_clients',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').references(() => accounts.id),
    clientId: text('client_id').notNull(),
    clientSecretHash: text('client_secret_hash'),
    clientType: text('client_type').$type<OAuthClientType>().notNull(),
    name: text('name').notNull(),
    redirectUris: jsonb('redirect_uris').$type<string[]>().notNull(),
    allowedGrantTypes: jsonb('allowed_grant_types').$type<OAuthGrantType[]>().notNull(),
    allowedResponseTypes: jsonb('allowed_response_types').$type<OAuthResponseType[]>().notNull(),
    allowedScopes: jsonb('allowed_scopes').$type<string[]>().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('oauth_clients_account_idx').on(table.accountId),
    uniqueIndex('oauth_clients_client_id_uidx').on(table.clientId),
  ],
)

export const oauthAuthorizationCodes = pgTable(
  'oauth_authorization_codes',
  {
    id: text('id').primaryKey(),
    codeHash: text('code_hash').notNull(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    redirectUri: text('redirect_uri').notNull(),
    scope: text('scope').notNull(),
    codeChallenge: text('code_challenge'),
    codeChallengeMethod: text('code_challenge_method'),
    nonce: text('nonce'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('oauth_authorization_codes_hash_uidx').on(table.codeHash),
    index('oauth_authorization_codes_client_user_idx').on(table.clientId, table.userId),
    index('oauth_authorization_codes_expires_idx').on(table.expiresAt),
  ],
)

export const oauthRefreshTokens = pgTable(
  'oauth_refresh_tokens',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    scope: text('scope').notNull(),
    parentTokenId: text('parent_token_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revocationReason: text('revocation_reason').$type<SessionRevocationReason>(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('oauth_refresh_tokens_hash_uidx').on(table.tokenHash),
    index('oauth_refresh_tokens_client_user_idx').on(table.clientId, table.userId),
    index('oauth_refresh_tokens_expires_idx').on(table.expiresAt),
  ],
)

export const oauthConsents = pgTable(
  'oauth_consents',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    scope: text('scope').notNull(),
    status: text('status').$type<OAuthConsentStatus>().notNull(),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('oauth_consents_client_user_scope_uidx').on(table.clientId, table.userId, table.scope),
    index('oauth_consents_user_idx').on(table.userId),
  ],
)

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revocationReason: text('revocation_reason').$type<SessionRevocationReason>(),
    /**
     * The administrator who opened this session through a support sign-in link.
     * Null for every ordinary sign-in, so anything done under a support session
     * is attributable to a person rather than only to the account.
     */
    impersonatedByUserId: text('impersonated_by_user_id').references(() => users.id),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    country: text('country'),
    region: text('region'),
    city: text('city'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('sessions_token_hash_uidx').on(table.tokenHash),
    index('sessions_user_idx').on(table.userId),
    index('sessions_expiry_idx').on(table.expiresAt),
    // The admin user row carries last-login time, address and country, each a
    // correlated `order by created_at desc limit 1`; without the timestamp in
    // the index every one of them sorts that user's whole session history.
    index('sessions_user_created_idx').on(table.userId, table.createdAt),
    // ... and the live-session count, which only ever reads unrevoked rows.
    index('sessions_user_live_idx').on(table.userId, table.expiresAt).where(sql`${table.revokedAt} is null`),
  ],
)

/**
 * One-time sign-in links an administrator issues for someone else's account.
 * Only the token hash is stored, the row is consumed on first use, and the
 * reason is kept so the audit trail says why the account was entered.
 */
export const adminImpersonationGrants = pgTable(
  'admin_impersonation_grants',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    targetUserId: text('target_user_id').notNull().references(() => users.id),
    createdByUserId: text('created_by_user_id').notNull().references(() => users.id),
    reason: text('reason').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** The session the link opened, so a revoked link can be traced to it. */
    sessionId: text('session_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('admin_impersonation_grants_token_hash_uidx').on(table.tokenHash),
    index('admin_impersonation_grants_target_idx').on(table.targetUserId, table.createdAt),
    index('admin_impersonation_grants_expiry_idx').on(table.expiresAt),
  ],
)

export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull(),
    storageRootPrefix: text('storage_root_prefix').notNull(),
    creditBalance: numeric('credit_balance', { precision: 16, scale: 6 }).notNull().default('0'),
    /**
     * Per-account storage ceiling. Null means the account is on the platform
     * default, so raising that default lifts every account that was never
     * given an explicit quota rather than only the ones created afterwards.
     */
    storageQuotaBytes: bigint('storage_quota_bytes', { mode: 'number' }),
    /**
     * Membership tier. Null follows the default tier, so moving the default moves every
     * account that was never given one. A removed tier also falls back to the default.
     */
    membershipTierId: text('membership_tier_id').references((): AnyPgColumn => membershipTiers.id, { onDelete: 'set null' }),
    /** Null keeps the assignment; a past instant means the account is back on the default. */
    membershipExpiresAt: timestamp('membership_expires_at', { withTimezone: true }),
    /** How the current membership was obtained; null while the account follows the default tier. */
    membershipSource: text('membership_source').$type<MembershipSource>(),
    /**
     * When the account's live files first went over its storage quota (a lapsed membership, a
     * lowered quota). Null while within it. The overage sweep moves the newest files into the
     * recycle bin once the administrators' grace period has run from here.
     */
    storageOverQuotaSince: timestamp('storage_over_quota_since', { withTimezone: true }),
    status: text('status').$type<AccountStatus>().notNull().default('active'),
    riskStatus: text('risk_status').$type<RiskStatus>().notNull().default('normal'),
    riskReason: text('risk_reason'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('accounts_owner_user_idx').on(table.ownerUserId),
    index('accounts_membership_tier_idx').on(table.membershipTierId).where(sql`${table.membershipTierId} is not null`),
    index('accounts_membership_expiry_idx').on(table.membershipExpiresAt, table.id).where(sql`${table.membershipTierId} is not null and ${table.deletedAt} is null`),
    uniqueIndex('accounts_storage_root_uidx').on(table.storageRootPrefix),
  ],
)

export const aiProviderCredentials = pgTable(
  'ai_provider_credentials',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    capability: text('capability').$type<AiCapability>().notNull(),
    provider: text('provider').$type<AiCredentialProvider>().notNull(),
    /** The connections one all-in-one relay key opened together (蘑菇云), managed as one. */
    bundleId: text('bundle_id'),
    label: text('label').notNull(),
    currentVersionId: text('current_version_id').notNull(),
    state: text('state').$type<AiCredentialState>().notNull().default('active'),
    /** Share of its capability's traffic among the account's connections; 0 is standby. */
    weight: integer('weight').notNull().default(100),
    /** Language connections: what the author said about the model; not part of the secret version. */
    limits: jsonb('limits').$type<ModelEndpointLimits>().notNull().default({}),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('ai_provider_credentials_owner_identity_uidx')
      .on(table.id, table.accountId, table.capability),
    uniqueIndex('ai_provider_credentials_owner_uidx').on(table.id, table.accountId),
    index('ai_provider_credentials_account_capability_idx')
      .on(table.accountId, table.capability, table.state, table.createdAt),
    check(
      'ai_provider_credentials_pair_check',
      sql`(${table.capability} in ('image', 'video') and ${table.provider} in ('google', 'volcengine')) or (${table.capability} = 'image' and ${table.provider} = 'openai') or (${table.capability} = 'llm' and ${table.provider} = 'openai_compatible')`,
    ),
  ],
)

export const aiProviderCredentialVersions = pgTable(
  'ai_provider_credential_versions',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    credentialId: text('credential_id').notNull(),
    baseUrl: text('base_url'),
    secretCiphertext: text('secret_ciphertext').notNull(),
    secretIv: text('secret_iv').notNull(),
    secretAuthTag: text('secret_auth_tag').notNull(),
    encryptionKeyVersion: integer('encryption_key_version').notNull(),
    keyPreview: text('key_preview').notNull(),
    providerConfig: jsonb('provider_config').$type<AiCredentialPublicProviderConfig>().notNull(),
    verificationStatus: text('verification_status')
      .$type<AiCredentialVerificationStatus>().notNull().default('unverified'),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    lastErrorCode: text('last_error_code'),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('ai_provider_credential_versions_owner_uidx').on(table.id, table.accountId),
    foreignKey({
      columns: [table.credentialId, table.accountId],
      foreignColumns: [aiProviderCredentials.id, aiProviderCredentials.accountId],
      name: 'ai_provider_credential_versions_credential_owner_fk',
    }),
    index('ai_provider_credential_versions_credential_created_idx')
      .on(table.credentialId, table.createdAt),
  ],
)

export const accountAiCapabilitySettings = pgTable(
  'account_ai_capability_settings',
  {
    accountId: text('account_id').notNull().references(() => accounts.id),
    capability: text('capability').$type<AiCapability>().notNull(),
    /** `user`: every active connection of this capability, split by their weights. */
    source: text('source').$type<CredentialSource>().notNull(),
    revision: integer('revision').notNull().default(1),
    ...timestamps(),
  },
  (table) => [
    primaryKey({ columns: [table.accountId, table.capability] }),
    check('account_ai_capability_settings_source_check', sql`${table.source} in ('system', 'user')`),
  ],
)

/**
 * One upstream of a platform provider. Soft-deleted rows stay: a task that already submitted to
 * the channel still has to poll it.
 */
export const platformAiChannels = pgTable(
  'platform_ai_channels',
  {
    id: text('id').primaryKey(),
    provider: text('provider').$type<SystemProvider>().notNull(),
    /** The vendor or relay the key belongs to (渠道); fixed once created. Null for language channels not opened by a bundle. */
    upstream: text('upstream').$type<AiUpstream>(),
    /** The channels one all-in-one relay key opened together (蘑菇云), managed as one. */
    bundleId: text('bundle_id'),
    name: text('name').notNull(),
    baseUrl: text('base_url').notNull().default(''),
    /** A relay with known sites: the addresses this channel changed, by site id. */
    siteUrls: jsonb('site_urls').$type<Record<string, string>>().notNull().default({}),
    secret: jsonb('secret').$type<SealedSecret>().notNull(),
    keyPreview: text('key_preview').notNull(),
    models: jsonb('models').$type<string[]>().notNull().default([]),
    modelAliases: jsonb('model_aliases').$type<Record<string, string>>().notNull().default({}),
    /** Per-operation addresses for a relay whose paths differ from the provider's. */
    endpoints: jsonb('endpoints').$type<ProviderEndpoints>().notNull().default({}),
    weight: integer('weight').notNull().default(100),
    /** Language channels: the model's capacity as the administrator configured it. */
    limits: jsonb('limits').$type<ModelEndpointLimits>().notNull().default({}),
    enabled: boolean('enabled').notNull().default(true),
    position: integer('position').notNull().default(0),
    revision: integer('revision').notNull().default(1),
    lastErrorCode: text('last_error_code'),
    lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
    lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
    updatedByUserId: text('updated_by_user_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('platform_ai_channels_provider_idx').on(table.provider, table.position).where(sql`${table.deletedAt} is null`),
    check('platform_ai_channels_weight_check', sql`${table.weight} between 0 and 1000`),
  ],
)

/** A model's own split; without rows the model follows its channels' default weights. */
export const platformAiModelRoutes = pgTable(
  'platform_ai_model_routes',
  {
    provider: text('provider').$type<SystemProvider>().notNull(),
    model: text('model').notNull(),
    channelId: text('channel_id').notNull(),
    weight: integer('weight').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.model, table.channelId] }),
    foreignKey({ columns: [table.channelId], foreignColumns: [platformAiChannels.id], name: 'platform_ai_model_routes_channel_fk' }).onDelete('cascade'),
    check('platform_ai_model_routes_weight_check', sql`${table.weight} between 0 and 1000`),
  ],
)

/**
 * What an upstream proved about one model by rejecting a request: its real output ceiling, its
 * context window, the token parameter it insists on. Keyed by route (`p:` platform channel, `u:`
 * account connection) and the upstream's model name; written only by the router, never by hand.
 */
export const aiModelCapabilities = pgTable(
  'ai_model_capabilities',
  {
    routeId: text('route_id').notNull(),
    model: text('model').notNull(),
    maxOutputTokens: integer('max_output_tokens'),
    contextWindowTokens: integer('context_window_tokens'),
    tokenParameter: text('token_parameter').$type<'max_tokens' | 'max_completion_tokens'>(),
    /** True only after a bounded native tool-call probe succeeded; null means unknown. */
    toolCalling: boolean('tool_calling'),
    /** True once a probe saw the model read video; false once it refused or dropped it; null means unknown. */
    videoInput: boolean('video_input'),
    /** The same for audio (transcription); null means unknown. */
    audioInput: boolean('audio_input'),
    /** How this route takes audio: `/audio/transcriptions` or an `input_audio` part in chat; null means not learned. */
    audioTransport: text('audio_transport').$type<'transcriptions' | 'chat_audio'>(),
    /** When each answer above was last learned: each expires on its own clock; null falls back to updated_at. */
    toolCallingAt: timestamp('tool_calling_at', { withTimezone: true }),
    videoInputAt: timestamp('video_input_at', { withTimezone: true }),
    audioInputAt: timestamp('audio_input_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.routeId, table.model] })],
)

/**
 * How each route's model kept to the agent tool protocol, one row per day and protocol
 * (docs/design/agent-plaza/20 §7). Counters only; rows older than a month are pruned on write.
 */
export const aiRouteProtocolStats = pgTable(
  'ai_route_protocol_stats',
  {
    routeId: text('route_id').notNull(),
    model: text('model').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    protocol: text('protocol').$type<'native' | 'envelope'>().notNull(),
    steps: integer('steps').notNull().default(0),
    asked: integer('asked').notNull().default(0),
    completed: integer('completed').notNull().default(0),
    declined: integer('declined').notNull().default(0),
    repaired: integer('repaired').notNull().default(0),
    problems: integer('problems').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.routeId, table.model, table.day, table.protocol] })],
)

export const platformSettings = pgTable('platform_settings', {
  id: text('id').primaryKey(),
  systemCredentialsEnabled: boolean('system_credentials_enabled').notNull().default(true),
  revision: integer('revision').notNull().default(1),
  updatedByUserId: text('updated_by_user_id').references(() => users.id),
  ...timestamps(),
})

/**
 * The platform's own default for a prompt pack, layered over the
 * compiled sources rather than replacing them. One row per kind: a
 * promotion carries every locale the source package defines, so a
 * platform cannot end up with one language's default newer than
 * another's. Deleting the row is the reset — the compiled sources stay
 * the immutable floor that reset returns to.
 */
export const platformDefaultPacks = pgTable(
  'platform_default_packs',
  {
    id: text('id').primaryKey(),
    kind: text('kind').$type<PlatformPackKind>().notNull(),
    content: jsonb('content').$type<Record<string, unknown>>().notNull(),
    moduleCount: integer('module_count').notNull().default(0),
    sourcePackageId: text('source_package_id'),
    sourceName: text('source_name'),
    promotedByUserId: text('promoted_by_user_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('platform_default_packs_kind_uidx')
      .on(table.kind)
      .where(sql`${table.deletedAt} is null`),
  ],
)

export const aiCredentialAuditEvents = pgTable(
  'ai_credential_audit_events',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    actorUserId: text('actor_user_id').references(() => users.id),
    action: text('action').$type<AiCredentialAuditAction>().notNull(),
    credentialId: text('credential_id'),
    credentialVersionId: text('credential_version_id'),
    outcome: text('outcome').$type<'succeeded' | 'failed'>().notNull(),
    requestIp: text('request_ip'),
    userAgent: text('user_agent'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('ai_credential_audit_events_account_created_idx')
      .on(table.accountId, table.createdAt),
    index('ai_credential_audit_events_action_created_idx')
      .on(table.action, table.createdAt),
    index('ai_credential_audit_events_credential_created_idx')
      .on(table.credentialId, table.createdAt),
  ],
)

export const authEvents = pgTable(
  'auth_events',
  {
    id: text('id').primaryKey(),
    kind: text('kind').$type<AuthEventKind>().notNull(),
    userId: text('user_id').references(() => users.id),
    accountId: text('account_id').references(() => accounts.id),
    identifier: text('identifier'),
    ipAddress: text('ip_address'),
    country: text('country'),
    region: text('region'),
    city: text('city'),
    userAgent: text('user_agent'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('auth_events_kind_created_idx').on(table.kind, table.createdAt),
    index('auth_events_ip_created_idx').on(table.ipAddress, table.createdAt),
    index('auth_events_user_created_idx').on(table.userId, table.createdAt),
  ],
)

export const userActivityVisits = pgTable(
  'user_activity_visits',
  {
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    visitDate: date('visit_date', { mode: 'string' }).notNull(),
    firstVisitedAt: timestamp('first_visited_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.visitDate], name: 'user_activity_visits_pk' }),
    index('user_activity_visits_date_user_idx').on(table.visitDate, table.userId),
  ],
)

export const registrationIpBlocks = pgTable(
  'registration_ip_blocks',
  {
    ipAddress: text('ip_address').primaryKey(),
    reason: text('reason').notNull(),
    blockedUntil: timestamp('blocked_until', { withTimezone: true }).notNull(),
    resetAt: timestamp('reset_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('registration_ip_blocks_blocked_until_idx').on(table.blockedUntil)],
)

export const billingHolds = pgTable(
  'billing_holds',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    operationKey: text('operation_key').notNull(),
    sourceType: text('source_type').$type<BillingSourceType>().notNull(),
    sourceId: text('source_id').notNull(),
    status: text('status').$type<BillingHoldStatus>().notNull(),
    originalAmount: numeric('original_amount', { precision: 16, scale: 6 }).notNull(),
    capturedAmount: numeric('captured_amount', { precision: 16, scale: 6 }).notNull().default('0'),
    refundedAmount: numeric('refunded_amount', { precision: 16, scale: 6 }).notNull().default('0'),
    currency: text('currency').notNull(),
    reason: text('reason').notNull(),
    description: text('description').notNull(),
    metadata: jsonb('metadata').$type<BillingTransactionMetadata>(),
    capturedAt: timestamp('captured_at', { withTimezone: true }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('billing_holds_account_created_idx').on(table.accountId, table.createdAt),
    index('billing_holds_source_idx').on(table.sourceType, table.sourceId),
    uniqueIndex('billing_holds_account_operation_key_uidx').on(table.accountId, table.operationKey),
  ],
)

export const billingTopUps = pgTable(
  'billing_top_ups',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    provider: text('provider').$type<BillingPaymentProvider>().notNull(),
    status: text('status').$type<BillingTopUpStatus>().notNull(),
    creditAmount: numeric('credit_amount', { precision: 16, scale: 6 }).notNull(),
    paymentAmount: numeric('payment_amount', { precision: 16, scale: 6 }).notNull(),
    paymentCurrency: text('payment_currency').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    externalOrderId: text('external_order_id'),
    externalPaymentId: text('external_payment_id'),
    metadata: jsonb('metadata').$type<BillingTransactionMetadata>(),
    /** The number shown to the buyer and to support; null on rows written before checkout existed. */
    orderNo: text('order_no'),
    userId: text('user_id').references(() => users.id),
    packId: text('pack_id'),
    /** Part of `credit_amount` that was a bonus of the pack. */
    bonusCredits: numeric('bonus_credits', { precision: 16, scale: 6 }).notNull().default('0'),
    /** The payment kernel's payment (subject `credit_top_up`). */
    paymentId: text('payment_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    failedAt: timestamp('failed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('billing_top_ups_account_created_idx').on(table.accountId, table.createdAt),
    uniqueIndex('billing_top_ups_order_no_uidx').on(table.orderNo).where(sql`${table.orderNo} is not null`),
    // One checkout waiting for payment per account; a new one supersedes it.
    uniqueIndex('billing_top_ups_pending_uidx').on(table.accountId).where(sql`${table.status} = 'pending' and ${table.paymentId} is not null`),
    index('billing_top_ups_account_status_created_idx').on(table.accountId, table.status, table.createdAt),
    index('billing_top_ups_completed_account_idx').on(table.completedAt, table.accountId).where(sql`${table.status} = 'succeeded'`),
    uniqueIndex('billing_top_ups_provider_external_order_uidx').on(table.provider, table.externalOrderId),
    uniqueIndex('billing_top_ups_provider_external_payment_uidx').on(table.provider, table.externalPaymentId),
    uniqueIndex('billing_top_ups_account_idempotency_key_uidx').on(table.accountId, table.idempotencyKey),
  ],
)

export const billingTransactions = pgTable(
  'billing_transactions',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    idempotencyKey: text('idempotency_key').notNull(),
    type: text('type').$type<BillingTransactionType>().notNull(),
    status: text('status').$type<BillingTransactionStatus>().notNull(),
    amount: numeric('amount', { precision: 16, scale: 6 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 16, scale: 6 }).notNull(),
    currency: text('currency').notNull(),
    holdId: text('hold_id').references(() => billingHolds.id),
    sourceType: text('source_type').$type<BillingSourceType>().notNull(),
    sourceId: text('source_id'),
    taskKind: text('task_kind'),
    provider: text('provider'),
    model: text('model'),
    billingMetric: text('billing_metric'),
    externalProvider: text('external_provider').$type<BillingPaymentProvider>(),
    externalReference: text('external_reference'),
    description: text('description').notNull(),
    metadata: jsonb('metadata').$type<BillingTransactionMetadata>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('billing_transactions_account_created_idx').on(table.accountId, table.createdAt, table.id),
    index('billing_transactions_account_type_created_idx').on(table.accountId, table.type, table.createdAt, table.id),
    index('billing_transactions_account_source_created_idx').on(table.accountId, table.sourceType, table.createdAt, table.id),
    index('billing_transactions_account_source_type_created_idx').on(table.accountId, table.sourceType, table.type, table.createdAt, table.id),
    index('billing_transactions_account_source_type_metric_model_idx')
      .on(table.accountId, table.sourceType, table.type, table.billingMetric, table.model, table.createdAt, table.id),
    index('billing_transactions_account_source_type_dimensions_created_idx')
      .on(table.accountId, table.sourceType, table.type, table.taskKind, table.provider, table.model, table.billingMetric, table.createdAt, table.id),
    index('billing_transactions_account_task_kind_created_idx').on(table.accountId, table.taskKind, table.createdAt, table.id),
    index('billing_transactions_account_task_kind_provider_created_idx')
      .on(table.accountId, table.taskKind, table.provider, table.createdAt, table.id),
    index('billing_transactions_account_provider_created_idx').on(table.accountId, table.provider, table.createdAt, table.id),
    index('billing_transactions_account_provider_model_created_idx')
      .on(table.accountId, table.provider, table.model, table.createdAt, table.id),
    index('billing_transactions_account_model_only_created_idx').on(table.accountId, table.model, table.createdAt, table.id),
    index('billing_transactions_account_metric_created_idx').on(table.accountId, table.billingMetric, table.createdAt, table.id),
    index('billing_transactions_account_task_kind_model_created_idx').on(table.accountId, table.taskKind, table.model, table.createdAt, table.id),
    index('billing_transactions_account_model_created_idx')
      .on(table.accountId, table.taskKind, table.provider, table.model, table.billingMetric, table.createdAt, table.id),
    index('billing_transactions_hold_idx').on(table.holdId),
    index('billing_transactions_source_idx').on(table.sourceType, table.sourceId),
    uniqueIndex('billing_transactions_account_idempotency_key_uidx').on(table.accountId, table.idempotencyKey),
  ],
)

export const pricingRules = pgTable(
  'pricing_rules',
  {
    id: text('id').primaryKey(),
    taskKind: text('task_kind').$type<PricingRule['taskKind']>().notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    pricingKey: text('pricing_key'),
    billingMetric: text('billing_metric').$type<PricingRule['billingMetric']>().notNull(),
    unitPrice: numeric('unit_price', { precision: 16, scale: 6 }).notNull(),
    currency: text('currency').notNull(),
    activeFrom: timestamp('active_from', { withTimezone: true }).notNull(),
    activeTo: timestamp('active_to', { withTimezone: true }),
    priority: integer('priority').notNull().default(0),
    ...timestamps(),
  },
  (table) => [
    index('pricing_rules_lookup_idx').on(
      table.taskKind,
      table.provider,
      table.model,
      table.pricingKey,
      table.billingMetric,
    ),
    // `listAvailableModelKeys` reads every rule whose window is open right now;
    // the model picker asks for that on every catalog read.
    index('pricing_rules_window_idx').on(table.activeFrom, table.activeTo),
  ],
)

/**
 * Membership tiers: how much BYOK work an account may run per window. Edited live by
 * administrators; the quota statement reads limits from here on every consume, so a saved
 * change applies on every replica at once without a cache to invalidate.
 */
export const membershipTiers = pgTable(
  'membership_tiers',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    description: text('description'),
    /** Benefit lines shown on the membership page: platform capacity and services. */
    highlights: jsonb('highlights').$type<string[]>().notNull().default([]),
    rank: integer('rank').notNull().default(0),
    isDefault: boolean('is_default').notNull().default(false),
    windowHours: integer('window_hours').notNull(),
    /** Null: unlimited. */
    imageLimit: integer('image_limit'),
    videoLimit: integer('video_limit'),
    tokenLimit: bigint('token_limit', { mode: 'number' }),
    /** Storage space for members of this tier. Null: the platform default. */
    storageQuotaBytes: bigint('storage_quota_bytes', { mode: 'number' }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('membership_tiers_default_uidx').on(table.isDefault).where(sql`${table.isDefault}`),
    check('membership_tiers_window_check', sql`${table.windowHours} between 1 and 720`),
  ],
)

/**
 * One row per account: the open window and what it has spent. A window opens on the first
 * counted use after the previous one ended, and is reset inside the consuming statement
 * using the database clock, so no scheduler and no replica clock is involved.
 */
export const accountQuotaUsage = pgTable('account_quota_usage', {
  accountId: text('account_id').primaryKey().references(() => accounts.id, { onDelete: 'cascade' }),
  windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull(),
  windowEndsAt: timestamp('window_ends_at', { withTimezone: true }).notNull(),
  imagesUsed: integer('images_used').notNull().default(0),
  videosUsed: integer('videos_used').notNull().default(0),
  tokensUsed: bigint('tokens_used', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export type InvitationRewardStatus = 'none' | 'pending' | 'rewarded' | 'rejected'
export type InvitationRejectReason = 'same_ip'
export type InviterSkipReason = 'limit_reached' | 'inviter_blocked'
export type InvitationChannel = 'link' | 'code'
export type QuotaGrantSource = 'invite_inviter' | 'invite_invitee'

/** One invitation code per account, shared by its link; rotating it replaces the code. */
export const inviteCodes = pgTable('invite_codes', {
  accountId: text('account_id').primaryKey().references(() => accounts.id, { onDelete: 'cascade' }),
  code: text('code').notNull(),
  ...timestamps(),
}, (table) => [uniqueIndex('invite_codes_code_uidx').on(table.code)])

export const invitations = pgTable(
  'invitations',
  {
    id: text('id').primaryKey(),
    inviterAccountId: text('inviter_account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
    inviteeUserId: text('invitee_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    inviteeAccountId: text('invitee_account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
    // The relationship and its risk facts: written for every valid code, whatever the reward.
    channel: text('channel').$type<InvitationChannel>().notNull(),
    /** The code as it was used. Rotating it later never moves the relationship. */
    inviteCode: text('invite_code').notNull(),
    /** The invitee registered from an address the inviter used: a fact, checked even with rewards off. */
    sameIp: boolean('same_ip').notNull().default(false),
    // The reward outcome, decided from the snapshot and the facts above.
    rewardStatus: text('reward_status').$type<InvitationRewardStatus>().notNull(),
    rejectReason: text('reject_reason').$type<InvitationRejectReason>(),
    inviterSkipReason: text('inviter_skip_reason').$type<InviterSkipReason>(),
    /** The policy in force at registration: a later edit never changes an earned reward. */
    policySnapshot: jsonb('policy_snapshot').$type<InvitePolicyConfig>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
  },
  (table) => [
    // A person is invited at most once, whoever reached them first.
    uniqueIndex('invitations_invitee_user_uidx').on(table.inviteeUserId),
    index('invitations_inviter_created_idx').on(table.inviterAccountId, table.createdAt, table.id),
    // Only the few rows still waiting on a trigger; read when the growth switch comes back on.
    index('invitations_pending_idx').on(table.inviteeUserId).where(sql`${table.rewardStatus} = 'pending'`),
  ],
)

/**
 * Reward balances. Spent only after the window allowance, soonest expiry first, and never
 * reset. Per-grant remaining amounts are what lets the inviter see how much of each
 * invitation's reward has been used.
 */
export const quotaGrants = pgTable(
  'quota_grants',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
    source: text('source').$type<QuotaGrantSource>().notNull(),
    invitationId: text('invitation_id').references(() => invitations.id, { onDelete: 'set null' }),
    imageGranted: integer('image_granted').notNull(),
    imageRemaining: integer('image_remaining').notNull(),
    videoGranted: integer('video_granted').notNull(),
    videoRemaining: integer('video_remaining').notNull(),
    tokenGranted: bigint('token_granted', { mode: 'number' }).notNull(),
    tokenRemaining: bigint('token_remaining', { mode: 'number' }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // The spill path reads only grants with something left, soonest expiry first.
    index('quota_grants_account_open_idx').on(table.accountId, table.expiresAt)
      .where(sql`${table.imageRemaining} > 0 or ${table.videoRemaining} > 0 or ${table.tokenRemaining} > 0`),
    index('quota_grants_invitation_idx').on(table.invitationId),
    check('quota_grants_remaining_check', sql`${table.imageRemaining} between 0 and ${table.imageGranted}
      and ${table.videoRemaining} between 0 and ${table.videoGranted}
      and ${table.tokenRemaining} between 0 and ${table.tokenGranted}`),
  ],
)

/** What a tier sells for. Orders snapshot the plan, so editing or removing one never changes a sale. */
export const membershipPlans = pgTable(
  'membership_plans',
  {
    id: text('id').primaryKey(),
    tierId: text('tier_id').notNull().references(() => membershipTiers.id, { onDelete: 'cascade' }),
    durationDays: integer('duration_days').notNull(),
    priceMinor: bigint('price_minor', { mode: 'number' }).notNull(),
    /** Shown struck through beside the price. */
    listPriceMinor: bigint('list_price_minor', { mode: 'number' }),
    currency: text('currency').$type<PaymentCurrency>().notNull(),
    /** Platform credits that buy the plan; null when it is sold for money only. */
    creditPrice: numeric('credit_price', { precision: 16, scale: 6 }),
    enabled: boolean('enabled').notNull().default(true),
    position: integer('position').notNull().default(0),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('membership_plans_tier_duration_uidx').on(table.tierId, table.durationDays),
    // Durations are bounded by the contract; the tier editor parks them negative while rewriting a tier's plans.
    check('membership_plans_amount_check', sql`${table.priceMinor} > 0 and (${table.listPriceMinor} is null or ${table.listPriceMinor} > ${table.priceMinor})`),
    check('membership_plans_credit_price_check', sql`${table.creditPrice} is null or ${table.creditPrice} > 0`),
  ],
)

/**
 * One configured way to collect money (docs/design/payments). Soft-deleted rows stay: a payment
 * created through the method must still be queried and closed with its keys.
 */
export const paymentMethods = pgTable(
  'payment_methods',
  {
    id: text('id').primaryKey(),
    provider: text('provider').$type<PaymentProvider>().notNull(),
    name: text('name').notNull(),
    enabled: boolean('enabled').notNull().default(false),
    environment: text('environment').$type<PaymentEnvironment>().notNull(),
    /** Public settings, validated by the provider's gateway on save. */
    config: jsonb('config').$type<Record<string, unknown>>().notNull(),
    /** Sealed JSON of the provider's secrets, AAD `payment-method:<id>`. */
    secret: jsonb('secret').$type<SealedSecret>(),
    keyPreview: text('key_preview'),
    status: text('status').$type<PaymentMethodStatus>().notNull().default('untested'),
    lastErrorCode: text('last_error_code'),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    position: integer('position').notNull().default(0),
    revision: integer('revision').notNull().default(1),
    updatedByUserId: text('updated_by_user_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [index('payment_methods_position_idx').on(table.position).where(sql`${table.deletedAt} is null`)],
)

/**
 * One attempt to collect one amount through one method (支付单). It knows what it is for only as an
 * opaque subject, so the payment kernel never reads a buyer's tables. Every status change is a
 * conditional update; the open rows also carry the scheduler's lease.
 */
export const payments = pgTable(
  'payments',
  {
    id: text('id').primaryKey(),
    /** Our merchant trade number, sent to the provider (`out_trade_no`). */
    tradeNo: text('trade_no').notNull(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    subjectType: text('subject_type').notNull(),
    subjectId: text('subject_id').notNull(),
    methodId: text('method_id').notNull().references(() => paymentMethods.id),
    provider: text('provider').$type<PaymentProvider>().notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: text('currency').$type<PaymentCurrency>().notNull(),
    description: text('description').notNull(),
    status: text('status').$type<PaymentStatus>().notNull(),
    checkout: jsonb('checkout').$type<PaymentCheckout>(),
    providerTradeId: text('provider_trade_id'),
    /** The masked payer account the provider reports. */
    payer: text('payer'),
    paidAmountMinor: bigint('paid_amount_minor', { mode: 'number' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    /** A withdrawal the scheduler still has to carry out at the provider. */
    closeRequestedAt: timestamp('close_requested_at', { withTimezone: true }),
    closeReason: text('close_reason').$type<PaymentCloseReason>(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }).notNull(),
    checkCount: integer('check_count').notNull().default(0),
    leaseToken: text('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    /** Last on-demand provider query; throttles a payer's polling across tabs and replicas. */
    syncedAt: timestamp('synced_at', { withTimezone: true }),
    lastErrorCode: text('last_error_code'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('payments_trade_no_uidx').on(table.tradeNo),
    uniqueIndex('payments_provider_trade_uidx').on(table.provider, table.providerTradeId).where(sql`${table.providerTradeId} is not null`),
    // At most one payable attempt per thing being bought.
    uniqueIndex('payments_open_subject_uidx').on(table.subjectType, table.subjectId).where(sql`${table.status} in ('creating', 'pending')`),
    index('payments_subject_idx').on(table.subjectType, table.subjectId),
    // The scheduler scans only live rows.
    index('payments_due_idx').on(table.nextCheckAt).where(sql`${table.status} in ('creating', 'pending')`),
    index('payments_account_created_idx').on(table.accountId, table.createdAt, table.id),
    check('payments_amount_check', sql`${table.amountMinor} > 0`),
  ],
)

/** A payment's append-only journal (交易流水). */
export const paymentEvents = pgTable(
  'payment_events',
  {
    id: text('id').primaryKey(),
    paymentId: text('payment_id').notNull().references(() => payments.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<PaymentProvider>().notNull(),
    kind: text('kind').$type<PaymentEventKind>().notNull(),
    source: text('source').$type<PaymentEventSource>().notNull(),
    /** The provider's notification id: a repeated notification is journalled once. */
    externalEventId: text('external_event_id'),
    providerState: text('provider_state'),
    errorCode: text('error_code'),
    /** Redacted provider payload, for support. */
    detail: jsonb('detail').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('payment_events_payment_created_idx').on(table.paymentId, table.createdAt),
    uniqueIndex('payment_events_external_uidx').on(table.provider, table.externalEventId).where(sql`${table.externalEventId} is not null`),
  ],
)

/** 充值订单: buying one membership plan. Snapshots the plan; paid through `payments`. */
export const membershipOrders = pgTable(
  'membership_orders',
  {
    id: text('id').primaryKey(),
    /** The number shown to the buyer and to support. */
    orderNo: text('order_no').notNull(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    userId: text('user_id').notNull().references(() => users.id),
    planId: text('plan_id').references(() => membershipPlans.id, { onDelete: 'set null' }),
    tierId: text('tier_id').references(() => membershipTiers.id, { onDelete: 'set null' }),
    tierName: text('tier_name').notNull(),
    durationDays: integer('duration_days').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: text('currency').$type<PaymentCurrency>().notNull(),
    /** Money through a payment method, or platform credits debited in the order's own transaction. */
    paymentKind: text('payment_kind').$type<'money' | 'credits'>().notNull().default('money'),
    creditAmount: numeric('credit_amount', { precision: 16, scale: 6 }),
    status: text('status').$type<MembershipOrderStatus>().notNull(),
    paymentId: text('payment_id'),
    periodId: text('period_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('membership_orders_order_no_uidx').on(table.orderNo),
    // One order waiting for payment per account; a new checkout supersedes it.
    uniqueIndex('membership_orders_pending_uidx').on(table.accountId).where(sql`${table.status} = 'pending'`),
    index('membership_orders_account_created_idx').on(table.accountId, table.createdAt, table.id),
    index('membership_orders_status_created_idx').on(table.status, table.createdAt, table.id),
    index('membership_orders_created_idx').on(table.createdAt, table.id),
    index('membership_orders_paid_at_idx').on(table.paidAt, table.id).where(sql`${table.status} = 'paid'`),
    index('membership_orders_account_paid_idx').on(table.accountId, table.paidAt, table.id).where(sql`${table.status} = 'paid'`),
  ],
)

/**
 * Every membership an account was given: a trial, a purchase or an administrator's assignment.
 * `accounts.membership_*` is the current state; it is written only with a period, in one transaction.
 */
export const membershipPeriods = pgTable(
  'membership_periods',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
    tierId: text('tier_id').references(() => membershipTiers.id, { onDelete: 'set null' }),
    tierName: text('tier_name').notNull(),
    source: text('source').$type<MembershipSource>().notNull(),
    orderId: text('order_id').references(() => membershipOrders.id, { onDelete: 'set null' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    /** Null: permanent (administrators only). */
    endsAt: timestamp('ends_at', { withTimezone: true }),
    /** What this period was bought for, and the value carried into it from a switched tier. */
    paidMinor: bigint('paid_minor', { mode: 'number' }).notNull().default(0),
    carriedMinor: bigint('carried_minor', { mode: 'number' }).notNull().default(0),
    /** Replaced by a later switch or assignment; no longer counts. */
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('membership_periods_account_live_idx').on(table.accountId, table.endsAt).where(sql`${table.supersededAt} is null`),
    index('membership_periods_account_created_idx').on(table.accountId, table.createdAt),
    /** One trial per account, ever: at sign-up, or when growth is switched on for accounts that predate it. */
    uniqueIndex('membership_periods_trial_uidx').on(table.accountId).where(sql`${table.source} = 'trial'`),
  ],
)

/** An administrator's bounded spreadsheet grant. The original workbook is never stored. */
export const membershipGrantBatches = pgTable(
  'membership_grant_batches',
  {
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull(),
    tierId: text('tier_id').references(() => membershipTiers.id, { onDelete: 'set null' }),
    requestHash: text('request_hash').notNull(),
    tierName: text('tier_name').notNull(),
    status: text('status').$type<'processing' | 'completed'>().notNull(),
    totalRows: integer('total_rows').notNull(),
    grantedRows: integer('granted_rows').notNull().default(0),
    problemRows: integer('problem_rows').notNull().default(0),
    createdByUserId: text('created_by_user_id').notNull().references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('membership_grant_batches_idempotency_uidx').on(table.idempotencyKey),
    index('membership_grant_batches_created_idx').on(table.createdAt, table.id),
    check('membership_grant_batches_counts_check', sql`${table.totalRows} between 1 and 500 and ${table.grantedRows} >= 0 and ${table.problemRows} >= 0 and ${table.grantedRows} + ${table.problemRows} <= ${table.totalRows}`),
  ],
)

export const membershipGrantBatchItems = pgTable(
  'membership_grant_batch_items',
  {
    id: text('id').primaryKey(),
    batchId: text('batch_id').notNull().references(() => membershipGrantBatches.id, { onDelete: 'cascade' }),
    rowNumber: integer('row_number').notNull(),
    phone: text('phone').notNull(),
    months: integer('months').notNull(),
    accountId: text('account_id').references(() => accounts.id, { onDelete: 'set null' }),
    status: text('status').$type<'pending' | 'granted' | 'skipped'>().notNull(),
    issue: text('issue').$type<MembershipImportIssue>(),
    currentTierName: text('current_tier_name'),
    currentExpiresAt: timestamp('current_expires_at', { withTimezone: true }),
    grantedExpiresAt: timestamp('granted_expires_at', { withTimezone: true }),
    periodId: text('period_id').references(() => membershipPeriods.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('membership_grant_batch_items_row_uidx').on(table.batchId, table.rowNumber),
    uniqueIndex('membership_grant_batch_items_account_uidx').on(table.batchId, table.accountId).where(sql`${table.accountId} is not null`),
    check('membership_grant_batch_items_input_check', sql`${table.rowNumber} >= 2 and ${table.months} between 1 and 120`),
  ],
)

/** An administrator-generated redemption-code batch. Recoverable codes are encrypted in transit-safe storage for one day. */
export const voucherBatches = pgTable(
  'voucher_batches',
  {
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    rewardType: text('reward_type').$type<VoucherRewardType>().notNull(),
    tierId: text('tier_id').references(() => membershipTiers.id, { onDelete: 'set null' }),
    tierName: text('tier_name'),
    membershipDays: integer('membership_days'),
    creditAmount: numeric('credit_amount', { precision: 16, scale: 6 }),
    quantity: integer('quantity').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    note: text('note'),
    createdByUserId: text('created_by_user_id').notNull().references(() => users.id),
    sealedCodes: jsonb('sealed_codes').$type<SealedSecret>(),
    codesRecoverableUntil: timestamp('codes_recoverable_until', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('voucher_batches_idempotency_uidx').on(table.idempotencyKey),
    index('voucher_batches_created_idx').on(table.createdAt, table.id),
    index('voucher_batches_type_created_idx').on(table.rewardType, table.createdAt, table.id),
    index('voucher_batches_recovery_expiry_idx').on(table.codesRecoverableUntil).where(sql`${table.sealedCodes} is not null`),
    check('voucher_batches_quantity_check', sql`${table.quantity} between 1 and 500`),
    check('voucher_batches_reward_check', sql`(${table.rewardType} = 'membership' and ${table.tierName} is not null and ${table.membershipDays} between 1 and 3650 and ${table.creditAmount} is null) or (${table.rewardType} = 'credits' and ${table.tierId} is null and ${table.membershipDays} is null and ${table.creditAmount} > 0)`),
  ],
)

/** Only a digest is indexed for redemption. The plaintext is never retained with a code row. */
export const voucherCodes = pgTable(
  'voucher_codes',
  {
    id: text('id').primaryKey(),
    batchId: text('batch_id').notNull().references(() => voucherBatches.id, { onDelete: 'cascade' }),
    codeDigest: text('code_digest').notNull(),
    maskedCode: text('masked_code').notNull(),
    status: text('status').$type<VoucherCodeStatus>().notNull().default('available'),
    redeemedByUserId: text('redeemed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    accountId: text('account_id').references(() => accounts.id, { onDelete: 'set null' }),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('voucher_codes_digest_uidx').on(table.codeDigest),
    index('voucher_codes_batch_status_idx').on(table.batchId, table.status, table.id),
    index('voucher_codes_account_redeemed_idx').on(table.accountId, table.redeemedAt, table.id),
    check('voucher_codes_redemption_state_check', sql`(${table.status} = 'available' and ${table.redeemedAt} is null) or (${table.status} = 'redeemed' and ${table.redeemedAt} is not null) or ${table.status} = 'revoked'`),
  ],
)

/** Immutable record of the benefit delivered by each successfully redeemed code. */
export const voucherRedemptions = pgTable(
  'voucher_redemptions',
  {
    id: text('id').primaryKey(),
    voucherCodeId: text('voucher_code_id').notNull().references(() => voucherCodes.id),
    batchId: text('batch_id').notNull().references(() => voucherBatches.id),
    userId: text('user_id').notNull().references(() => users.id),
    accountId: text('account_id').notNull().references(() => accounts.id),
    rewardType: text('reward_type').$type<VoucherRewardType>().notNull(),
    tierId: text('tier_id').references(() => membershipTiers.id, { onDelete: 'set null' }),
    tierName: text('tier_name'),
    membershipDays: integer('membership_days'),
    creditAmount: numeric('credit_amount', { precision: 16, scale: 6 }),
    membershipPeriodId: text('membership_period_id').references(() => membershipPeriods.id, { onDelete: 'set null' }),
    billingTransactionId: text('billing_transaction_id').references(() => billingTransactions.id, { onDelete: 'set null' }),
    membershipExpiresAt: timestamp('membership_expires_at', { withTimezone: true }),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('voucher_redemptions_code_uidx').on(table.voucherCodeId),
    index('voucher_redemptions_account_created_idx').on(table.accountId, table.redeemedAt, table.id),
    index('voucher_redemptions_created_idx').on(table.redeemedAt, table.id),
    index('voucher_redemptions_batch_created_idx').on(table.batchId, table.redeemedAt, table.id),
    check('voucher_redemptions_reward_check', sql`(${table.rewardType} = 'membership' and ${table.tierName} is not null and ${table.membershipDays} > 0 and ${table.creditAmount} is null) or (${table.rewardType} = 'credits' and ${table.tierId} is null and ${table.membershipDays} is null and ${table.creditAmount} > 0)`),
  ],
)

export const tasks = pgTable(
  'tasks',
  {
    id: text('id').primaryKey(),
    idempotencyKey: text('idempotency_key'),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    kind: text('kind').$type<TaskKind>().notNull(),
    mode: text('mode').$type<TaskMode>().notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    status: text('status').$type<TaskStatus>().notNull(),
    config: jsonb('config').$type<TaskConfig>().notNull(),
    externalTaskId: text('external_task_id'),
    providerStatus: text('provider_status'),
    providerMetadata: jsonb('provider_metadata').$type<Record<string, unknown>>(),
    credentialSource: text('credential_source').$type<CredentialSource>().notNull().default('system'),
    credentialVersionId: text('credential_version_id'),
    /** The platform channel that accepted the submission; poll and cancel go back to it. */
    platformChannelId: text('platform_channel_id'),
    /** Real-person tasks: the review space their media are registered in; submission stays inside it. */
    reviewSpace: text('review_space'),
    executionAuthorization: jsonb('execution_authorization'),
    estimatedCost: numeric('estimated_cost', { precision: 16, scale: 6 }).notNull(),
    actualCost: numeric('actual_cost', { precision: 16, scale: 6 }),
    billingHoldId: text('billing_hold_id').references(() => billingHolds.id),
    usageMetric: text('usage_metric').notNull(),
    estimatedUsageAmount: numeric('estimated_usage_amount', { precision: 16, scale: 6 }).notNull(),
    actualUsageAmount: numeric('actual_usage_amount', { precision: 16, scale: 6 }),
    output: jsonb('output').$type<NodeExecutionOutput>(),
    errorCode: text('error_code'),
    errorMessageKey: text('error_message_key'),
    errorParams: jsonb('error_params').$type<Record<string, string | number | boolean>>(),
    errorMessage: text('error_message'),
    errorDebugMessage: text('error_debug_message'),
    retryCount: integer('retry_count').notNull().default(0),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    leaseToken: text('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    /** Where the membership quota for a BYOK task came from; see `TaskCost.quota`. */
    quotaRefundedAt: timestamp('quota_refunded_at', { withTimezone: true }),
    quotaCharge: jsonb('quota_charge').$type<NonNullable<TaskCost['quota']>>(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('tasks_status_retry_idx').on(table.status, table.nextRetryAt),
    index('tasks_queued_start_idx').on(table.status, table.createdAt),
    index('tasks_execution_lease_idx').on(table.status, table.leaseExpiresAt),
    check('tasks_execution_lease_check', sql`(${table.leaseToken} is null) = (${table.leaseExpiresAt} is null)`),
    // The administration task console is not account-scoped, so every
    // `tasks_account_*` index below is unusable for it. These two carry its
    // default page and its "recently updated" sort.
    index('tasks_created_idx').on(table.createdAt, table.id),
    index('tasks_updated_idx').on(table.updatedAt, table.id),
    index('tasks_kind_created_idx').on(table.kind, table.createdAt, table.id),
    index('tasks_async_poll_idx').on(table.status, table.mode, table.externalTaskId),
    index('tasks_account_created_idx').on(table.accountId, table.createdAt, table.id),
    index('tasks_account_kind_created_idx').on(table.accountId, table.kind, table.createdAt, table.id),
    index('tasks_account_kind_status_created_idx').on(table.accountId, table.kind, table.status, table.createdAt, table.id),
    index('tasks_account_status_created_idx').on(table.accountId, table.status, table.createdAt, table.id),
    index('tasks_account_provider_created_idx').on(table.accountId, table.provider, table.createdAt, table.id),
    index('tasks_account_model_created_idx').on(table.accountId, table.model, table.createdAt, table.id),
    index('tasks_account_kind_model_created_idx').on(table.accountId, table.kind, table.model, table.createdAt, table.id),
    index('tasks_account_kind_status_model_created_idx').on(table.accountId, table.kind, table.status, table.model, table.createdAt, table.id),
    index('tasks_account_kind_provider_created_idx').on(table.accountId, table.kind, table.provider, table.createdAt, table.id),
    index('tasks_account_kind_status_provider_model_created_idx')
      .on(table.accountId, table.kind, table.status, table.provider, table.model, table.createdAt, table.id),
    index('tasks_account_kind_provider_model_created_idx')
      .on(table.accountId, table.kind, table.provider, table.model, table.createdAt, table.id),
    uniqueIndex('tasks_account_idempotency_key_uidx').on(table.accountId, table.idempotencyKey),
    foreignKey({
      columns: [table.credentialVersionId, table.accountId],
      foreignColumns: [aiProviderCredentialVersions.id, aiProviderCredentialVersions.accountId],
      name: 'tasks_credential_version_owner_fk',
    }),
    check(
      'tasks_credential_binding_check',
      sql`(${table.credentialSource} = 'system' and ${table.credentialVersionId} is null) or (${table.credentialSource} = 'user' and ${table.platformChannelId} is null)`,
    ),
  ],
)

// Kept off the hot task row: raw image data must not accompany lists, claims or lease heartbeats.
export const taskProviderReceipts = pgTable('task_provider_receipts', {
  taskId: text('task_id').primaryKey().references(() => tasks.id),
  accountId: text('account_id').notNull().references(() => accounts.id),
  submissionToken: text('submission_token').notNull(),
  state: text('state').$type<'submitting' | 'unknown' | 'ready'>().notNull(),
  result: jsonb('result').$type<Record<string, unknown>>(),
  finalizedOutput: jsonb('finalized_output').$type<NodeExecutionOutput>(),
  processedOutput: jsonb('processed_output').$type<NodeExecutionOutput>(),
  ...timestamps(),
}, table => [
  check('task_provider_receipts_state_check', sql`${table.state} in ('submitting', 'unknown', 'ready')`),
  check('task_provider_receipts_result_check', sql`(${table.state} = 'ready') = (${table.result} is not null)`),
])

/**
 * 真人素材备案 (docs/design/media-review): one row per connection whose media can be registered
 * with its upstream. A personal connection is keyed by its credential, not a version, so the
 * settings outlive a key rotation. `space_key` names where registrations go once `setup` succeeded.
 */
export const mediaReviewBindings = pgTable(
  'media_review_bindings',
  {
    id: text('id').primaryKey(),
    connectionType: text('connection_type').$type<MediaReviewConnectionType>().notNull(),
    connectionId: text('connection_id').notNull(),
    /** Personal connections only; platform connections serve every account. */
    accountId: text('account_id').references(() => accounts.id),
    upstream: text('upstream').$type<AiUpstream>().notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull(),
    secret: jsonb('secret').$type<SealedSecret>(),
    keyPreview: text('key_preview'),
    /** What `setup` prepared, such as the asset group it found or created. */
    state: jsonb('state').$type<Record<string, unknown>>(),
    spaceKey: text('space_key'),
    status: text('status').$type<MediaReviewBindingStatus>().notNull(),
    errorCode: text('error_code').$type<MediaReviewErrorCode>(),
    /** What the upstream answered when the binding last stopped working: the call, its code, message and request id. */
    errorDetail: jsonb('error_detail').$type<MediaReviewFailureDetail>(),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    revision: integer('revision').notNull().default(1),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('media_review_bindings_connection_uidx').on(table.connectionType, table.connectionId),
    index('media_review_bindings_space_idx').on(table.upstream, table.spaceKey, table.status),
    check('media_review_bindings_owner_check', sql`(${table.connectionType} = 'account_credential') = (${table.accountId} is not null)`),
  ],
)

/**
 * One medium registered (or being registered) in one review space for one account. Only live rows:
 * once nothing uses a registration and its upstream copy is removed, the row is deleted.
 */
export const mediaReviews = pgTable(
  'media_reviews',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    upstream: text('upstream').$type<AiUpstream>().notNull(),
    spaceKey: text('space_key').notNull(),
    /** `mo:<mediaObjectId>` or `url:<sha256>`: what is registered, independent of signed URLs. */
    subjectKey: text('subject_key').notNull(),
    mediaObjectId: text('media_object_id'),
    /** External media only: the address the upstream reads it from. */
    sourceUrl: text('source_url'),
    kind: text('kind').$type<ResourceKind>().notNull(),
    status: text('status').$type<'pending' | 'submitting' | 'processing' | 'ready' | 'rejected' | 'failed' | 'releasing'>().notNull(),
    remoteId: text('remote_id'),
    /** What a task sends instead of the media, such as `asset://<id>`; set once ready. */
    ref: text('ref'),
    errorCode: text('error_code').$type<MediaReviewErrorCode>(),
    errorDetail: text('error_detail'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    leaseToken: text('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    /** Set when the last use went away; the upstream copy is removed after it. */
    releaseAt: timestamp('release_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('media_reviews_live_subject_uidx')
      .on(table.upstream, table.spaceKey, table.accountId, table.subjectKey)
      .where(sql`${table.status} in ('pending', 'submitting', 'processing', 'ready')`),
    index('media_reviews_due_idx').on(table.status, table.nextAttemptAt),
    index('media_reviews_release_idx').on(table.releaseAt).where(sql`${table.releaseAt} is not null`),
  ],
)

/** Which input of which task uses which registration. The live count of rows is a registration's use count. */
export const mediaReviewUses = pgTable(
  'media_review_uses',
  {
    taskId: text('task_id').notNull().references(() => tasks.id),
    slot: text('slot').notNull(),
    slotIndex: integer('slot_index').notNull(),
    reviewId: text('review_id').notNull().references(() => mediaReviews.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.slot, table.slotIndex] }),
    index('media_review_uses_review_idx').on(table.reviewId),
  ],
)

export const taskResources = pgTable(
  'task_resources',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id),
    direction: text('direction').$type<'input' | 'output'>().notNull(),
    kind: text('kind').$type<ResourceKind>().notNull(),
    url: text('url').notNull(),
    role: text('role').$type<ResourceRole>(),
    outputIndex: integer('output_index'),
    mediaObjectId: text('media_object_id'),
    slot: text('slot'),
    slotItemId: text('slot_item_id'),
    slotOrder: integer('slot_order'),
    source: jsonb('source').$type<Record<string, unknown>>(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('task_resources_account_created_idx').on(table.accountId, table.createdAt),
    index('task_resources_media_object_idx').on(table.mediaObjectId),
    index('task_resources_task_idx').on(table.taskId),
    index('task_resources_task_preview_idx').on(table.taskId, table.direction, table.kind, table.role),
  ],
)

export const mediaObjects = pgTable(
  'media_objects',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    kind: text('kind').$type<MediaObjectKind>().notNull(),
    status: text('status').$type<MediaObjectStatus>().notNull(),
    bucket: text('bucket').notNull(),
    storageKey: text('storage_key').notNull(),
    url: text('url').notNull(),
    mimeType: text('mime_type'),
    byteSize: integer('byte_size').notNull().default(0),
    checksum: text('checksum'),
    width: integer('width'),
    height: integer('height'),
    durationSeconds: numeric('duration_seconds', { precision: 12, scale: 3 }),
    origin: text('origin').$type<MediaObjectOrigin>().notNull(),
    purpose: text('purpose').$type<MediaObjectPurpose>().notNull(),
    retention: text('retention').$type<MediaObjectRetention>().notNull(),
    parentMediaObjectId: text('parent_media_object_id'),
    workflowId: text('workflow_id').references(() => workflows.id),
    sourceTaskId: text('source_task_id').references(() => tasks.id),
    sourceTaskResourceId: text('source_task_resource_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    /**
     * The recycle-bin deadline, written once when the object is deleted rather
     * than derived at read time. The grace period is a promise to the owner:
     * shortening the platform default must not retract a window someone was
     * already given, and lengthening it must not reopen one already closed.
     */
    restorableUntil: timestamp('restorable_until', { withTimezone: true }),
    /**
     * When the bytes left object storage. The row itself is never removed:
     * `asset_library_items`, `story_asset_images` and `chat_message_attachments`
     * all carry a not-null foreign key to it, and task lineage still points
     * here, so a tombstone is the only shape a purge can take.
     */
    purgedAt: timestamp('purged_at', { withTimezone: true }),
    /** Deliberately not a foreign key: the record outlives the administrator. */
    deletedByUserId: text('deleted_by_user_id'),
    deleteOrigin: text('delete_origin').$type<MediaObjectDeleteOrigin>(),
    ...timestamps(),
  },
  (table) => [
    index('media_objects_account_created_idx').on(table.accountId, table.createdAt),
    index('media_objects_account_status_idx').on(table.accountId, table.status),
    index('media_objects_workflow_idx').on(table.workflowId),
    index('media_objects_source_task_idx').on(table.sourceTaskId),
    uniqueIndex('media_objects_storage_key_uidx').on(table.storageKey),
    // The recycle bin and the purge queue are a small tail of a large table.
    // Both indexes are partial so they stay proportional to what is deleted
    // rather than to what an account holds.
    index('media_objects_account_trash_idx')
      .on(table.accountId, table.deletedAt)
      .where(sql`${table.deletedAt} is not null and ${table.purgedAt} is null`),
    index('media_objects_purge_queue_idx')
      .on(table.restorableUntil)
      .where(sql`${table.deletedAt} is not null and ${table.purgedAt} is null`),
    // Derived frames and covers are separate rows that must follow their source
    // through deletion and purge, so the cascade needs an index to walk.
    index('media_objects_parent_idx').on(table.parentMediaObjectId),
  ],
)

/** Immutable extracted text, read only for an explicit preview or model input. */
export const attachmentTexts = pgTable('attachment_texts', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  mediaObjectId: text('media_object_id').notNull().references(() => mediaObjects.id),
  sourceHash: text('source_hash'),
  parserKey: text('parser_key').notNull(),
  contentHash: text('content_hash').notNull(),
  characters: integer('characters').notNull(),
  pages: integer('pages'),
  text: text('text').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('attachment_texts_source_idx').on(table.accountId, table.mediaObjectId, table.sourceHash, table.parserKey),
  check('attachment_texts_size_check', sql`${table.characters} between 1 and 120000 and length(${table.text}) > 0`),
  check('attachment_texts_pages_check', sql`${table.pages} is null or ${table.pages} > 0`),
  check('attachment_texts_hash_check', sql`${table.contentHash} ~ '^[a-f0-9]{64}$' and (${table.sourceHash} is null or ${table.sourceHash} ~ '^[a-f0-9]{64}$')`),
])

/**
 * Which canvas nodes point at which stored file. Canvas state lives in Yjs
 * updates rather than in rows, so "is this file still used" could not be
 * answered by a join; this is that answer, projected whenever a workflow's
 * document is compacted into a snapshot.
 *
 * It lags the live document by one compaction, which is why the storage screens
 * present the canvas count as indicative rather than authoritative. The media
 * id is deliberately not a foreign key: a canvas may keep pointing at a file
 * after it is deleted, and collaborators pin media owned by another account.
 */
export const canvasMediaReferences = pgTable(
  'canvas_media_references',
  {
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflows.id),
    nodeId: text('node_id').notNull(),
    mediaObjectId: text('media_object_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowId, table.nodeId, table.mediaObjectId] }),
    index('canvas_media_references_media_idx').on(table.mediaObjectId),
  ],
)

/**
 * The platform's retention policy, as one row with a compare-and-swap
 * revision. It is deliberately a typed singleton rather than a key/value bag:
 * two numbers decide whether a user can still recover a file and how long the
 * platform keeps paying for one that nobody can.
 */
export const storageSettings = pgTable('storage_settings', {
  id: text('id').primaryKey(),
  policy: jsonb('policy').$type<StorageRetentionPolicy>().notNull(),
  revision: integer('revision').notNull(),
  updatedByUserId: text('updated_by_user_id').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const runtimeRetentionSettings = pgTable('runtime_retention_settings', {
  id: text('id').primaryKey(),
  policy: jsonb('policy').$type<RuntimeRetentionPolicy>().notNull(),
  revision: integer('revision').notNull(),
  newDataFrom: timestamp('new_data_from', { withTimezone: true }).notNull(),
  effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull(),
  nextSweepAt: timestamp('next_sweep_at', { withTimezone: true }).notNull(),
  /** Where each incremental category resumes; absent starts from the oldest candidate. */
  cursors: jsonb('cursors').$type<RuntimeRetentionCursors>().notNull().default({}),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  updatedByUserId: text('updated_by_user_id').references(() => users.id),
})

/** A position in a category's (authored_at, id) order. */
export type RuntimeRetentionCursor = { authoredAt: string; id: string }
/**
 * `frontier`: every candidate up to here has been examined once; what ages past the cutoff later
 * lies after it. `revisit`: where the slow pass over already examined candidates resumes.
 */
export type RuntimeRetentionScan = { frontier?: RuntimeRetentionCursor; revisit?: RuntimeRetentionCursor }
export type RuntimeRetentionCursors = Partial<Record<'documentHistory' | 'autosaveSessions', RuntimeRetentionScan>>

/** A bounded pass commits its counters and cleanup in the same transaction. */
export const runtimeRetentionRuns = pgTable('runtime_retention_runs', {
  id: text('id').primaryKey(), revision: integer('revision').notNull(),
  callRequests: integer('call_requests').notNull(), processEvents: integer('process_events').notNull().default(0),
  keyEvents: integer('key_events').notNull().default(0), temporaryText: integer('temporary_text').notNull().default(0),
  successfulDiagnostics: integer('successful_diagnostics').notNull().default(0),
  failedDiagnostics: integer('failed_diagnostics').notNull().default(0),
  checkpoints: integer('checkpoints').notNull().default(0),
  proposalCopies: integer('proposal_copies').notNull().default(0),
  documentHistory: integer('document_history').notNull().default(0),
  validationChecks: integer('validation_checks').notNull().default(0),
  cleanupAudit: integer('cleanup_audit').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
}, table => [index('runtime_retention_runs_finished_idx').on(table.finishedAt, table.id)])

/**
 * One pass of the purge sweep, scheduled or hand-started. A run is a record
 * rather than a log line because "what did the platform delete, when, and who
 * asked for it" has to be answerable after the bytes are gone.
 */
export const storageCleanupRuns = pgTable(
  'storage_cleanup_runs',
  {
    id: text('id').primaryKey(),
    trigger: text('trigger').$type<StorageCleanupTrigger>().notNull(),
    scope: text('scope').$type<StorageCleanupScope>().notNull(),
    /** Set for an account-scoped run; null for a platform-wide sweep. */
    accountId: text('account_id').references(() => accounts.id),
    requestedByUserId: text('requested_by_user_id').references(() => users.id),
    status: text('status').$type<StorageCleanupRunStatus>().notNull(),
    objectCount: integer('object_count').notNull().default(0),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull().default(0),
    failureCount: integer('failure_count').notNull().default(0),
    /** The policy the run was decided by, so history stays readable after edits. */
    retentionDays: integer('retention_days').notNull(),
    graceDays: integer('grace_days').notNull(),
    reason: text('reason'),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    index('storage_cleanup_runs_started_idx').on(table.startedAt, table.id),
    index('storage_cleanup_runs_account_idx').on(table.accountId, table.startedAt),
    // The mutex. Two sweeps deleting the same keys would double-count what they
    // freed and race each other's tombstones, and a scheduled tick must not
    // start behind an operator who just pressed the button. At most one run is
    // in flight platform-wide; the insert is the claim.
    uniqueIndex('storage_cleanup_runs_active_uidx')
      .on(table.status)
      .where(sql`${table.status} = 'running'`),
  ],
)

export const taskEvents = pgTable(
  'task_events',
  {
    id: text('id').primaryKey(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id),
    eventType: text('event_type').notNull(),
    message: text('message'),
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('task_events_task_idx').on(table.taskId)],
)

export const workflows = pgTable(
  'workflows',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    name: text('name').notNull(),
    version: integer('version').notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [index('workflows_account_deleted_updated_idx').on(table.accountId, table.deletedAt, table.updatedAt, table.id)],
)

export const projects = pgTable(
  'projects',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    name: text('name').notNull(),
    /** Whether project lists show it. A project records no author; this is the only thing lists read. */
    listed: boolean('listed').notNull().default(true),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [index('projects_account_deleted_updated_idx').on(table.accountId, table.deletedAt, table.updatedAt, table.id)],
)

export const assetLibraryFolders = pgTable(
  'asset_library_folders',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('asset_library_folders_account_sort_idx').on(table.accountId, table.sortOrder, table.createdAt),
    uniqueIndex('asset_library_folders_account_slug_uidx')
      .on(table.accountId, table.slug)
      .where(sql`${table.deletedAt} is null`),
  ],
)

export const assetTags = pgTable(
  'asset_tags',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    source: text('source').$type<AssetTagSource>().notNull(),
    systemKey: text('system_key').$type<AssetSystemTagKey>(),
    color: text('color'),
    description: text('description'),
    sortOrder: integer('sort_order').notNull().default(0),
    usageCount: integer('usage_count').notNull().default(0),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('asset_tags_account_sort_idx').on(table.accountId, table.sortOrder, table.name),
    uniqueIndex('asset_tags_account_slug_uidx')
      .on(table.accountId, table.slug)
      .where(sql`${table.deletedAt} is null`),
  ],
)

export const assetLibraryItems = pgTable(
  'asset_library_items',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    mediaObjectId: text('media_object_id').references(() => mediaObjects.id),
    textContent: text('text_content'),
    folderId: text('folder_id').references(() => assetLibraryFolders.id),
    homeProjectId: text('home_project_id'),
    displayName: text('display_name').notNull(),
    description: text('description'),
    status: text('status').$type<AssetLibraryItemStatus>().notNull().default('active'),
    sourceType: text('source_type').$type<AssetLibrarySourceType>().notNull(),
    sourceProjectId: text('source_project_id'),
    sourceProjectName: text('source_project_name'),
    sourceRef: jsonb('source_ref').$type<Record<string, unknown>>().notNull().default({}),
    favoritedAt: timestamp('favorited_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    usageCount: integer('usage_count').notNull().default(0),
    addedByUserId: text('added_by_user_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    check('asset_library_items_content_check', sql`(${table.mediaObjectId} is not null and ${table.textContent} is null) or (${table.mediaObjectId} is null and ${table.textContent} is not null and length(btrim(${table.textContent})) between 1 and 100000)`),
    index('asset_library_items_account_created_idx').on(table.accountId, table.createdAt),
    index('asset_library_items_account_folder_idx').on(table.accountId, table.folderId),
    index('asset_library_items_account_home_project_idx').on(table.accountId, table.homeProjectId),
    index('asset_library_items_account_recent_idx').on(table.accountId, table.status, table.updatedAt),
    index('asset_library_items_account_used_idx').on(table.accountId, table.status, table.lastUsedAt),
    index('asset_library_items_account_source_project_idx').on(table.accountId, table.status, table.sourceProjectId, table.updatedAt),
    index('asset_library_items_account_source_type_idx').on(table.accountId, table.sourceType),
    index('asset_library_items_media_object_idx').on(table.mediaObjectId),
  ],
)

export const assetLibraryItemTags = pgTable(
  'asset_library_item_tags',
  {
    assetItemId: text('asset_item_id')
      .notNull()
      .references(() => assetLibraryItems.id),
    tagId: text('tag_id')
      .notNull()
      .references(() => assetTags.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.assetItemId, table.tagId] }),
    index('asset_library_item_tags_tag_idx').on(table.tagId),
  ],
)

export const storyAssets = pgTable(
  'story_assets',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    // Polymorphic asset scope: a project or a standalone workflow
    // (canvas). No FK by design; ownership is validated in the service
    // layer and rows are soft-deleted with their scope owner.
    scopeType: text('scope_type').$type<AssetScopeType>().notNull(),
    scopeId: text('scope_id').notNull(),
    assetType: text('asset_type').$type<StoryAssetType>().notNull(),
    name: text('name').notNull(),
    aliases: text('aliases').array().notNull().default(sql`ARRAY[]::text[]`),
    refKey: text('ref_key').notNull(),
    description: text('description'),
    attributes: jsonb('attributes').$type<Record<string, string | number | boolean>>().notNull().default({}),
    // Snapshot of the form that produced this asset's imagery (UI seed).
    productionRecipe: jsonb('production_recipe').$type<StoryAssetProductionRecipe>(),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    // Covers scope filtering and deterministic summary ordering. Alias
    // and identity-description columns are read from the matching rows;
    // media relations remain separate compact projections.
    index('story_assets_account_scope_list_idx').on(
      table.accountId,
      table.scopeType,
      table.scopeId,
      table.deletedAt,
      table.assetType,
      table.name,
      table.id,
      table.refKey,
    ),
    uniqueIndex('story_assets_scope_ref_key_uidx')
      .on(table.scopeType, table.scopeId, table.refKey)
      .where(sql`${table.deletedAt} is null`),
  ],
)

export const storyAssetVariants = pgTable(
  'story_asset_variants',
  {
    id: text('id').primaryKey(),
    storyAssetId: text('story_asset_id')
      .notNull()
      .references(() => storyAssets.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    refKey: text('ref_key').notNull(),
    stateKey: text('state_key').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    productionContext: jsonb('production_context').$type<StoryAssetProductionContext>(),
    primarySelectionVersion: integer('primary_selection_version').notNull().default(0),
    primarySelectionMode: text('primary_selection_mode').notNull().default('auto'),
    isDefault: boolean('is_default').notNull().default(false),
    inheritsFromVariantId: text('inherits_from_variant_id')
      .references((): AnyPgColumn => storyAssetVariants.id, { onDelete: 'set null' }),
    originEpisodeId: text('origin_episode_id').references(() => episodes.id),
    // Snapshot of the form that produced this state's imagery (UI seed).
    // Per state, not per asset: a palace look and a hospital look are
    // different prompts over different base images.
    productionRecipe: jsonb('production_recipe').$type<StoryAssetProductionRecipe>(),
    sortOrder: integer('sort_order').notNull().default(0),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('story_asset_variants_asset_state_uidx')
      .on(table.storyAssetId, table.stateKey)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('story_asset_variants_asset_default_uidx')
      .on(table.storyAssetId)
      .where(sql`${table.deletedAt} is null and ${table.isDefault}`),
    index('story_asset_variants_asset_sort_idx')
      .on(table.storyAssetId, table.deletedAt, table.sortOrder, table.id),
  ],
)

export const storyAssetImages = pgTable(
  'story_asset_images',
  {
    id: text('id').primaryKey(),
    storyAssetId: text('story_asset_id')
      .notNull()
      .references(() => storyAssets.id, { onDelete: 'cascade' }),
    variantId: text('variant_id')
      .notNull()
      .references(() => storyAssetVariants.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    mediaObjectId: text('media_object_id')
      .notNull()
      .references(() => mediaObjects.id),
    refKey: text('ref_key').notNull(),
    profile: jsonb('profile').$type<StoryAssetImageProfile>(),
    isAutoManaged: boolean('is_auto_managed').notNull().default(false),
    isPrimary: boolean('is_primary').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('story_asset_images_asset_sort_idx').on(table.storyAssetId, table.deletedAt, table.sortOrder, table.id),
    index('story_asset_images_media_idx').on(table.mediaObjectId),
    uniqueIndex('story_asset_images_asset_media_uidx')
      .on(table.storyAssetId, table.mediaObjectId)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('story_asset_images_ref_key_uidx')
      .on(table.refKey)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('story_asset_images_variant_primary_uidx')
      .on(table.variantId)
      .where(sql`${table.isPrimary} = true and ${table.deletedAt} is null`),
  ],
)

export const storyAssetVoices = pgTable(
  'story_asset_voices',
  {
    id: text('id').primaryKey(),
    storyAssetId: text('story_asset_id')
      .notNull()
      .references(() => storyAssets.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    mediaObjectId: text('media_object_id')
      .notNull()
      .references(() => mediaObjects.id),
    refKey: text('ref_key').notNull(),
    note: text('note'),
    isPrimary: boolean('is_primary').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('story_asset_voices_asset_idx').on(table.storyAssetId, table.deletedAt, table.id),
    uniqueIndex('story_asset_voices_asset_media_uidx')
      .on(table.storyAssetId, table.mediaObjectId)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('story_asset_voices_ref_key_uidx')
      .on(table.refKey)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('story_asset_voices_primary_uidx')
      .on(table.storyAssetId)
      .where(sql`${table.isPrimary} = true and ${table.deletedAt} is null`),
  ],
)

export const languageModelPreferences = pgTable('language_model_preferences', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  scopeType: text('scope_type').$type<'account' | 'project' | 'workflow'>().notNull(),
  scopeId: text('scope_id').notNull(),
  assistant: text('assistant_model'),
  script: text('script_model'),
  fast: text('fast_model'),
  review: text('review_model'),
  video: text('video_model'),
  audio: text('audio_model'),
  ...timestamps(),
}, table => [uniqueIndex('language_model_preferences_scope_uidx').on(table.accountId, table.scopeType, table.scopeId)])

export const generationProfiles = pgTable(
  'generation_profiles',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    // At most one of project_id / workflow_id is set: neither is the
    // account default, otherwise the row is that project's or canvas's
    // override layer. A layer's null column means "inherit this kind".
    projectId: text('project_id').references(() => projects.id),
    workflowId: text('workflow_id').references(() => workflows.id),
    imageDefaults: jsonb('image_defaults').$type<ImageGenerationDefaults>(),
    videoDefaults: jsonb('video_defaults').$type<VideoGenerationDefaults>(),
    /** 真人模式 for a project or canvas layer; null follows the level above (the account row leaves it null). */
    realPersonMode: boolean('real_person_mode'),
    /** 镜头接续 for a project or canvas layer; null follows the level above, unset everywhere is on. */
    shotContinuity: boolean('shot_continuity'),
    /** AI 质检 for a project or canvas layer; null follows the level above, unset everywhere is the platform's switch. */
    qualityReview: boolean('quality_review'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('generation_profiles_account_default_uidx')
      .on(table.accountId)
      .where(sql`${table.projectId} is null and ${table.workflowId} is null`),
    uniqueIndex('generation_profiles_account_project_uidx')
      .on(table.accountId, table.projectId)
      .where(sql`${table.projectId} is not null`),
    uniqueIndex('generation_profiles_account_workflow_uidx')
      .on(table.accountId, table.workflowId)
      .where(sql`${table.workflowId} is not null`),
  ],
)

export const styleProfiles = pgTable(
  'style_profiles',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    // Same polymorphic scope rule as story_assets: one style per
    // project or standalone workflow, validated in the service layer.
    scopeType: text('scope_type').$type<AssetScopeType>().notNull(),
    scopeId: text('scope_id').notNull(),
    version: integer('version').notNull().default(1),
    summary: text('summary').notNull(),
    imageProfile: jsonb('image_profile').$type<StylePromptProfile>().notNull(),
    videoProfile: jsonb('video_profile').$type<StylePromptProfile>().notNull(),
    referenceNotes: jsonb('reference_notes').$type<string[]>().notNull().default([]),
    sourceText: text('source_text'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('style_profiles_account_scope_uidx').on(table.accountId, table.scopeType, table.scopeId),
    index('style_profiles_account_idx').on(table.accountId, table.updatedAt),
  ],
)

/** Immutable per-save style snapshots, including manual and selected-text edits. */
export const styleProfileRevisions = pgTable('style_profile_revisions', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  scopeType: text('scope_type').$type<AssetScopeType>().notNull(),
  scopeId: text('scope_id').notNull(),
  version: integer('version').notNull(),
  payload: jsonb('payload').$type<import('@mina/contracts/modules/agent/style-profile').StyleRevision>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex('style_revisions_scope_version_uidx').on(table.accountId, table.scopeType, table.scopeId, table.version)])

/** One independently editable import unit in the series script stage. */
export const scriptBatches = pgTable(
  'script_batches',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    batchIndex: integer('batch_index').notNull(),
    label: text('label').notNull(),
    status: text('status').$type<ScriptBatchStatus>().notNull().default('draft'),
    summary: jsonb('summary').$type<ScriptBatchSummary>(),
    analysisVersion: integer('analysis_version'),
    startEpisodeNumber: integer('start_episode_number').notNull(),
    endEpisodeNumber: integer('end_episode_number'),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    outline: jsonb('outline').$type<ScriptBatchOutlineEntry[]>().notNull().default([]),
    importSource: text('import_source').$type<'script_workbench'>(),
    importNote: text('import_note'),
    importSnapshot: jsonb('import_snapshot').$type<import('@mina/contracts/modules/series/script-batch').ScriptImportSnapshot>(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_batches_project_index_uidx')
      .on(table.projectId, table.batchIndex)
      .where(sql`${table.deletedAt} is null`),
    index('script_batches_account_project_idx')
      .on(table.accountId, table.projectId, table.deletedAt, table.batchIndex),
  ],
)

export const studioOperations = pgTable('studio_operations', {
  id: text('id').primaryKey(), accountId: text('account_id').notNull().references(() => accounts.id),
  projectId: text('project_id').notNull().references(() => projects.id),
  state: text('state').notNull(), revision: integer('revision').notNull(),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  payload: jsonb('payload').$type<StudioOperationRecord>().notNull(),
  ...timestamps(),
}, table => [index('studio_operations_project_idx').on(table.accountId, table.projectId, table.createdAt),
  index('studio_operations_pending_idx').on(table.state, table.leaseUntil, table.updatedAt)])

export const episodes = pgTable(
  'episodes',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    scriptBatchId: text('script_batch_id').references(() => scriptBatches.id),
    episodeNumber: integer('episode_number').notNull(),
    title: text('title').notNull(),
    synopsis: text('synopsis'),
    durationTargetSeconds: integer('duration_target_seconds'),
    // One canvas per episode. The canvas row is a normal project member
    // workflow; the server creates it empty and never writes content.
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflows.id),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('episodes_project_number_uidx')
      .on(table.projectId, table.episodeNumber)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('episodes_workflow_uidx').on(table.workflowId),
    index('episodes_account_project_idx').on(table.accountId, table.projectId, table.deletedAt, table.episodeNumber),
  ],
)

/** Immutable observations, shared by review and editing without repeating model input. */
export const mediaViewings = pgTable('media_viewings', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  mediaObjectId: text('media_object_id').notNull().references(() => mediaObjects.id, { onDelete: 'cascade' }),
  rangeFromMs: integer('range_from_ms').notNull(), rangeToMs: integer('range_to_ms').notNull(),
  method: text('method').$type<'video' | 'frames'>().notNull(),
  density: text('density').notNull(), model: text('model').notNull(),
  result: jsonb('result').$type<import('@mina/contracts/modules/production/edit-protocol').MediaObservation>().notNull(),
  metadata: jsonb('metadata').$type<{ tokens?: number; bytes?: number; elapsedMs?: number; fallbackReason?: string }>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('media_viewings_cache_uidx').on(table.accountId, table.mediaObjectId, table.rangeFromMs, table.rangeToMs, table.method, table.density, table.model),
  index('media_viewings_media_idx').on(table.mediaObjectId),
])

/** Durable, small media work queue. Workers hold leases rather than database connections. */
export const mediaProcessingJobs = pgTable('media_processing_jobs', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  mediaObjectId: text('media_object_id').references(() => mediaObjects.id, { onDelete: 'cascade' }),
  key: text('key').notNull(), kind: text('kind').notNull(),
  status: text('status').notNull().default('queued'),
  userId: text('user_id'), workflowId: text('workflow_id'),
  attempt: integer('attempt').notNull().default(0),
  leaseToken: text('lease_token'), leaseUntil: timestamp('lease_until', { withTimezone: true }),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  error: text('error'), metadata: jsonb('metadata').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex('media_processing_jobs_key_uidx').on(table.key), index('media_processing_jobs_queue_idx').on(table.kind, table.status, table.availableAt)])

export const storyDocuments = pgTable(
  'story_documents',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    // Same polymorphic scope rule as story_assets / style_profiles:
    // validated in the service layer, soft-deleted with the scope owner.
    scopeType: text('scope_type').$type<AssetScopeType>().notNull(),
    scopeId: text('scope_id').notNull(),
    docType: text('doc_type').$type<StoryDocumentType>().notNull(),
    scriptBatchId: text('script_batch_id').references(() => scriptBatches.id),
    episodeId: text('episode_id').references(() => episodes.id),
    title: text('title').notNull(),
    format: text('format').$type<StoryDocumentFormat>().notNull(),
    content: text('content').notNull(),
    version: integer('version').notNull().default(1),
    actorType: text('actor_type').$type<StoryDocumentActorType>().notNull().default('system'),
    changeKind: text('change_kind').$type<StoryDocumentChangeKind>().notNull().default('created'),
    contentHash: text('content_hash'),
    baseVersion: integer('base_version'),
    sourceRunId: text('source_run_id'),
    authoredAt: timestamp('authored_at', { withTimezone: true }).notNull().defaultNow(),
    lastEditedByUserId: text('last_edited_by_user_id').references(() => users.id),
    selectionStart: integer('selection_start'),
    selectionEnd: integer('selection_end'),
    selectionTextHash: text('selection_text_hash'),
    causeDocumentId: text('cause_document_id'),
    causeVersion: integer('cause_version'),
    // The version the user signed off on; a later edit leaves it
    // behind so the workbench can flag drift.
    finalizedVersion: integer('finalized_version'),
    sourceThreadId: text('source_thread_id'),
    sourceMessageId: text('source_message_id'),
    // Which chain wrote the current version; null for hand edits. The
    // breakdown re-run protection reads this to detect refined scripts.
    sourceChainKey: text('source_chain_key').$type<ChainKey>(),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    // One current document per (scope, docType, episode slot); NULL
    // episode ids are distinct in Postgres so the master slot gets its
    // own partial unique index.
    uniqueIndex('story_documents_scope_doc_episode_uidx')
      .on(table.scopeType, table.scopeId, table.docType, table.episodeId)
      .where(sql`${table.deletedAt} is null and ${table.episodeId} is not null`),
    uniqueIndex('story_documents_scope_doc_batch_uidx')
      .on(table.scopeType, table.scopeId, table.docType, table.scriptBatchId)
      .where(sql`${table.deletedAt} is null and ${table.scriptBatchId} is not null`),
    uniqueIndex('story_documents_scope_doc_uidx')
      .on(table.scopeType, table.scopeId, table.docType)
      .where(sql`${table.deletedAt} is null and ${table.episodeId} is null and ${table.scriptBatchId} is null`),
    index('story_documents_account_scope_idx')
      .on(table.accountId, table.scopeType, table.scopeId, table.deletedAt, table.docType),
    index('story_documents_episode_idx').on(table.episodeId),
    index('story_documents_script_batch_idx').on(table.scriptBatchId),
  ],
)

export const storyDocumentRevisions = pgTable(
  'story_document_revisions',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => storyDocuments.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    version: integer('version').notNull(),
    content: text('content').notNull(),
    actorType: text('actor_type').$type<StoryDocumentActorType>().notNull().default('system'),
    changeKind: text('change_kind').$type<StoryDocumentChangeKind>().notNull().default('created'),
    contentHash: text('content_hash'),
    parentVersion: integer('parent_version'),
    baseVersion: integer('base_version'),
    sourceRunId: text('source_run_id'),
    authoredAt: timestamp('authored_at', { withTimezone: true }).notNull().defaultNow(),
    authoredByUserId: text('authored_by_user_id').references(() => users.id),
    selectionStart: integer('selection_start'),
    selectionEnd: integer('selection_end'),
    selectionTextHash: text('selection_text_hash'),
    causeDocumentId: text('cause_document_id'),
    causeVersion: integer('cause_version'),
    sourceThreadId: text('source_thread_id'),
    sourceMessageId: text('source_message_id'),
    sourceChainKey: text('source_chain_key').$type<ChainKey>(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('story_document_revisions_doc_version_uidx').on(table.documentId, table.version),
  ],
)

export const storyDocumentProposals = pgTable(
  'story_document_proposals',
  {
    id: text('id').primaryKey(),
    documentId: text('document_id')
      .notNull()
      .references(() => storyDocuments.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    baseVersion: integer('base_version').notNull(),
    baseContentHash: text('base_content_hash'),
    proposedContent: text('proposed_content').notNull(),
    status: text('status').$type<StoryDocumentProposalStatus>().notNull().default('pending'),
    decisions: jsonb('decisions').$type<Record<string, StoryDocumentProposalDecision>>().notNull().default({}),
    sourceThreadId: text('source_thread_id'),
    sourceMessageId: text('source_message_id'),
    sourceRunId: text('source_run_id'),
    sourceChainKey: text('source_chain_key').$type<ChainKey>(),
    batchMetadata: jsonb('batch_metadata').$type<{
      outline?: ScriptBatchOutlineEntry[]
      summary?: ScriptBatchSummary
    }>(),
    selectionStart: integer('selection_start'),
    selectionEnd: integer('selection_end'),
    selectionVersion: integer('selection_version'),
    appliedVersion: integer('applied_version'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('story_document_proposals_message_uidx')
      .on(table.sourceMessageId)
      .where(sql`${table.sourceMessageId} is not null`),
    index('story_document_proposals_doc_status_idx')
      .on(table.documentId, table.status, table.createdAt),
  ],
)

export const episodeAssets = pgTable(
  'episode_assets',
  {
    episodeId: text('episode_id')
      .notNull()
      .references(() => episodes.id),
    storyAssetId: text('story_asset_id')
      .notNull()
      .references(() => storyAssets.id),
    usages: jsonb('usages').$type<EpisodeAssetUsage[]>(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    source: text('source').$type<EpisodeAssetSource>().notNull(),
    ...timestamps(),
  },
  (table) => [
    primaryKey({ columns: [table.episodeId, table.storyAssetId] }),
    index('episode_assets_asset_idx').on(table.storyAssetId),
  ],
)

export const agentPromptPackages = pgTable(
  'agent_prompt_packages',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    isSystem: boolean('is_system'),
    isActive: boolean('is_active').notNull().default(false),
    /** A market shell: no modules of its own, resolved through the listing (docs/design/creative-market). */
    marketListingId: text('market_listing_id'),
    /** The licence a shell stands for; null on a trial shell. */
    marketPurchaseId: text('market_purchase_id'),
    marketTrial: boolean('market_trial').notNull().default(false),
    /** Copied from a public market package; recorded for reviewers, never a block. */
    originListingId: text('origin_listing_id'),
    originVersionId: text('origin_version_id'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('agent_prompt_packages_account_idx').on(table.accountId, table.updatedAt),
    uniqueIndex('agent_prompt_packages_account_purchase_uidx').on(table.accountId, table.marketPurchaseId).where(sql`${table.marketPurchaseId} is not null and ${table.deletedAt} is null`),
    index('agent_prompt_packages_market_listing_idx').on(table.marketListingId).where(sql`${table.marketListingId} is not null`),
    uniqueIndex('agent_prompt_packages_account_active_uidx')
      .on(table.accountId)
      .where(sql`${table.isActive} = true and ${table.deletedAt} is null`),
  ],
)

export const agentPromptModules = pgTable(
  'agent_prompt_modules',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    packageId: text('package_id')
      .notNull()
      .references(() => agentPromptPackages.id),
    chainKey: text('chain_key').$type<ChainKey>().notNull(),
    locale: text('locale').$type<MinaLocale>().notNull().default('en'),
    name: text('name').notNull(),
    content: text('content').notNull(),
    isEnabled: boolean('is_enabled').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('agent_prompt_modules_package_chain_locale_idx').on(table.accountId, table.packageId, table.chainKey, table.locale, table.sortOrder),
  ],
)

export const agentContextSettings = pgTable(
  'agent_context_settings',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    defaults: jsonb('defaults').$type<AgentDefaultContextSettings>().notNull(),
    chainOverrides: jsonb('chain_overrides').$type<AgentChainContextOverride[]>().notNull().default([]),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('agent_context_settings_account_uidx').on(table.accountId),
  ],
)

export const projectWorkflows = pgTable(
  'project_workflows',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflows.id),
    sortOrder: integer('sort_order').notNull().default(0),
    ...timestamps(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.workflowId] }),
    uniqueIndex('project_workflows_workflow_uidx').on(table.workflowId),
    index('project_workflows_project_sort_idx').on(table.projectId, table.sortOrder),
  ],
)

export const projectCollaborators = pgTable(
  'project_collaborators',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role').$type<CollaborationGrantRole>().notNull(),
    invitedByUserId: text('invited_by_user_id').references(() => users.id),
    ...timestamps(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.userId] }),
    index('project_collaborators_user_idx').on(table.userId),
  ],
)

export const workflowCollaborators = pgTable(
  'workflow_collaborators',
  {
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflows.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role').$type<CollaborationGrantRole>().notNull(),
    invitedByUserId: text('invited_by_user_id').references(() => users.id),
    ...timestamps(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowId, table.userId] }),
    index('workflow_collaborators_user_idx').on(table.userId),
  ],
)

export const collaborationInvites = pgTable(
  'collaboration_invites',
  {
    id: text('id').primaryKey(),
    resourceType: text('resource_type').$type<CollaborationResourceType>().notNull(),
    resourceId: text('resource_id').notNull(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    role: text('role').$type<CollaborationGrantRole>().notNull(),
    tokenHash: text('token_hash').notNull(),
    createdByUserId: text('created_by_user_id')
      .notNull()
      .references(() => users.id),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    maxUses: integer('max_uses'),
    usedCount: integer('used_count').notNull().default(0),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('collaboration_invites_token_hash_uidx').on(table.tokenHash),
    index('collaboration_invites_resource_idx').on(table.resourceType, table.resourceId),
  ],
)

export const chatThreads = pgTable(
  'chat_threads',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    workflowId: text('workflow_id').references(() => workflows.id),
    nodeId: text('node_id'),
    // Project-level threads (series script stage). At most one of
    // workflow_id / project_id is set; both null is a plain thread.
    projectId: text('project_id').references(() => projects.id),
    // Workbench/stage marker; null for ordinary canvas chat threads.
    // Local document selections use their own purpose so their transcript
    // never leaks into the whole-document stage conversation.
    purpose: text('purpose').$type<ChatThreadPurpose>(),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    title: text('title'),
    /** The language model this conversation runs on (official id); null follows the account's default. */
    model: text('model'),
    status: text('status').$type<ChatThreadStatus>().notNull().default('active'),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
    /** A market trial conversation: no canvas, no media, removed after the trial retention. */
    marketTrialListingId: text('market_trial_listing_id'),
    ...timestamps(),
  },
  (table) => [
    index('chat_threads_market_trial_idx').on(table.marketTrialListingId, table.createdAt).where(sql`${table.marketTrialListingId} is not null`),
    index('chat_threads_account_status_updated_idx').on(table.accountId, table.status, table.updatedAt, table.id),
    index('chat_threads_account_workflow_status_updated_idx').on(table.accountId, table.workflowId, table.status, table.updatedAt, table.id),
    index('chat_threads_account_workflow_node_status_updated_idx').on(table.accountId, table.workflowId, table.nodeId, table.status, table.updatedAt, table.id),
    index('chat_threads_account_project_status_updated_idx').on(table.accountId, table.projectId, table.status, table.updatedAt, table.id),
    index('chat_threads_free_chat_recent_idx').on(table.accountId, table.status, table.lastMessageAt, table.id).where(sql`${table.purpose} = 'free_chat'`),
  ],
)

export const chatMessages = pgTable(
  'chat_messages',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id')
      .notNull()
      .references(() => chatThreads.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    role: text('role').$type<ChatMessageRole>().notNull(),
    status: text('status').$type<ChatMessageStatus>().notNull().default('sent'),
    orderIndex: integer('order_index').notNull(),
    clientMessageId: text('client_message_id'),
    /** Free chat: the lane (context window) this message belongs to. */
    laneId: text('lane_id'),
    /** Plain-text head of the message, for outlines and lists without reading parts. */
    preview: text('preview'),
    /** Estimated tokens of the message as a model sees it; replies store real output usage. */
    tokenEstimate: integer('token_estimate').notNull().default(0),
    /** Number of versions (regenerate / edit) and the one `chat_message_parts` currently holds. */
    versionCount: integer('version_count').notNull().default(1),
    selectedVersion: integer('selected_version').notNull().default(1),
    /** Assistant messages: the user version the current answer replies to. */
    pairedUserVersion: integer('paired_user_version'),
    ...timestamps(),
  },
  (table) => [
    index('chat_messages_lane_order_idx').on(table.threadId, table.laneId, table.orderIndex).where(sql`${table.laneId} is not null`),
    index('chat_messages_thread_created_idx').on(table.threadId, table.createdAt, table.id),
    index('chat_messages_thread_order_idx').on(table.threadId, table.orderIndex),
    uniqueIndex('chat_messages_thread_order_uidx').on(table.threadId, table.orderIndex),
    uniqueIndex('chat_messages_thread_client_uidx')
      .on(table.threadId, table.clientMessageId)
      .where(sql`${table.clientMessageId} is not null`),
  ],
)

export const chatMessageParts = pgTable(
  'chat_message_parts',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    type: text('type').$type<ChatMessagePart['type']>().notNull(),
    orderIndex: integer('order_index').notNull(),
    content: jsonb('content').$type<ChatMessagePart>().notNull(),
  },
  (table) => [
    index('chat_message_parts_message_order_idx').on(table.messageId, table.orderIndex),
    uniqueIndex('chat_message_parts_message_order_uidx').on(table.messageId, table.orderIndex),
  ],
)

/** Versions of a message that are not (or no longer) its current one; the current version lives in parts. */
export const chatMessageVersions = pgTable(
  'chat_message_versions',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    parts: jsonb('parts').$type<ChatMessagePart[]>().notNull(),
    status: text('status').$type<ChatMessageStatus>().notNull(),
    pairedUserVersion: integer('paired_user_version'),
    model: text('model'),
    runId: text('run_id'),
    tokenEstimate: integer('token_estimate').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.messageId, table.version] })],
)

export const chatMessageAttachments = pgTable(
  'chat_message_attachments',
  {
    id: text('id').primaryKey(),
    messageId: text('message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    partId: text('part_id').references(() => chatMessageParts.id, { onDelete: 'cascade' }),
    mediaObjectId: text('media_object_id')
      .notNull()
      .references(() => mediaObjects.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('chat_message_attachments_message_idx').on(table.messageId),
    index('chat_message_attachments_media_idx').on(table.mediaObjectId),
  ],
)

export const chatAssistantRuns = pgTable(
  'chat_assistant_runs',
  {
    id: text('id').primaryKey(),
    threadId: text('thread_id')
      .notNull()
      .references(() => chatThreads.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    userMessageId: text('user_message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    assistantMessageId: text('assistant_message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    chainKey: text('chain_key').$type<ChainKey>(),
    // Durable so retries and scheduler recovery keep the same document
    // landing target and typed run intent.
    documentTarget: jsonb('document_target').$type<DocumentTarget>(),
    formTarget: jsonb('form_target').$type<NodeFormSnapshot>(),
    /** An agent's context for this run: the person's words and the brief (docs/design/agent-plaza/34). */
    callerContext: jsonb('caller_context').$type<ChainCallerContext>(),
    budgetDelegation: jsonb('budget_delegation').$type<import('../lib/ai/model-call-budget').ModelDelegation>(),
    generatedResponse: jsonb('generated_response').$type<ChatGeneratedResponse>(),
    runIntent: jsonb('run_intent').$type<RunIntent>(),
    locale: text('locale').$type<MinaLocale>(),
    credentialSource: text('credential_source').$type<CredentialSource>().notNull().default('system'),
    credentialVersionId: text('credential_version_id'),
    /** This run's model when it differs from the conversation's (retry with another model, compression). */
    model: text('model'),
    status: text('status').$type<ChatAssistantRunStatus>().notNull(),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    deadlineAt: timestamp('deadline_at', { withTimezone: true }),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    errorCode: text('error_code'),
    errorMessageKey: text('error_message_key'),
    errorParams: jsonb('error_params').$type<Record<string, string | number | boolean>>(),
    errorDebugMessage: text('error_debug_message'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('chat_assistant_runs_thread_status_idx').on(table.threadId, table.status, table.createdAt),
    index('chat_assistant_runs_retry_idx').on(table.status, table.nextRetryAt),
    index('chat_assistant_runs_user_idx').on(table.userId),
    index('chat_assistant_runs_user_message_idx').on(table.userMessageId),
    index('chat_assistant_runs_assistant_message_idx').on(table.assistantMessageId),
    uniqueIndex('chat_assistant_runs_thread_running_uidx')
      .on(table.threadId)
      .where(sql`${table.status} = 'running'`),
    index('chat_assistant_runs_account_running_idx')
      .on(table.accountId, table.chainKey)
      .where(sql`${table.status} = 'running'`),
    foreignKey({
      columns: [table.credentialVersionId, table.accountId],
      foreignColumns: [aiProviderCredentialVersions.id, aiProviderCredentialVersions.accountId],
      name: 'chat_assistant_runs_credential_version_owner_fk',
    }),
    check(
      'chat_assistant_runs_credential_binding_check',
      sql`${table.credentialSource} = 'user' or ${table.credentialVersionId} is null`,
    ),
  ],
)

export const chatRunSteps = pgTable(
  'chat_run_steps',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => chatAssistantRuns.id, { onDelete: 'cascade' }),
    threadId: text('thread_id')
      .notNull()
      .references(() => chatThreads.id, { onDelete: 'cascade' }),
    messageId: text('message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    stepId: text('step_id').notNull(),
    kind: text('kind').$type<ChatRunStepKind>().notNull(),
    state: text('state').$type<ChatRunStepState>().notNull(),
    sequence: integer('sequence').notNull(),
    lastEventSequence: integer('last_event_sequence').notNull(),
    preview: text('preview'),
    data: jsonb('data').$type<ChatRunStepData>(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('chat_run_steps_message_sequence_idx').on(table.messageId, table.sequence),
    index('chat_run_steps_run_sequence_idx').on(table.runId, table.sequence),
    uniqueIndex('chat_run_steps_run_step_uidx').on(table.runId, table.stepId),
  ],
)

export const agentPlans = pgTable(
  'agent_plans',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    projectId: text('project_id').references(() => projects.id),
    workflowId: text('workflow_id').references(() => workflows.id),
    threadId: text('thread_id').references(() => chatThreads.id),
    assistantMessageId: text('assistant_message_id').references(() => chatMessages.id),
    assistantRunId: text('assistant_run_id').references(() => chatAssistantRuns.id),
    chainKey: text('chain_key').$type<ChainKey>().notNull(),
    status: text('status').$type<AgentPlanStatus>().notNull(),
    sourceText: text('source_text').notNull(),
    planGraph: jsonb('plan_graph').$type<PlanGraph>(),
    errorCode: text('error_code'),
    errorMessageKey: text('error_message_key'),
    errorParams: jsonb('error_params').$type<Record<string, string | number | boolean>>(),
    errorDebugMessage: text('error_debug_message'),
    ...timestamps(),
  },
  (table) => [
    index('agent_plans_account_created_idx').on(table.accountId, table.createdAt),
    index('agent_plans_thread_idx').on(table.threadId, table.createdAt),
    index('agent_plans_workflow_idx').on(table.workflowId, table.createdAt),
    uniqueIndex('agent_plans_assistant_run_uidx')
      .on(table.assistantRunId)
      .where(sql`${table.assistantRunId} is not null`),
  ],
)

export const agentPlanItems = pgTable(
  'agent_plan_items',
  {
    id: text('id').primaryKey(),
    planId: text('plan_id')
      .notNull()
      .references(() => agentPlans.id, { onDelete: 'cascade' }),
    itemIndex: integer('item_index').notNull(),
    title: text('title').notNull(),
    status: text('status').$type<PlanItemStatus>().notNull(),
    sourceText: text('source_text').notNull(),
    generatedText: text('generated_text'),
    durationSeconds: integer('duration_seconds'),
    compileReport: jsonb('compile_report').$type<CompileReport>(),
    errorCode: text('error_code'),
    errorDebugMessage: text('error_debug_message'),
    ...timestamps(),
  },
  (table) => [
    index('agent_plan_items_plan_idx').on(table.planId, table.itemIndex),
    uniqueIndex('agent_plan_items_plan_index_uidx').on(table.planId, table.itemIndex),
  ],
)

/**
 * Full debug trace of every model call an assistant run makes:
 * request (system + serialized messages), response text, token usage
 * and timing. Column naming follows the OpenTelemetry GenAI semantic
 * conventions (gen_ai.usage.input_tokens / output_tokens).
 */
/** Renewable admission leases shared by all API workers and both writing workbenches. */
export const modelProviderLeases = pgTable('model_provider_leases', {
  id: text('id').primaryKey(),
  channelKey: text('channel_key').notNull(),
  state: text('state').$type<'queued' | 'running'>().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('model_provider_leases_channel_idx').on(table.channelKey, table.state, table.createdAt),
  index('model_provider_leases_expiry_idx').on(table.expiresAt)])

export const agentLlmCalls = pgTable(
  'agent_llm_calls',
  {
    id: text('id').primaryKey(),
    runId: text('run_id')
      .notNull()
      .references(() => chatAssistantRuns.id, { onDelete: 'cascade' }),
    threadId: text('thread_id')
      .notNull()
      .references(() => chatThreads.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    messageId: text('message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    chainKey: text('chain_key').$type<ChainKey>(),
    stepId: text('step_id').notNull(),
    purpose: text('purpose').$type<LlmCallPurpose>().notNull(),
    attempt: integer('attempt').notNull().default(1),
    credentialSource: text('credential_source').$type<CredentialSource>().notNull().default('system'),
    credentialVersionId: text('credential_version_id'),
    providerName: text('provider_name').notNull().default('mina-ai'),
    modelId: text('model_id'),
    promptSource: text('prompt_source').$type<PromptSource>().notNull().default('system'),
    visibility: text('visibility').$type<'user' | 'platform_restricted'>().notNull().default('platform_restricted'),
    knowledgeContextSnapshotId: text('knowledge_context_snapshot_id').references(() => knowledgeContextSnapshots.id, { onDelete: 'set null' }),
    requestSystem: text('request_system').notNull(),
    requestMessages: jsonb('request_messages').$type<LlmTraceMessage[]>().notNull(),
    responseText: text('response_text').notNull(),
    requestDetailsExpiredAt: timestamp('request_details_expired_at', { withTimezone: true }),
    diagnosticDetailsExpiredAt: timestamp('diagnostic_details_expired_at', { withTimezone: true }),
    finishReason: text('finish_reason'),
    diagnostics: jsonb('diagnostics').$type<ModelCallDiagnostics>(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    totalTokens: integer('total_tokens'),
    durationMs: integer('duration_ms').notNull(),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    index('agent_llm_calls_run_idx').on(table.runId, table.startedAt),
    index('agent_llm_calls_started_account_idx').on(table.startedAt, table.accountId),
    check('agent_llm_calls_visibility_check', sql`${table.visibility} in ('user', 'platform_restricted') and (${table.knowledgeContextSnapshotId} is null or ${table.visibility} = 'platform_restricted')`),
    index('agent_llm_calls_account_thread_message_idx').on(table.accountId, table.threadId, table.messageId, table.startedAt),
    index('agent_llm_calls_thread_idx').on(table.threadId, table.startedAt),
    index('agent_llm_calls_retention_idx').on(table.startedAt, table.id).where(sql`${table.requestDetailsExpiredAt} is null and ${table.finishReason} is not null and ${table.finishReason} <> 'pending'`),
    index('agent_llm_calls_diagnostic_retention_idx').on(table.startedAt, table.id).where(sql`${table.diagnosticDetailsExpiredAt} is null and ${table.diagnostics} is not null and ${table.finishReason} is not null and ${table.finishReason} <> 'pending'`),
    foreignKey({
      columns: [table.credentialVersionId, table.accountId],
      foreignColumns: [aiProviderCredentialVersions.id, aiProviderCredentialVersions.accountId],
      name: 'agent_llm_calls_credential_version_owner_fk',
    }),
    check(
      'agent_llm_calls_credential_binding_check',
      sql`${table.credentialSource} = 'user' or ${table.credentialVersionId} is null`,
    ),
  ],
)

/** Large request/response bodies live outside the hot call ledger. The ledger
 * remains authoritative for usage, classification and settlement. */
export const agentLlmCallPayloads = pgTable('agent_llm_call_payloads', {
  callId: text('call_id').primaryKey().references(() => agentLlmCalls.id, { onDelete: 'cascade' }),
  requestSystem: text('request_system').notNull(),
  requestMessages: jsonb('request_messages').$type<LlmTraceMessage[]>().notNull(),
  responseText: text('response_text').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('agent_llm_payloads_created_idx').on(table.createdAt, table.callId)])

/** Durable assistant output kept after request diagnostics expire. */
export const agentLlmCallResults = pgTable('agent_llm_call_results', {
  callId: text('call_id').primaryKey().references(() => agentLlmCalls.id, { onDelete: 'cascade' }),
  responseText: text('response_text').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('agent_llm_results_created_idx').on(table.createdAt, table.callId)])

/** A free chat prompt pack (docs/design/free-chat); market columns mirror agent_prompt_packages. */
export const freeChatPacks = pgTable('free_chat_packs', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  isDefault: boolean('is_default').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  marketListingId: text('market_listing_id'),
  marketPurchaseId: text('market_purchase_id'),
  marketTrial: boolean('market_trial').notNull().default(false),
  originListingId: text('origin_listing_id'),
  originVersionId: text('origin_version_id'),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  index('free_chat_packs_account_order_idx').on(table.accountId, table.sortOrder).where(sql`${table.deletedAt} is null`),
  uniqueIndex('free_chat_packs_account_default_uidx').on(table.accountId).where(sql`${table.isDefault} and ${table.deletedAt} is null`),
])

export const freeChatPresets = pgTable('free_chat_presets', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  packId: text('pack_id').notNull().references(() => freeChatPacks.id),
  name: text('name').notNull(),
  summary: text('summary').notNull().default(''),
  systemPrompt: text('system_prompt').notNull().default(''),
  revision: integer('revision').notNull().default(1),
  sortOrder: integer('sort_order').notNull().default(0),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  index('free_chat_presets_pack_order_idx').on(table.accountId, table.packId, table.sortOrder).where(sql`${table.deletedAt} is null`),
])

/** Immutable: lanes point here, so editing a preset never rewrites a running lane. */
export const freeChatPresetRevisions = pgTable('free_chat_preset_revisions', {
  presetId: text('preset_id').notNull().references(() => freeChatPresets.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  name: text('name').notNull(),
  systemPrompt: text('system_prompt').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.presetId, table.revision] })])

/** A named folder of free chat conversations (docs/design/free-chat/01 §8); it holds nothing else. */
export const freeChatProjects = pgTable('free_chat_projects', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  name: text('name').notNull(),
  ...timestamps(),
}, table => [
  index('free_chat_projects_account_recent_idx').on(table.accountId, table.updatedAt),
])

/** One per free chat conversation (a chat thread with purpose 'free_chat'). */
export const freeChatConversations = pgTable('free_chat_conversations', {
  threadId: text('thread_id').primaryKey().references(() => chatThreads.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull().references(() => accounts.id),
  systemPackId: text('system_pack_id'),
  packId: text('pack_id').references(() => freeChatPacks.id, { onDelete: 'set null' }),
  activeLaneId: text('active_lane_id').notNull(),
  laneCount: integer('lane_count').notNull().default(1),
  outputCount: integer('output_count').notNull().default(0),
  pinnedAt: timestamp('pinned_at', { withTimezone: true }),
  lastReadAt: timestamp('last_read_at', { withTimezone: true }),
  autoCompaction: jsonb('auto_compaction').$type<AutoCompaction>(),
  // Deleting a project leaves its conversations, out of any project.
  projectId: text('project_id').references(() => freeChatProjects.id, { onDelete: 'set null' }),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  index('free_chat_conversations_project_idx').on(table.projectId).where(sql`${table.projectId} is not null`),
  index('free_chat_conversations_pinned_idx').on(table.accountId, table.pinnedAt).where(sql`${table.pinnedAt} is not null and ${table.deletedAt} is null`),
  index('free_chat_conversations_deleted_idx').on(table.deletedAt).where(sql`${table.deletedAt} is not null`),
])

export const freeChatLanes = pgTable('free_chat_lanes', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  threadId: text('thread_id').notNull().references(() => chatThreads.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull(),
  name: text('name').notNull(),
  // No FK: a soft-deleted preset keeps its revisions for the lanes running them.
  presetId: text('preset_id'),
  presetRevision: integer('preset_revision'),
  systemPreset: jsonb('system_preset').$type<{ presetId: string; revision: number; name: string; systemPrompt: string }>(),
  carry: jsonb('carry').$type<LaneCarry>().notNull(),
  compress: jsonb('compress').$type<CarryCompression>(),
  seed: jsonb('seed').$type<SeedRange[]>().notNull().default([]),
  seedTokenEstimate: integer('seed_token_estimate').notNull().default(0),
  status: text('status').$type<LaneStatus>().notNull().default('ready'),
  /** Frozen ranges handed to the compactor when the lane carries an AI summary. */
  compressSource: jsonb('compress_source').$type<SeedRange[]>(),
  autoCompaction: jsonb('auto_compaction').$type<AutoCompaction>(),
  createdFromMessageId: text('created_from_message_id'),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  uniqueIndex('free_chat_lanes_thread_ordinal_uidx').on(table.threadId, table.ordinal),
  check('free_chat_lanes_preset_pair_check', sql`(${table.presetId} is null) = (${table.presetRevision} is null)`),
])

/** Frozen reference blocks of a lane: another preset's turns as a transcript, or an AI summary. */
export const freeChatLaneReferences = pgTable('free_chat_lane_references', {
  laneId: text('lane_id').notNull().references(() => freeChatLanes.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  kind: text('kind').$type<'transcript' | 'summary'>().notNull(),
  sourceLaneId: text('source_lane_id'),
  sourceLabel: text('source_label').notNull(),
  summaryMessageId: text('summary_message_id'),
  content: text('content').notNull(),
  contentMode: text('content_mode').$type<ReferenceContent>().notNull().default('both'),
  turnCount: integer('turn_count').notNull(),
  omittedTurns: integer('omitted_turns').notNull().default(0),
  sourceUserOrders: jsonb('source_user_orders').$type<number[]>().notNull(),
  tokenEstimate: integer('token_estimate').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.laneId, table.position] })])

/** Rolling compaction checkpoints of one lane; the newest active row is the one in use. */
export const freeChatLaneCompactions = pgTable('free_chat_lane_compactions', {
  laneId: text('lane_id').notNull().references(() => freeChatLanes.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  upToOrder: integer('up_to_order').notNull(),
  foldedTurns: integer('folded_turns').notNull(),
  summary: text('summary').notNull(),
  tokenEstimate: integer('token_estimate').notNull(),
  trigger: text('trigger').$type<CompactionTrigger>().notNull(),
  model: text('model'),
  runId: text('run_id'),
  status: text('status').$type<'active' | 'reverted'>().notNull().default('active'),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.laneId, table.seq] })])

export const freeChatOutputs = pgTable('free_chat_outputs', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  threadId: text('thread_id').notNull().references(() => chatThreads.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  content: text('content').notNull(),
  revision: integer('revision').notNull().default(1),
  charCount: integer('char_count').notNull(),
  sourceLaneId: text('source_lane_id'),
  sourceMessageId: text('source_message_id').references(() => chatMessages.id, { onDelete: 'set null' }),
  sourceVersion: integer('source_version'),
  sourceExcerpt: jsonb('source_excerpt').$type<{ start: number; end: number }>(),
  // A copy taken in when another conversation's output was referenced; no foreign key, the origin may be purged.
  originOutputId: text('origin_output_id'),
  originThreadId: text('origin_thread_id'),
  originRevision: integer('origin_revision'),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  index('free_chat_outputs_thread_idx').on(table.threadId, table.createdAt).where(sql`${table.deletedAt} is null`),
  uniqueIndex('free_chat_outputs_thread_name_uidx').on(table.threadId, sql`lower(${table.name})`).where(sql`${table.deletedAt} is null`),
  uniqueIndex('free_chat_outputs_thread_origin_uidx').on(table.threadId, table.originOutputId).where(sql`${table.originOutputId} is not null and ${table.deletedAt} is null`),
  index('free_chat_outputs_account_recent_idx').on(table.accountId, table.updatedAt).where(sql`${table.deletedAt} is null`),
])

export const freeChatOutputRevisions = pgTable('free_chat_output_revisions', {
  outputId: text('output_id').notNull().references(() => freeChatOutputs.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.outputId, table.revision] })])

/** Account-wide free chat defaults; one row per account, created on first save. */
export const freeChatSettings = pgTable('free_chat_settings', {
  accountId: text('account_id').primaryKey().references(() => accounts.id),
  autoCompaction: jsonb('auto_compaction').$type<AutoCompaction>().notNull(),
  ...timestamps(),
})

/**
 * Compositions: finished clips joined into one video by the platform itself (no provider, no
 * credits). A queued row is claimed with a lease; the result is an ordinary media object.
 */
export const mediaCompositions = pgTable('media_compositions', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  /** What it belongs to, as its creator named it; opaque here. */
  ownerRef: text('owner_ref').notNull(),
  workflowId: text('workflow_id'),
  clientRequestId: text('client_request_id'),
  status: text('status').$type<MediaCompositionStatus>().notNull().default('queued'),
  timeline: jsonb('timeline').$type<CompositionTimeline>().notNull(),
  method: text('method').$type<'copy' | 'encode'>(),
  outputMediaObjectId: text('output_media_object_id'),
  durationMs: integer('duration_ms'),
  attemptCount: integer('attempt_count').notNull().default(0),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  errorCode: text('error_code'),
  errorDebugMessage: text('error_debug_message'),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  index('media_compositions_owner_idx').on(table.accountId, table.ownerRef, table.createdAt),
  index('media_compositions_queue_idx').on(table.status, table.createdAt).where(sql`${table.status} in ('queued', 'running')`),
  uniqueIndex('media_compositions_request_uidx').on(table.accountId, table.clientRequestId).where(sql`${table.clientRequestId} is not null`),
])

/**
 * Reference videos of an episode and what was read from them (docs/design/agent-plaza/11 §3). The
 * breakdown is the artifact; cuts, sheets, clips and per-segment results are its working state, kept
 * so a failed segment can be read again alone and a clip is cut once.
 */
export const episodeReferences = pgTable('episode_references', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  episodeId: text('episode_id').notNull().references(() => episodes.id, { onDelete: 'cascade' }),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  sourceMediaObjectId: text('source_media_object_id').notNull(),
  sourceName: text('source_name').notNull(),
  status: text('status').$type<'analyzing' | 'ready' | 'failed'>().notNull().default('analyzing'),
  method: text('method').$type<'video' | 'frames' | 'mixed'>(),
  model: text('model'),
  probe: jsonb('probe').$type<Record<string, unknown>>(),
  cuts: jsonb('cuts').$type<Array<{ index: number; start: number; end: number; sheetMediaId?: string; soundShare?: number }>>().notNull().default([]),
  overviewSheetIds: jsonb('overview_sheet_ids').$type<string[]>().notNull().default([]),
  segments: jsonb('segments').$type<Record<string, unknown>>().notNull().default({}),
  breakdown: jsonb('breakdown').$type<Record<string, unknown>>(),
  focus: jsonb('focus').$type<string[]>().notNull().default([]),
  castMapping: jsonb('cast_mapping').$type<Array<Record<string, unknown>>>().notNull().default([]),
  allowMediaReference: boolean('allow_media_reference').notNull().default(false),
  clips: jsonb('clips').$type<Record<string, string>>().notNull().default({}),
  version: integer('version').notNull().default(0),
  progress: jsonb('progress').$type<{ done: number; total: number; stage: string }>(),
  analysisRunId: text('analysis_run_id'),
  error: text('error'),
  ...timestamps(),
}, table => [
  index('episode_references_episode_idx').on(table.accountId, table.episodeId, table.createdAt),
])

/**
 * Agent sessions (docs/design/agent-plaza/04). A session is a chat thread of purpose
 * `agent_session` plus this row. Everything a capability pack owns (`workspaces`, artifact
 * kinds, tool arguments) is opaque here.
 */
export const agentSessions = pgTable('agent_sessions', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  userId: text('user_id').notNull().references(() => users.id),
  threadId: text('thread_id').notNull().references(() => chatThreads.id, { onDelete: 'cascade' }),
  agentKey: text('agent_key').notNull(),
  agentVersion: integer('agent_version').notNull().default(1),
  /** The one open delegated objective currently projected onto this session. */
  activeObjectiveId: text('active_objective_id'),
  status: text('status').$type<AgentSessionStatus>().notNull().default('idle'),
  workMode: text('work_mode').$type<AgentWorkMode>().notNull().default('conversation'),
  workStatus: text('work_status').$type<AgentWorkStatus>().notNull().default('idle'),
  workGoal: text('work_goal'),
  workStopReason: text('work_stop_reason'),
  noProgressCount: integer('no_progress_count').notNull().default(0),
  lastProgressAt: timestamp('last_progress_at', { withTimezone: true }),
  lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }).notNull().defaultNow(),
  paused: boolean('paused').notNull().default(false),
  autonomy: text('autonomy').$type<AgentAutonomy>().notNull().default('checkpoint'),
  settings: jsonb('settings').$type<import('@mina/contracts/modules/agent-kernel').AgentSessionSettings>().notNull().default({}),
  /** Tools the person stopped being asked about in this session. */
  granted: jsonb('granted').$type<string[]>().notNull().default([]),
  budgetCredits: numeric('budget_credits', { precision: 16, scale: 6 }),
  spentCredits: numeric('spent_credits', { precision: 16, scale: 6 }).notNull().default('0'),
  reservedCredits: numeric('reserved_credits', { precision: 16, scale: 6 }).notNull().default('0'),
  model: text('model'),
  locale: text('locale').$type<MinaLocale>(),
  /** Per capability pack: its workspace reference and the facts fingerprint last shown to the model. */
  workspaces: jsonb('workspaces').$type<Record<string, { ref: unknown; fingerprint?: string }>>().notNull().default({}),
  brief: jsonb('brief').$type<AgentBrief>().notNull().default({ items: [], assumptions: [] }),
  plan: jsonb('plan').$type<AgentPlanItem[]>().notNull().default([]),
  /** What the person was looking at when they last wrote. */
  focus: jsonb('focus').$type<AgentFocus>(),
  summary: text('summary'),
  summaryThroughSeq: integer('summary_through_seq').notNull().default(0),
  nextSeq: integer('next_seq').notNull().default(1),
  /** Model steps taken since the person last wrote. */
  turnSteps: integer('turn_steps').notNull().default(0),
  /** The reasoning segment running now. */
  permissionRevision: integer('permission_revision').notNull().default(1),
  activeRun: jsonb('active_run').$type<ActiveRunRecord>(),
  pendingUserTurn: jsonb('pending_user_turn').$type<PendingUserTurnRecord>(),
  /** The last segment ended in an error the person has not answered yet. */
  lastRunFailed: boolean('last_run_failed').notNull().default(false),
  /** A notice arrived while a run was active; the run's end schedules the next one. */
  wakePending: boolean('wake_pending').notNull().default(false),
  revision: integer('revision').notNull().default(1),
  /** When the scheduler next verifies this session's background work. */
  checkAt: timestamp('check_at', { withTimezone: true }),
  parentSessionId: text('parent_session_id'),
  lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  uniqueIndex('agent_sessions_thread_uidx').on(table.threadId),
  index('agent_sessions_account_activity_idx').on(table.accountId, table.deletedAt, table.lastActivityAt, table.id),
  index('agent_sessions_check_idx').on(table.checkAt).where(sql`${table.checkAt} is not null and ${table.deletedAt} is null`),
  index('agent_sessions_parent_idx').on(table.parentSessionId).where(sql`${table.parentSessionId} is not null`),
  index('agent_sessions_active_objective_idx').on(table.activeObjectiveId).where(sql`${table.activeObjectiveId} is not null`),
  index('agent_sessions_objective_recovery_idx').on(table.lastActivityAt, table.id).where(sql`${table.workMode} = 'task' and ${table.workStatus} in ('working', 'waiting_jobs', 'waiting_user') and ${table.paused} = false and ${table.activeRun} is null and ${table.pendingUserTurn} is null and ${table.wakePending} = false and ${table.deletedAt} is null`),
  index('agent_sessions_deleted_idx').on(table.deletedAt).where(sql`${table.deletedAt} is not null`),
])

/** The durable delegated objective. Session fields above remain a compatibility projection. */
export const agentObjectives = pgTable('agent_objectives', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull().references(() => accounts.id),
  goal: text('goal').notNull(),
  revision: integer('revision').notNull().default(1),
  status: text('status').$type<'active' | 'waiting' | 'reconciling' | 'paused' | 'blocked' | 'stalled' | 'completed' | 'failed' | 'cancelled'>().notNull().default('active'),
  stopReason: text('stop_reason'),
  stopDetail: jsonb('stop_detail').$type<Record<string, unknown>>(),
  noProgressCount: integer('no_progress_count').notNull().default(0),
  lastProgressAt: timestamp('last_progress_at', { withTimezone: true }),
  lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }).notNull().defaultNow(),
  nextWakeAt: timestamp('next_wake_at', { withTimezone: true }),
  controlRevision: integer('control_revision').notNull().default(1),
  budgetCredits: numeric('budget_credits', { precision: 16, scale: 6 }),
  spentCredits: numeric('spent_credits', { precision: 16, scale: 6 }).notNull().default('0'),
  reservedCredits: numeric('reserved_credits', { precision: 16, scale: 6 }).notNull().default('0'),
  metrics: jsonb('metrics').$type<Record<string, number>>().notNull().default({}),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  uniqueIndex('agent_objectives_session_open_uidx').on(table.sessionId).where(sql`${table.status} in ('active', 'waiting', 'reconciling', 'paused', 'blocked', 'stalled')`),
  index('agent_objectives_wake_idx').on(table.status, table.nextWakeAt).where(sql`${table.nextWakeAt} is not null`),
  index('agent_objectives_account_recent_idx').on(table.accountId, table.updatedAt),
])

/** Model-maintained steps are editable facts, never an execution DAG. */
export const agentObjectiveSteps = pgTable('agent_objective_steps', {
  id: text('id').primaryKey(),
  objectiveId: text('objective_id').notNull().references(() => agentObjectives.id, { onDelete: 'cascade' }),
  stepKey: text('step_key').notNull(),
  title: text('title').notNull(),
  status: text('status').$type<'pending' | 'active' | 'done' | 'skipped'>().notNull().default('pending'),
  artifactRefs: jsonb('artifact_refs').$type<string[]>().notNull().default([]),
  revision: integer('revision').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('agent_objective_steps_key_uidx').on(table.objectiveId, table.stepKey),
  index('agent_objective_steps_objective_idx').on(table.objectiveId, table.updatedAt),
])

/** Per-call cost reservations for the orchestrator model, separate from paid capability jobs. */
export const agentObjectiveModelCalls = pgTable('agent_objective_model_calls', {
  /** A delegated request's trace lives on the child thread, even after the parent has ended. */
  requestThreadId: text('request_thread_id'),
  platformBilled: boolean('platform_billed'),
  parentCallId: text('parent_call_id'),
  runAttempt: integer('run_attempt'),
  logicalStepId: text('logical_step_id'),
  callAttempt: integer('call_attempt'),
  callId: text('call_id').primaryKey(),
  runId: text('run_id').notNull(),
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  objectiveId: text('objective_id'),
  objectiveRevision: integer('objective_revision').notNull(),
  controlRevision: integer('control_revision').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  /** False means the provider price was unavailable; token usage is retained but no fake zero cost is written. */
  priced: boolean('priced').notNull().default(true),
  status: text('status').$type<'held' | 'settled' | 'released' | 'unknown'>().notNull().default('held'),
  estimatedCredits: numeric('estimated_credits', { precision: 16, scale: 6 }).notNull(),
  inputUnitPrice: numeric('input_unit_price', { precision: 24, scale: 12 }).notNull(),
  outputUnitPrice: numeric('output_unit_price', { precision: 24, scale: 12 }).notNull(),
  estimatedInputTokens: integer('estimated_input_tokens').notNull(),
  estimatedOutputTokens: integer('estimated_output_tokens').notNull(),
  actualInputTokens: integer('actual_input_tokens'),
  actualOutputTokens: integer('actual_output_tokens'),
  actualCredits: numeric('actual_credits', { precision: 16, scale: 6 }),
  leaseUntil: timestamp('lease_until', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  settledAt: timestamp('settled_at', { withTimezone: true }),
}, table => [
  foreignKey({ columns: [table.objectiveId], foreignColumns: [agentObjectives.id], name: 'agent_objective_model_calls_objective_id_agent_objectives_id_fkey' }).onDelete('set null'),
  index('agent_objective_model_calls_objective_status_idx').on(table.objectiveId, table.status, table.createdAt),
  index('agent_objective_model_calls_session_unsettled_idx').on(table.sessionId).where(sql`${table.status} in ('held', 'unknown')`),
  index('agent_objective_model_calls_lease_idx').on(table.status, table.leaseUntil).where(sql`${table.status} = 'held'`),
  check('agent_objective_model_calls_amount_check', sql`${table.estimatedCredits} >= 0 and ${table.inputUnitPrice} >= 0 and ${table.outputUnitPrice} >= 0 and ${table.estimatedInputTokens} >= 0 and ${table.estimatedOutputTokens} >= 0 and ${table.objectiveRevision} > 0 and ${table.controlRevision} > 0 and (${table.actualInputTokens} is null or ${table.actualInputTokens} >= 0) and (${table.actualOutputTokens} is null or ${table.actualOutputTokens} >= 0) and (${table.actualCredits} is null or ${table.actualCredits} >= 0)`),
  check('agent_objective_model_calls_state_check', sql`${table.status} in ('held', 'settled', 'released', 'unknown')`),
])

/** Immutable terms and one confirmation per operator request. Target execution state lives separately. */
export const agentExecutionPlans = pgTable('agent_execution_plans', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull(),
  actor: text('actor').notNull(),
  requestKey: text('request_key').notNull(),
  tool: text('tool').notNull(),
  toolVersion: integer('tool_version').notNull(),
  inputHash: text('input_hash').notNull(),
  planHash: text('plan_hash').notNull(),
  scope: jsonb('scope').notNull(),
  body: jsonb('body').notNull(),
  quote: jsonb('quote').notNull(),
  confirmationRequired: boolean('confirmation_required').notNull(),
  status: text('status').$type<'proposed' | 'committed' | 'expired' | 'superseded' | 'rejected'>().notNull().default('proposed'),
  callId: text('call_id'),
  decision: jsonb('decision'),
  reason: text('reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  sealedAt: timestamp('sealed_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  nextCheckAt: timestamp('next_check_at', { withTimezone: true }),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  leaseToken: text('lease_token'),
}, table => [
  uniqueIndex('agent_execution_plans_request_uidx').on(table.sessionId, table.actor, table.requestKey),
  uniqueIndex('agent_execution_plans_call_uidx').on(table.sessionId, table.callId),
  index('agent_execution_plans_session_idx').on(table.sessionId, table.createdAt),
  index('agent_execution_plans_expiry_idx').on(table.status, table.expiresAt),
  index('agent_execution_plans_compact_idx').on(table.closedAt).where(sql`${table.closedAt} is not null and ${table.sealedAt} is not null and ${table.status}='committed' and ${table.decision} is not null and not (${table.body} ? 'compacted')`),
  index('agent_execution_plans_prune_idx').on(table.closedAt).where(sql`${table.closedAt} is not null and ${table.decision} is null and ${table.body} ? 'args'`),
  index('agent_execution_plans_due_idx').on(table.nextCheckAt, table.leaseUntil).where(sql`${table.closedAt} is null`),
])

export const agentExecutionTargets = pgTable('agent_execution_targets', {
  planId: text('plan_id').notNull().references(() => agentExecutionPlans.id, { onDelete: 'cascade' }),
  targetKey: text('target_key').notNull(),
  ordinal: integer('ordinal').notNull(),
  admissionKey: text('admission_key').notNull(),
  status: text('status').$type<'pending' | 'accepted' | 'skipped' | 'declined'>().notNull().default('pending'),
  kind: text('kind'), refId: text('ref_id'),
  settlement: text('settlement').$type<'pending' | 'succeeded' | 'failed' | 'cancelled' | 'unknown'>(),
  reason: text('reason'),
  reserved: numeric('reserved', { precision: 16, scale: 6 }).notNull().default('0'),
  spent: numeric('spent', { precision: 16, scale: 6 }),
  receipt: jsonb('receipt'),
  cancellationRequested: boolean('cancellation_requested').notNull().default(false),
  cancelAfter: timestamp('cancel_after', { withTimezone: true }),
  cancelAttempt: integer('cancel_attempt').notNull().default(0),
  cancelSentAt: timestamp('cancel_sent_at', { withTimezone: true }),
  admittedAt: timestamp('admitted_at', { withTimezone: true }),
  settledAt: timestamp('settled_at', { withTimezone: true }),
}, table => [
  primaryKey({ columns: [table.planId, table.targetKey], name: 'agent_execution_targets_pk' }),
  uniqueIndex('agent_execution_targets_admission_uidx').on(table.admissionKey),
  uniqueIndex('agent_execution_targets_ordinal_uidx').on(table.planId, table.ordinal),
  index('agent_execution_targets_status_idx').on(table.planId, table.status, table.settlement),
  index('agent_execution_targets_ref_idx').on(table.kind, table.refId),
  index('agent_execution_targets_cancel_idx').on(table.cancelAfter).where(sql`${table.cancellationRequested} and ${table.spent} is null`),
])

/** Durable intent/result ledger for every tool call that can cross a process boundary. */
export const agentToolCalls = pgTable('agent_tool_calls', {
  planId: text('plan_id'),
  toolVersion: integer('tool_version'),
  controlRevision: integer('control_revision'),
  permissionRevision: integer('permission_revision'),
  actor: text('actor'),
  decision: jsonb('decision'),
  reservedAt: timestamp('reserved_at', { withTimezone: true }),
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  objectiveId: text('objective_id').references(() => agentObjectives.id, { onDelete: 'set null' }),
  objectiveRevision: integer('objective_revision').notNull().default(1),
  callId: text('call_id').notNull(),
  name: text('name').notNull(),
  args: jsonb('args').notNull().default({}),
  argsHash: text('args_hash').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  estimateCredits: numeric('estimate_credits', { precision: 16, scale: 6 }).notNull().default('0'),
  status: text('status').$type<'intent' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown_outcome'>().notNull().default('intent'),
  intentAt: timestamp('intent_at', { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  leasedBy: text('leased_by'),
  receipt: jsonb('receipt'),
  result: jsonb('result'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
}, table => [
  uniqueIndex('agent_tool_calls_plan_uidx').on(table.planId).where(sql`${table.planId} is not null`),
  uniqueIndex('agent_tool_calls_session_call_uidx').on(table.sessionId, table.callId),
  uniqueIndex('agent_tool_calls_idempotency_uidx').on(table.idempotencyKey),
  index('agent_tool_calls_objective_status_idx').on(table.objectiveId, table.status, table.intentAt),
  index('agent_tool_calls_lease_idx').on(table.status, table.leaseUntil).where(sql`${table.status} in ('intent', 'running')`),
])

/** Transactional wake/event delivery; consumers must be idempotent by eventKey. */
export const agentOutbox = pgTable('agent_outbox', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  objectiveId: text('objective_id').references(() => agentObjectives.id, { onDelete: 'set null' }),
  eventKey: text('event_key').notNull(),
  kind: text('kind').notNull(),
  payload: jsonb('payload').notNull().default({}),
  status: text('status').$type<'pending' | 'claimed' | 'sent' | 'failed'>().notNull().default('pending'),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  attempts: integer('attempts').notNull().default(0),
  claimedBy: text('claimed_by'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
}, table => [
  uniqueIndex('agent_outbox_event_uidx').on(table.eventKey),
  index('agent_outbox_claim_idx').on(table.status, table.availableAt, table.createdAt),
])

/** The append-only log a session's model context is assembled from. */
export const agentSessionItems = pgTable('agent_session_items', {
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  kind: text('kind').$type<'user' | 'assistant' | 'tool_result' | 'notice' | 'summary'>().notNull(),
  runId: text('run_id'),
  /** tool_result: the call it answers; user: the chat message it was read from. */
  refId: text('ref_id'),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  tokenEstimate: integer('token_estimate').notNull().default(0),
  /** Covered by the session summary; its payload may be cleared by retention. */
  folded: boolean('folded').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.sessionId, table.seq] }),
  // One result per call and one item per chat message: the landing points of idempotency.
  uniqueIndex('agent_session_items_ref_uidx').on(table.sessionId, table.kind, table.refId).where(sql`${table.refId} is not null`),
  index('agent_session_items_retention_idx').on(table.createdAt).where(sql`${table.folded} = true`),
])

// Ordered, rebuildable bin. The workflow owns file retention, the session owns this index.
export const editroomMaterials = pgTable('editroom_materials', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  media: text('media').notNull(),
  task: text('task').notNull().default(''),
  node: text('node').notNull().default(''),
  output: integer('output').notNull().default(-1),
  name: text('name'),
}, table => [
  uniqueIndex('editroom_materials_origin_uidx').on(table.sessionId, table.media, table.task, table.node, table.output),
  index('editroom_materials_version_idx').on(table.sessionId, table.node, table.id),
  index('editroom_materials_page_idx').on(table.sessionId, table.id),
])

/** One tool call running in the background. */
export const agentSessionJobs = pgTable('agent_session_jobs', {
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull().references(() => accounts.id),
  callId: text('call_id').notNull(),
  pack: text('pack').notNull(),
  tool: text('tool').notNull(),
  args: jsonb('args').$type<Record<string, unknown>>().notNull().default({}),
  title: text('title').notNull(),
  status: text('status').$type<AgentJobStatus>().notNull().default('running'),
  totalTargets: integer('total_targets').notNull().default(0),
  settledTargets: integer('settled_targets').notNull().default(0),
  failedTargets: integer('failed_targets').notNull().default(0),
  estimateCredits: numeric('estimate_credits', { precision: 16, scale: 6 }).notNull().default('0'),
  result: jsonb('result').$type<{ summary: string; targets?: Array<{kind:string;refId:string;status:string}>; data?: unknown; artifacts?: AgentArtifactRef[]; full?: { summary: string; data?: unknown } }>(),
  deadlineAt: timestamp('deadline_at', { withTimezone: true }),
  /** When the scheduler next asks the targets for their state. */
  checkAt: timestamp('check_at', { withTimezone: true }),
  roomSyncAt: timestamp('room_sync_at', { withTimezone: true }),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  settledAt: timestamp('settled_at', { withTimezone: true }),
}, table => [
  uniqueIndex('agent_session_jobs_call_uidx').on(table.sessionId, table.callId),
  index('agent_session_jobs_session_status_idx').on(table.sessionId, table.status),
  index('agent_session_jobs_room_idx').on(table.roomSyncAt, table.id).where(sql`${table.roomSyncAt} is not null`),
  index('agent_session_jobs_check_idx').on(table.checkAt).where(sql`${table.status} = 'running'`),
])

/** What a running job waits on: maps an event about a platform entity to its job in one read. */
export const agentJobTargets = pgTable('agent_job_targets', {
  kind: text('kind').notNull(),
  refId: text('ref_id').notNull(),
  jobId: text('job_id').notNull().references(() => agentSessionJobs.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull(),
  status: text('status').$type<'pending' | 'succeeded' | 'failed' | 'cancelled'>().notNull().default('pending'),
}, table => [
  primaryKey({ columns: [table.kind, table.refId] }),
  index('agent_job_targets_job_idx').on(table.jobId),
])

/** A point where the session waits for the person. */
export const agentSessionGates = pgTable('agent_session_gates', {
  planId: text('plan_id'),
  permissionRevision: integer('permission_revision'),
  toolVersion: integer('tool_version'),
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull().references(() => agentSessions.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull().references(() => accounts.id),
  kind: text('kind').$type<AgentGateKind>().notNull(),
  status: text('status').$type<AgentGateStatus>().notNull().default('open'),
  pack: text('pack'),
  tool: text('tool'),
  callId: text('call_id'),
  objectiveId: text('objective_id').references(() => agentObjectives.id, { onDelete: 'set null' }),
  objectiveRevision: integer('objective_revision'),
  controlRevision: integer('control_revision'),
  /** approval: the exact call that runs once approved. */
  args: jsonb('args').$type<Record<string, unknown>>(),
  estimateCredits: numeric('estimate_credits', { precision: 16, scale: 6 }),
  payload: jsonb('payload').$type<AgentGatePayload>().notNull(),
  resolution: jsonb('resolution').$type<AgentGateResolution>(),
  resolvedByUserId: text('resolved_by_user_id').references(() => users.id),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  uniqueIndex('agent_session_gates_plan_uidx').on(table.planId).where(sql`${table.planId} is not null`),
  index('agent_session_gates_session_idx').on(table.sessionId, table.createdAt),
  index('agent_session_gates_open_idx').on(table.sessionId).where(sql`${table.status} = 'open'`),
  index('agent_session_gates_objective_idx').on(table.objectiveId, table.objectiveRevision),
])

export const workflowRuns = pgTable(
  'workflow_runs',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflows.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    workflowVersion: integer('workflow_version').notNull(),
    runMode: text('run_mode').$type<WorkflowRunMode>().notNull(),
    selectedNodeId: text('selected_node_id').notNull(),
    idempotencyKey: text('idempotency_key'),
    executionConstraints: jsonb('execution_constraints'),
    scopeGroupNodeId: text('scope_group_node_id'),
    status: text('status').$type<WorkflowRunStatus>().notNull(),
    error: text('error'),
    errorCode: text('error_code'),
    errorMessageKey: text('error_message_key'),
    errorParams: jsonb('error_params').$type<Record<string, string | number | boolean>>(),
    errorDebugMessage: text('error_debug_message'),
    nextReconcileAt: timestamp('next_reconcile_at', { withTimezone: true }),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    leasedBy: text('leased_by'),
    leaseToken: text('lease_token'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('workflow_runs_claim_idx').on(table.status, table.nextReconcileAt, table.leaseUntil, table.updatedAt),
    index('workflow_runs_account_created_idx').on(table.accountId, table.createdAt, table.id),
    index('workflow_runs_workflow_created_idx').on(table.workflowId, table.createdAt, table.id),
    uniqueIndex('workflow_runs_account_idempotency_uidx').on(table.accountId, table.idempotencyKey),
  ],
)

export const workflowRunNodes = pgTable(
  'workflow_run_nodes',
  {
    workflowRunId: text('workflow_run_id')
      .notNull()
      .references(() => workflowRuns.id),
    nodeId: text('node_id').notNull(),
    type: text('type').$type<WorkflowNodeType>().notNull(),
    positionX: numeric('position_x', { precision: 14, scale: 3 }).notNull(),
    positionY: numeric('position_y', { precision: 14, scale: 3 }).notNull(),
    parentId: text('parent_id'),
    extent: text('extent').$type<'parent'>(),
    width: numeric('width', { precision: 14, scale: 3 }),
    height: numeric('height', { precision: 14, scale: 3 }),
    data: jsonb('data').$type<WorkflowNodeData>().notNull(),
    sortOrder: integer('sort_order').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowRunId, table.nodeId] }),
    index('workflow_run_nodes_run_sort_idx').on(table.workflowRunId, table.sortOrder),
    index('workflow_run_nodes_run_parent_idx').on(table.workflowRunId, table.parentId),
  ],
)

export const workflowRunEdges = pgTable(
  'workflow_run_edges',
  {
    workflowRunId: text('workflow_run_id')
      .notNull()
      .references(() => workflowRuns.id),
    edgeId: text('edge_id').notNull(),
    type: text('type').notNull().default('media'),
    sourceNodeId: text('source_node_id').notNull(),
    targetNodeId: text('target_node_id').notNull(),
    sourceHandle: text('source_handle'),
    targetHandle: text('target_handle'),
    data: jsonb('data').$type<WorkflowEdgeData>().notNull(),
    sortOrder: integer('sort_order').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowRunId, table.edgeId] }),
    index('workflow_run_edges_run_sort_idx').on(table.workflowRunId, table.sortOrder),
    index('workflow_run_edges_run_source_idx').on(table.workflowRunId, table.sourceNodeId),
    index('workflow_run_edges_run_target_idx').on(table.workflowRunId, table.targetNodeId),
  ],
)

export const workflowRunNodeStates = pgTable(
  'workflow_run_node_states',
  {
    workflowRunId: text('workflow_run_id')
      .notNull()
      .references(() => workflowRuns.id),
    nodeId: text('node_id').notNull(),
    status: text('status').$type<WorkflowRunNodeState['status']>().notNull(),
    taskId: text('task_id').references(() => tasks.id),
    /** Digest of the node inputs as authored when the run was created; the canvas compares it to tell stale output. */
    inputDigest: text('input_digest'),
    output: jsonb('output').$type<NodeExecutionOutput>(),
    error: text('error'),
    errorCode: text('error_code'),
    errorMessageKey: text('error_message_key'),
    errorParams: jsonb('error_params').$type<Record<string, string | number | boolean>>(),
    errorDebugMessage: text('error_debug_message'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowRunId, table.nodeId] }),
    index('workflow_run_node_states_run_status_idx').on(table.workflowRunId, table.status),
    index('workflow_run_node_states_task_idx').on(table.taskId),
  ],
)

export const workflowRunNodeDependencies = pgTable(
  'workflow_run_node_dependencies',
  {
    workflowRunId: text('workflow_run_id')
      .notNull()
      .references(() => workflowRuns.id),
    nodeId: text('node_id').notNull(),
    dependsOnNodeId: text('depends_on_node_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workflowRunId, table.nodeId, table.dependsOnNodeId] }),
    index('workflow_run_node_dependencies_node_idx').on(table.workflowRunId, table.nodeId),
    index('workflow_run_node_dependencies_predecessor_idx').on(table.workflowRunId, table.dependsOnNodeId),
  ],
)

export const workflowRunNodeTasks = pgTable(
  'workflow_run_node_tasks',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflows.id),
    workflowRunId: text('workflow_run_id')
      .notNull()
      .references(() => workflowRuns.id),
    nodeId: text('node_id').notNull(),
    taskId: text('task_id')
      .notNull()
      .references(() => tasks.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('workflow_run_node_tasks_run_node_uidx').on(table.workflowRunId, table.nodeId),
    index('workflow_run_node_tasks_workflow_node_created_idx').on(table.workflowId, table.nodeId, table.createdAt, table.id),
    index('workflow_run_node_tasks_task_idx').on(table.taskId),
  ],
)

export const workflowRunEvents = pgTable(
  'workflow_run_events',
  {
    id: text('id').primaryKey(),
    workflowRunId: text('workflow_run_id')
      .notNull()
      .references(() => workflowRuns.id),
    nodeId: text('node_id'),
    eventType: text('event_type').notNull(),
    message: text('message'),
    payload: jsonb('payload').$type<Record<string, unknown> & { connection?: WorkflowMediaLinkConnection; mediaView?: NodeMediaViewState }>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('workflow_run_events_run_idx').on(table.workflowRunId)],
)

export const workflowYjsUpdates = pgTable(
  'workflow_yjs_updates',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflows.id),
    updateBin: bytea('update_bin').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('workflow_yjs_updates_workflow_created_idx').on(table.workflowId, table.createdAt)],
)

export const workflowYjsSnapshots = pgTable(
  'workflow_yjs_snapshots',
  {
    workflowId: text('workflow_id')
      .primaryKey()
      .references(() => workflows.id),
    stateVector: bytea('state_vector').notNull(),
    snapshotBin: bytea('snapshot_bin').notNull(),
    version: integer('version').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('workflow_yjs_snapshots_updated_idx').on(table.updatedAt)],
)

/** Account-owned sparse override package for the independent screenwriting runtime. */
export const scriptPlaybooks = pgTable(
  'script_playbooks',
  {
    id: text('id').primaryKey(),
    revision: integer('revision').notNull().default(1),
    stageOrder: jsonb('stage_order').$type<number[]>(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    isSystem: boolean('is_system'),
    locale: text('locale').$type<MinaLocale>().notNull().default('zh-Hans'),
    isDefault: boolean('is_default').notNull().default(false),
    /** A market shell: no stages or modules of its own, resolved through the listing. */
    marketListingId: text('market_listing_id'),
    marketPurchaseId: text('market_purchase_id'),
    marketTrial: boolean('market_trial').notNull().default(false),
    originListingId: text('origin_listing_id'),
    originVersionId: text('origin_version_id'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_playbooks_account_purchase_uidx').on(table.accountId, table.marketPurchaseId).where(sql`${table.marketPurchaseId} is not null and ${table.deletedAt} is null`),
    index('script_playbooks_market_listing_idx').on(table.marketListingId).where(sql`${table.marketListingId} is not null`),
    uniqueIndex('script_playbooks_account_default_uidx')
      .on(table.accountId)
      .where(sql`${table.isDefault} = true and ${table.deletedAt} is null`),
    index('script_playbooks_account_idx').on(table.accountId, table.deletedAt, table.updatedAt, table.id),
  ],
)

export const scriptPlaybookStages = pgTable(
  'script_playbook_stages',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    playbookId: text('playbook_id').notNull().references(() => scriptPlaybooks.id),
    stage: integer('stage').notNull(),
    title: text('title').notNull(),
    /** The template the stage was created from; provenance only. */
    preset: text('preset').$type<ScriptStagePreset>(),
    locale: text('locale').$type<MinaLocale>().notNull(),
    instruction: text('instruction').notNull(),
    deliverable: jsonb('deliverable').$type<PlaybookSection[]>().notNull(),
    steps: jsonb('steps').$type<PlaybookStep[]>().notNull(),
    episodic: jsonb('episodic').$type<PlaybookEpisodic>(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_playbook_stages_uidx')
      .on(table.playbookId, table.stage, table.locale)
      .where(sql`${table.deletedAt} is null`),
  ],
)

export const scriptConfigurationRequests = pgTable('script_configuration_requests', {
  accountId: text('account_id').notNull().references(() => accounts.id),
  requestId: text('request_id').notNull(),
  payloadHash: text('payload_hash').notNull(),
  response: jsonb('response').$type<unknown>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.accountId, table.requestId] }),
  index('script_configuration_requests_checkpoint_idx').on(table.accountId, sql`(${table.response}->>'checkpointId')`),
  index('script_configuration_requests_restored_checkpoint_idx').on(table.accountId, sql`(${table.response}->'checkpoint'->>'id')`),
])

export const scriptPlaybookModules = pgTable(
  'script_playbook_modules',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    playbookId: text('playbook_id').notNull().references(() => scriptPlaybooks.id),
    moduleKey: text('module_key').notNull(),
    stage: integer('stage').notNull(),
    locale: text('locale').$type<MinaLocale>().notNull(),
    name: text('name').notNull(),
    activateWhen: text('activate_when').array().notNull().default(sql`ARRAY[]::text[]`),
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
    body: text('body').notNull(),
    isEnabled: boolean('is_enabled').notNull().default(true),
    completeness: text('completeness').$type<'complete' | 'compressed' | 'pending'>().notNull().default('complete'),
    version: integer('version').notNull().default(1),
    sortOrder: integer('sort_order').notNull().default(0),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_playbook_modules_uidx')
      .on(table.playbookId, table.moduleKey, table.locale)
      .where(sql`${table.deletedAt} is null`),
    index('script_playbook_modules_stage_idx')
      .on(table.playbookId, table.stage, table.locale, table.deletedAt, table.sortOrder),
  ],
)

export const scripts = pgTable(
  'scripts',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    title: text('title').notNull(),
    logline: text('logline'),
    playbookId: text('playbook_id').references(() => scriptPlaybooks.id),
    /** A market trial script: hidden from the script list and removed after the trial retention. */
    marketTrialListingId: text('market_trial_listing_id'),
    locale: text('locale').$type<MinaLocale>().notNull(),
    totalEpisodes: integer('total_episodes'),
    /** Whether finished stages update the cast on their own; off, only the author's Refresh does. */
    castAutoSync: boolean('cast_auto_sync').notNull().default(true),
    /** The language model this script's writing runs on (official id); null follows the account's default. */
    llmModel: text('llm_model'),
    /** Standing author requests every step reads. */
    creativeNotes: text('creative_notes'),
    /** Legacy storage retained for compatibility; stage execution now follows compatible edits to its bound method automatically. */
    followLatestMethod: boolean('follow_latest_method').notNull().default(false),
    status: text('status').$type<ScriptStatus>().notNull().default('drafting'),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    initialInput: text('initial_input'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('scripts_account_idx').on(table.accountId, table.deletedAt, table.updatedAt, table.id).where(sql`${table.marketTrialListingId} is null`),
    index('scripts_market_trial_idx').on(table.marketTrialListingId, table.createdAt).where(sql`${table.marketTrialListingId} is not null`),
  ],
)

export const scriptEpisodes = pgTable(
  'script_episodes',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    scriptId: text('script_id').notNull().references(() => scripts.id),
    number: integer('number').notNull(),
    title: text('title').notNull(),
    synopsis: text('synopsis'),
    durationTargetSeconds: integer('duration_target_seconds'),
    size: text('size').$type<ScriptEpisodeSize>(),
    sequenceNo: integer('sequence_no'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_episodes_script_number_uidx')
      .on(table.scriptId, table.number)
      .where(sql`${table.deletedAt} is null`),
    index('script_episodes_script_idx').on(table.scriptId, table.deletedAt, table.number),
  ],
)

/** Episode list changes on the writing timeline, each with the operation that undoes it
 * (docs/design/script-revision-sync §2.4). Reordering moves no manuscript, so these
 * are undone by their inverse, not by restoring document versions. */
export const scriptEpisodeChanges = pgTable('script_episode_changes', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  scriptId: text('script_id').notNull().references(() => scripts.id),
  kind: text('kind').$type<'insert' | 'remove' | 'restore' | 'move' | 'split' | 'merge'>().notNull(),
  summary: text('summary').notNull(),
  undo: jsonb('undo').$type<{ operation: 'remove' | 'restore' | 'move'; episodeId: string; position?: number }>().notNull(),
  undoneAt: timestamp('undone_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('script_episode_changes_script_idx').on(table.accountId, table.scriptId, table.createdAt)])

export const scriptCastEntries = pgTable('script_cast_entries', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  scriptId: text('script_id').notNull().references(() => scripts.id),
  revision: integer('revision').notNull().default(1),
  name: text('name').notNull(),
  aliases: jsonb('aliases').$type<string[]>().notNull().default([]),
  description: text('description').notNull().default(''),
  attributes: jsonb('attributes').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').$type<'candidate' | 'accepted' | 'dismissed'>().notNull().default('candidate'),
  sources: jsonb('sources').$type<Array<{ documentId: string; version: number; quote: string; verified: boolean; proposalId?: string; stepRunId?: string; contentHash?: string }>>().notNull().default([]),
  uncertainty: text('uncertainty'),
  ...timestamps(),
}, table => [index('script_cast_owner_idx').on(table.accountId, table.scriptId, table.status),
  index('script_cast_sources_idx').using('gin', table.sources)])

export const scriptDocuments = pgTable(
  'script_documents',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    scriptId: text('script_id').notNull().references(() => scripts.id),
    ownerStage: integer('owner_stage'),
    ownerStepId: text('owner_step_id'),
    docType: text('doc_type').$type<ScriptDocumentType>().notNull(),
    episodeId: text('episode_id').references(() => scriptEpisodes.id),
    title: text('title').notNull(),
    content: text('content').notNull(),
    contentFormat: text('content_format').$type<'freeform'>().notNull().default('freeform'),
    bodySectionId: text('body_section_id'),
    /** Upstream adopted versions this body was written from: `{ documentId: version }`. A changed upstream marks it for sync. */
    basisRefs: jsonb('basis_refs').$type<Record<string, number>>(),
    version: integer('version').notNull().default(1),
    contentHash: text('content_hash'),
    actorType: text('actor_type').$type<ScriptDocumentActorType>().notNull().default('system'),
    changeKind: text('change_kind').$type<ScriptDocumentChangeKind>().notNull().default('created'),
    baseVersion: integer('base_version'),
    finalizedVersion: integer('finalized_version'),
    /** The version auto-write adopted; while it equals `finalized_version` the author has not reviewed it. */
    autoAdoptedVersion: integer('auto_adopted_version'),
    sourceStepRunId: text('source_step_run_id'),
    lastEditedByUserId: text('last_edited_by_user_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_documents_episode_slot_uidx')
      .on(table.scriptId, table.docType, table.episodeId)
      .where(sql`${table.deletedAt} is null and ${table.episodeId} is not null and ${table.docType} <> 'step_result'`),
    uniqueIndex('script_documents_slot_uidx')
      .on(table.scriptId, table.docType)
      .where(sql`${table.deletedAt} is null and ${table.episodeId} is null and ${table.docType} <> 'step_result'`),
    check('script_documents_step_owner_check', sql`(${table.ownerStage} is null) = (${table.ownerStepId} is null) and (${table.docType} <> 'step_result' or (${table.ownerStage} is not null and ${table.ownerStage} > 0 and length(${table.ownerStepId}) > 0))`),
    uniqueIndex('script_documents_step_episode_uidx').on(table.scriptId, table.ownerStage, table.ownerStepId, table.episodeId)
      .where(sql`${table.deletedAt} is null and ${table.docType} = 'step_result' and ${table.episodeId} is not null`),
    uniqueIndex('script_documents_step_global_uidx').on(table.scriptId, table.ownerStage, table.ownerStepId)
      .where(sql`${table.deletedAt} is null and ${table.docType} = 'step_result' and ${table.episodeId} is null`),
    index('script_documents_owner_idx').on(table.scriptId, table.ownerStage, table.ownerStepId),
    index('script_documents_script_idx').on(table.scriptId, table.deletedAt, table.docType),
  ],
)

export const scriptDocumentVersions = pgTable(
  'script_document_versions',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    documentId: text('document_id').notNull().references(() => scriptDocuments.id),
    version: integer('version').notNull(),
    content: text('content'),
    detailsExpiredAt: timestamp('details_expired_at', { withTimezone: true }),
    /** The basis this version was written from; restoring a version restores its basis. */
    basisRefs: jsonb('basis_refs').$type<Record<string, number>>(),
    contentHash: text('content_hash'),
    parentVersion: integer('parent_version'),
    actorType: text('actor_type').$type<ScriptDocumentActorType>().notNull(),
    changeKind: text('change_kind').$type<ScriptDocumentChangeKind>().notNull(),
    sourceStepRunId: text('source_step_run_id'),
    authoredByUserId: text('authored_by_user_id').references(() => users.id),
    authoredAt: timestamp('authored_at', { withTimezone: true }).notNull().defaultNow(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_document_versions_doc_version_uidx').on(table.documentId, table.version),
    index('script_document_versions_history_idx').on(table.documentId, table.authoredAt, table.id),
    // Retention walks each kind's candidates in authoring order from a cursor: one index per kind, so
    // every entry read is a candidate of that kind and a pass reads a bounded slice.
    index('script_document_versions_retention_idx').on(table.authoredAt, table.id).where(sql`${table.detailsExpiredAt} is null and ${table.content} is not null and ${table.actorType} <> 'human'`),
    index('script_document_versions_autosave_idx').on(table.authoredAt, table.id).where(sql`${table.detailsExpiredAt} is null and ${table.content} is not null and ${table.actorType} = 'human' and ${table.changeKind} = 'manual'`),
  ],
)

/**
 * Which document versions a live basis points at, one row per `basis_refs` entry of a document,
 * version or draft. Derived by database triggers from those columns (the source of truth), so no
 * write path maintains it; it exists so "is this version anyone's basis?" is a primary-key probe
 * whose plan never depends on statistics. Expired versions and drafts hold no basis.
 */
export const scriptBasisLinks = pgTable(
  'script_basis_links',
  {
    documentId: text('document_id').notNull(),
    version: integer('version').notNull(),
    holderTable: text('holder_table').$type<'script_documents' | 'script_document_versions' | 'script_document_proposals'>().notNull(),
    holderId: text('holder_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.documentId, table.version, table.holderTable, table.holderId], name: 'script_basis_links_pk' }),
    index('script_basis_links_holder_idx').on(table.holderTable, table.holderId),
  ],
)

export const scriptSessions = pgTable(
  'script_sessions',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    scriptId: text('script_id').notNull().references(() => scripts.id),
    stage: integer('stage').notNull(),
    ...timestamps(),
  },
  (table) => [uniqueIndex('script_sessions_script_stage_uidx').on(table.scriptId, table.stage)],
)

/** Pinned method versions are immutable and shared only within an account. */
export const scriptPlaybookSnapshots = pgTable('script_playbook_snapshots', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  snapshot: jsonb('snapshot').$type<ScriptPlaybookSnapshot>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [uniqueIndex('script_playbook_snapshots_owner_uidx').on(table.id, table.accountId)])

/**
 * Pinned versions of creative-market methods. The prompts are the same for every buyer of a
 * version, so one row serves them all; account-owned snapshots stay in their own table, where the
 * owner reference keeps one account's run from pointing at another account's method.
 */
export const scriptSharedPlaybookSnapshots = pgTable('script_shared_playbook_snapshots', {
  id: text('id').primaryKey(),
  snapshot: jsonb('snapshot').$type<ScriptPlaybookSnapshot>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const scriptStageRuns = pgTable(
  'script_stage_runs',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    scriptId: text('script_id').notNull().references(() => scripts.id),
    stage: integer('stage').notNull(),
    sessionId: text('session_id').references(() => scriptSessions.id),
    step: integer('step').notNull().default(1),
    cursorFrom: integer('cursor_from'),
    cursorTo: integer('cursor_to'),
    status: text('status').$type<ScriptStageRunStatus>().notNull().default('idle'),
    attempt: integer('attempt').notNull().default(0),
    executionVersion: integer('execution_version').notNull().default(2),
    stateRevision: integer('state_revision').notNull().default(1),
    validationConfigId: text('validation_config_id'),
    generationRoundId: text('generation_round_id'),
    pauseReason: text('pause_reason').$type<ScriptStageRun['pauseReason']>(),
    pendingStepRunId: text('pending_step_run_id'),
    playbookId: text('playbook_id').references(() => scriptPlaybooks.id),
    playbookSnapshot: jsonb('playbook_snapshot').$type<ScriptPlaybookSnapshot>(),
    playbookSnapshotId: text('playbook_snapshot_id'),
    /** A market method's pinned version, shared across buyers; exclusive with `playbook_snapshot_id`. */
    sharedPlaybookSnapshotId: text('shared_playbook_snapshot_id').references(() => scriptSharedPlaybookSnapshots.id),
    playbookVersionTag: text('playbook_version_tag'),
    upstreamVersionTag: text('upstream_version_tag'),
    reopenedFromVersion: integer('reopened_from_version'),
    checkpointHeadId: text('checkpoint_head_id'),
    /** The server is running this stage's auto-continuing steps one after another; cleared when it stops. */
    autoContinue: boolean('auto_continue').notNull().default(false),
    /** Auto-write N episodes (docs/design/script-episode-serial): target, progress, pause reason and worker lease. */
    autoWrite: jsonb('auto_write').$type<ScriptAutoWrite>(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex('script_stage_runs_script_stage_uidx').on(table.scriptId, table.stage),
    uniqueIndex('script_stage_runs_owner_uidx').on(table.id, table.accountId),
    uniqueIndex('script_stage_runs_script_owner_uidx').on(table.id, table.scriptId, table.accountId),
    foreignKey({ columns: [table.playbookSnapshotId, table.accountId],
      foreignColumns: [scriptPlaybookSnapshots.id, scriptPlaybookSnapshots.accountId],
      name: 'script_stage_runs_snapshot_owner_fk' }),
    check('script_stage_runs_one_snapshot_check', sql`${table.playbookSnapshotId} is null or ${table.sharedPlaybookSnapshotId} is null`),
    foreignKey({ columns: [table.checkpointHeadId, table.id, table.accountId],
      foreignColumns: [scriptCheckpoints.id, scriptCheckpoints.stageRunId, scriptCheckpoints.accountId],
      name: 'script_stage_runs_checkpoint_owner_fk' }),
  ],
)

export const scriptStepRuns = pgTable(
  'script_step_runs',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    promptSource: text('prompt_source').$type<PromptSource>().notNull().default('system'),
    stageRunId: text('stage_run_id').notNull().references(() => scriptStageRuns.id),
    generationRoundId: text('generation_round_id'),
    stage: integer('stage').notNull(),
    step: integer('step').notNull(),
    cursorFrom: integer('cursor_from').notNull().default(0),
    cursorTo: integer('cursor_to').notNull().default(0),
    attempt: integer('attempt').notNull().default(0),
    status: text('status').$type<ScriptStepRunStatus>().notNull(),
    credentialSource: text('credential_source').$type<CredentialSource>().notNull().default('system'),
    credentialVersionId: text('credential_version_id'),
    moduleKeys: text('module_keys').array().notNull().default(sql`ARRAY[]::text[]`),
    moduleNames: jsonb('module_names').$type<Record<string, string>>().notNull().default({}),
    moduleFingerprints: jsonb('module_fingerprints').$type<Record<string, string>>().notNull().default({}),
    routing: jsonb('routing').$type<ScriptStepRouting>(),
    stageInstructionHash: text('stage_instruction_hash'),
    violations: jsonb('violations').$type<ScriptViolation[]>().notNull().default([]),
    modelTier: text('model_tier').$type<ScriptModelTier>(),
    modelId: text('model_id'),
    promptTokens: integer('prompt_tokens'),
    cachedTokens: integer('cached_tokens'),
    completionTokens: integer('completion_tokens'),
    latencyMs: integer('latency_ms'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_step_runs_idem_uidx')
      .on(table.stageRunId, table.stage, table.step, table.cursorFrom, table.cursorTo, table.attempt)
      .where(sql`${table.status} = 'running'`),
    uniqueIndex('script_step_runs_stage_running_uidx').on(table.stageRunId).where(sql`${table.status} = 'running'`),
    index('script_step_runs_stale_idx').on(table.status, table.startedAt),
    index('script_step_runs_heartbeat_idx').on(table.updatedAt).where(sql`${table.status} = 'running'`),
    index('script_step_runs_history_idx').on(table.stageRunId, table.createdAt, table.id),
    uniqueIndex('script_step_runs_stage_owner_uidx').on(table.id, table.stageRunId, table.accountId),
    foreignKey({
      columns: [table.credentialVersionId, table.accountId],
      foreignColumns: [aiProviderCredentialVersions.id, aiProviderCredentialVersions.accountId],
      name: 'script_step_runs_credential_version_owner_fk',
    }),
    check(
      'script_step_runs_credential_binding_check',
      sql`${table.credentialSource} = 'user' or ${table.credentialVersionId} is null`,
    ),
  ],
)

// Runtime receipts are immutable, versioned JSON snapshots. Relational ownership
// and request indexes remain outside the payload for isolation and concurrency.
export const scriptValidationConfigs = pgTable('script_generation_configs', {
  id: text('id').primaryKey(), accountId: text('account_id').notNull(), stageRunId: text('stage_run_id').notNull(),
  record: jsonb('record').$type<ScriptValidationConfigRecord>().notNull(),
}, (table) => [
  uniqueIndex('script_generation_configs_owner_uidx').on(table.id, table.stageRunId, table.accountId),
  foreignKey({ columns: [table.stageRunId, table.accountId], foreignColumns: [scriptStageRuns.id, scriptStageRuns.accountId] }),
  check('script_generation_configs_identity_check', sql`${table.record}->>'id' = ${table.id} and ${table.record}->>'accountId' = ${table.accountId} and ${table.record}->>'stageRunId' = ${table.stageRunId}`),
])
export const scriptGenerationRounds = pgTable('script_generation_rounds', {
  id: text('id').primaryKey(), accountId: text('account_id').notNull(), stageRunId: text('stage_run_id').notNull(),
  configId: text('config_id').notNull(), requestId: text('request_id').notNull(),
  record: jsonb('record').$type<ScriptGenerationRoundRecord>().notNull(),
}, (table) => [
  uniqueIndex('script_generation_rounds_request_uidx').on(table.accountId, table.requestId),
  index('script_round_proposal_ids_idx').using('gin', sql`(${table.record}->'lastGeneration'->'proposalIds')`),
  // Retention's "is this document version still referenced?" check; see script-reference-functions.ts.
  index('script_rounds_version_refs_idx').using('gin', sql`script_round_version_refs(${table.record})`),
  uniqueIndex('script_generation_rounds_owner_uidx').on(table.id, table.stageRunId, table.accountId),
  foreignKey({ columns: [table.configId, table.stageRunId, table.accountId], foreignColumns: [scriptValidationConfigs.id, scriptValidationConfigs.stageRunId, scriptValidationConfigs.accountId] }),
  check('script_generation_rounds_identity_check', sql`${table.record}->>'id' = ${table.id} and ${table.record}->>'accountId' = ${table.accountId} and ${table.record}->>'stageRunId' = ${table.stageRunId} and ${table.record}->>'configId' = ${table.configId} and ${table.record}->>'requestId' = ${table.requestId}`),
  check('script_generation_rounds_budget_check', sql`(${table.record}->>'attemptsUsed')::integer between 0 and 3 and (${table.record}->>'tokensUsed')::integer >= 0`),
])

/** Target metadata is hot; immutable body chunks are written only when text changes. */
export const scriptGenerationTargets = pgTable('script_generation_targets', {
  id: text('id').primaryKey(), accountId: text('account_id').notNull(), stageRunId: text('stage_run_id').notNull(),
  roundId: text('round_id').notNull(), stepRunId: text('step_run_id').notNull(),
  ordinal: integer('ordinal').notNull(),
  documentId: text('document_id').notNull(), sectionId: text('section_id').notNull(), inputHash: text('input_hash').notNull(),
  status: text('status').$type<ScriptGenerationTargetTask['status']>().notNull(),
  metadata: jsonb('metadata').$type<Omit<ScriptGenerationTargetTask, 'content'>>().notNull(),
  bodySourceId: text('body_source_id'), bodyRevision: integer('body_revision').notNull().default(0),
  contentLength: integer('content_length').notNull().default(0), contentHash: text('content_hash').notNull(),
  nextSequence: integer('next_sequence').notNull().default(0),
}, table => [
  // Constraints, not indexes, under PostgreSQL's default names: db:upgrade:generation-targets created
  // them inline, and composite foreign keys depend on the first one.
  unique('script_generation_targets_id_account_id_key').on(table.id, table.accountId),
  unique('script_generation_targets_round_id_document_id_section_id_key').on(table.roundId, table.documentId, table.sectionId),
  unique('script_generation_targets_round_id_ordinal_key').on(table.roundId, table.ordinal),
  index('script_generation_targets_round_idx').on(table.accountId, table.roundId, table.id),
  index('script_generation_targets_source_idx').on(table.bodySourceId),
  index('script_generation_targets_document_idx').on(table.documentId),
  index('script_generation_targets_body_reference_idx').on(table.accountId, sql`coalesce(${table.bodySourceId}, ${table.id})`, table.bodyRevision),
  foreignKey({ columns: [table.roundId, table.stageRunId, table.accountId], foreignColumns: [scriptGenerationRounds.id, scriptGenerationRounds.stageRunId, scriptGenerationRounds.accountId] }),
  foreignKey({ columns: [table.stepRunId, table.stageRunId, table.accountId], foreignColumns: [scriptStepRuns.id, scriptStepRuns.stageRunId, scriptStepRuns.accountId] }),
  foreignKey({ columns: [table.bodySourceId, table.accountId], foreignColumns: [table.id, table.accountId] }),
  check('script_generation_targets_body_check', sql`${table.contentLength} >= 0 and ${table.nextSequence} >= 0 and ${table.bodyRevision} >= 0`),
])

export const scriptGenerationTargetChunks = pgTable('script_generation_target_chunks', {
  taskId: text('task_id').notNull(), accountId: text('account_id').notNull(), stageRunId: text('stage_run_id').notNull(),
  bodyRevision: integer('body_revision').notNull(), sequence: integer('sequence').notNull(),
  content: text('content').notNull(), contentHash: text('content_hash').notNull(),
  /** Legacy chunks without a proven creation time remain protected. */
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
  /** Set only when the owner replaces this revision; references still pin it. */
  retiredAt: timestamp('retired_at', { withTimezone: true }),
}, table => [
  primaryKey({ columns: [table.taskId, table.bodyRevision, table.sequence] }),
  foreignKey({ columns: [table.taskId, table.accountId], foreignColumns: [scriptGenerationTargets.id, scriptGenerationTargets.accountId] }),
  index('script_generation_target_chunks_stage_idx').on(table.accountId, table.stageRunId),
  index('script_generation_target_chunks_retention_idx').on(table.retiredAt, table.taskId, table.bodyRevision, table.sequence)
    .where(sql`${table.retiredAt} is not null`),
])
export const scriptValidationRuns = pgTable('script_delivery_checks', {
  id: text('id').primaryKey(), accountId: text('account_id').notNull(), stageRunId: text('stage_run_id').notNull(),
  configId: text('config_id').notNull(), stepRunId: text('step_run_id'),
  record: jsonb('record').$type<ScriptValidationRunRecord>().notNull(),
}, (table) => [
  uniqueIndex('script_delivery_checks_owner_uidx').on(table.id, table.stageRunId, table.accountId),
  index('script_delivery_checks_stage_idx').on(table.accountId, table.stageRunId),
  foreignKey({ columns: [table.configId, table.stageRunId, table.accountId], foreignColumns: [scriptValidationConfigs.id, scriptValidationConfigs.stageRunId, scriptValidationConfigs.accountId] }),
  foreignKey({ columns: [table.stepRunId, table.stageRunId, table.accountId], foreignColumns: [scriptStepRuns.id, scriptStepRuns.stageRunId, scriptStepRuns.accountId] }),
  check('script_delivery_checks_identity_check', sql`${table.record}->>'id' = ${table.id} and ${table.record}->>'accountId' = ${table.accountId} and ${table.record}->>'stageRunId' = ${table.stageRunId} and ${table.record}->>'configId' = ${table.configId}`),
])
export const scriptCheckpoints = pgTable('script_checkpoints', {
  id: text('id').primaryKey(), accountId: text('account_id').notNull(), stageRunId: text('stage_run_id').notNull(),
  sequence: integer('sequence').notNull(), stepRunId: text('step_run_id'), parentId: text('parent_id'),
  record: jsonb('record').$type<ScriptCheckpointRecord>(),
  ownedDocumentIds: jsonb('owned_document_ids').$type<string[]>(),
  restoredFromId: text('restored_from_id'),
  detailsExpiredAt: timestamp('details_expired_at', { withTimezone: true }),
  scriptId: text('script_id').notNull(), stage: integer('stage').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  summary: jsonb('summary').$type<ScriptCheckpointSummary>().notNull(), searchText: text('search_text').notNull(),
}, (table) => [
  index('script_checkpoints_history_idx').on(table.accountId, table.scriptId, table.createdAt, table.id),
  index('script_checkpoints_stage_history_idx').on(table.accountId, table.scriptId, table.stage, table.createdAt, table.id),
  index('script_checkpoints_retention_idx').on(table.createdAt, table.id).where(sql`${table.detailsExpiredAt} is null and ${table.record} is not null and ${table.ownedDocumentIds} is not null`),
  index('script_checkpoints_restore_reference_idx').on(table.accountId, table.stageRunId, sql`(coalesce(${table.restoredFromId}, ${table.record}->>'restoredFromId'))`).where(sql`${table.detailsExpiredAt} is null`),
  // Retention's "is this document version still referenced?" check; see script-reference-functions.ts.
  index('script_checkpoints_version_refs_idx').using('gin', sql`script_checkpoint_version_refs(${table.record})`).where(sql`${table.detailsExpiredAt} is null`),
  uniqueIndex('script_checkpoints_owner_uidx').on(table.id, table.stageRunId, table.accountId),
  uniqueIndex('script_checkpoints_sequence_uidx').on(table.stageRunId, table.sequence),
  uniqueIndex('script_checkpoints_step_uidx').on(table.stepRunId).where(sql`${table.stepRunId} is not null`),
  foreignKey({ columns: [table.stageRunId, table.accountId], foreignColumns: [scriptStageRuns.id, scriptStageRuns.accountId], name: 'script_checkpoints_stage_owner_fk' }),
  foreignKey({ columns: [table.stepRunId, table.stageRunId, table.accountId], foreignColumns: [scriptStepRuns.id, scriptStepRuns.stageRunId, scriptStepRuns.accountId], name: 'script_checkpoints_step_owner_fk' }),
  foreignKey({ columns: [table.parentId, table.stageRunId, table.accountId], foreignColumns: [table.id, table.stageRunId, table.accountId], name: 'script_checkpoints_parent_owner_fk' }),
  check('script_checkpoints_identity_check', sql`${table.sequence} > 0 and ${table.record}->>'id' = ${table.id} and ${table.record}->>'accountId' = ${table.accountId} and ${table.record}->>'stageRunId' = ${table.stageRunId} and (${table.record}->>'sequence')::integer = ${table.sequence}`),
])

export const scriptRollbackPreviews = pgTable('script_rollback_previews', {
  id: text('id').primaryKey(), accountId: text('account_id').notNull(), stageRunId: text('stage_run_id').notNull(),
  userId: text('user_id').notNull(), fingerprint: text('fingerprint').notNull(),
  preview: jsonb('preview').$type<ScriptRollbackPreview>().notNull(), expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
}, (table) => [
  foreignKey({ columns: [table.stageRunId, table.accountId], foreignColumns: [scriptStageRuns.id, scriptStageRuns.accountId], name: 'script_rollback_previews_stage_owner_fk' }),
  index('script_rollback_previews_expiry_idx').on(table.expiresAt),
  index('script_rollback_previews_checkpoint_idx').on(table.accountId, table.stageRunId, sql`(${table.preview}->>'checkpointId')`, table.expiresAt),
])

export const scriptDocumentProposals = pgTable(
  'script_document_proposals',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    documentId: text('document_id').notNull().references(() => scriptDocuments.id),
    baseVersion: integer('base_version').notNull(),
    baseContentHash: text('base_content_hash'),
    proposedContent: text('proposed_content').notNull(),
    revisions: jsonb('revisions').$type<import('@mina/contracts/modules/screenwriting').ScriptDraftRevision[]>().notNull().default([]),
    currentRevisionId: text('current_revision_id'),
    detailsExpiredAt: timestamp('details_expired_at', { withTimezone: true }),
    revision: integer('revision').notNull().default(0),
    /** Null for step drafts. `amend` revises an adopted manuscript; `sync` carries an upstream change in. */
    purpose: text('purpose').$type<'amend' | 'sync'>(),
    /** The basis the document takes on once this draft is accepted. */
    basisRefs: jsonb('basis_refs').$type<Record<string, number>>(),
    status: text('status').$type<ScriptDocumentProposalStatus>().notNull().default('pending'),
    decisions: jsonb('decisions').$type<Record<string, ScriptDocumentProposalDecision>>().notNull().default({}),
    sectionId: text('section_id'),
    sourceStepRunId: text('source_step_run_id').references(() => scriptStepRuns.id),
    appliedVersion: integer('applied_version'),
    ...timestamps(),
  },
  (table) => [index('script_document_proposals_doc_idx').on(table.documentId, table.status, table.createdAt),
    uniqueIndex('script_document_proposals_owner_uidx').on(table.id, table.accountId),
    index('script_document_proposals_retention_idx').on(table.updatedAt, table.id).where(sql`${table.detailsExpiredAt} is null and ${table.currentRevisionId} is not null and ${table.status} in ('applied','rejected')`)],
)

/** Immutable proposal bodies keep edits out of the hot proposal row. The old
 * JSON columns remain as a read fallback while existing rows are backfilled. */
export const scriptDocumentProposalRevisions = pgTable(
  'script_document_proposal_revisions',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    proposalId: text('proposal_id').notNull(),
    sequence: integer('sequence').notNull(),
    /** Null when the body equals the previous revision's `after` (or, at
     * sequence zero, this row's own `after`): only real starting points are stored. */
    beforeContent: text('before_content'),
    afterContent: text('after_content').notNull(),
    changeKind: text('change_kind').$type<'ai' | 'manual' | 'selection' | 'undo' | 'redo'>().notNull(),
    authoredAt: timestamp('authored_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    beforeContentHash: text('before_content_hash'),
    afterContentHash: text('after_content_hash').notNull(),
  },
  table => [
    uniqueIndex('script_proposal_revisions_sequence_uidx').on(table.proposalId, table.sequence),
    index('script_proposal_revisions_proposal_idx').on(table.accountId, table.proposalId, table.sequence),
    foreignKey({ columns: [table.proposalId, table.accountId], foreignColumns: [scriptDocumentProposals.id, scriptDocumentProposals.accountId], name: 'script_proposal_revisions_owner_fk' }).onDelete('cascade'),
    check('script_proposal_revisions_sequence_check', sql`${table.sequence} >= 0`),
  ],
)

export const scriptStepRunOutputs = pgTable(
  'script_step_run_outputs',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    stepRunId: text('step_run_id').notNull().references(() => scriptStepRuns.id, { onDelete: 'cascade' }),
    documentId: text('document_id').notNull().references(() => scriptDocuments.id),
    episodeId: text('episode_id').references(() => scriptEpisodes.id),
    sectionId: text('section_id').notNull(),
    mode: text('mode').$type<'replace' | 'transform'>().notNull(),
    proposalId: text('proposal_id').references(() => scriptDocumentProposals.id),
    appliedVersion: integer('applied_version'),
    status: text('status').$type<ScriptStepRunOutputStatus>().notNull().default('pending'),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_step_run_outputs_target_uidx').on(table.stepRunId, table.documentId, table.sectionId),
    index('script_step_run_outputs_step_idx').on(table.stepRunId, table.status),
    index('script_step_run_outputs_document_idx').on(table.documentId, table.appliedVersion),
    index('script_step_outputs_proposal_reference_idx').on(table.proposalId),
  ],
)

export const scriptSessionMessages = pgTable(
  'script_session_messages',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    sessionId: text('session_id').notNull().references(() => scriptSessions.id),
    sequence: integer('sequence').notNull(),
    kind: text('kind').$type<ScriptSessionMessageKind>().notNull(),
    role: text('role').$type<ScriptSessionMessageRole>().notNull(),
    body: jsonb('body').$type<ScriptSessionMessageBody>().notNull(),
    stepRunId: text('step_run_id').references(() => scriptStepRuns.id),
    authoredByUserId: text('authored_by_user_id').references(() => users.id),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_session_messages_seq_uidx').on(table.sessionId, table.sequence),
    index('script_messages_proposal_ids_idx').using('gin', sql`(${table.body}->'proposalIds')`),
    index('script_messages_artifacts_idx').using('gin', sql`(${table.body}->'artifacts')`),
    index('script_session_messages_list_idx').on(table.sessionId, table.createdAt, table.id),
    index('script_session_messages_checkpoint_idx').on(table.accountId, sql`(${table.body}->'inputScope'->>'checkpointId')`),
  ],
)

// The cursor survives event pruning. Never derive a new sequence from retained rows.
export const scriptEventStreams = pgTable('script_event_streams', {
  scriptId: text('script_id').primaryKey().references(() => scripts.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull().references(() => accounts.id),
  lastSequence: integer('last_sequence').notNull().default(0),
  replayFloor: integer('replay_floor').notNull().default(0),
  epoch: text('epoch').notNull(),
}, table => [check('script_event_streams_check', sql`${table.lastSequence} >= ${table.replayFloor} and ${table.replayFloor} >= 0`)])

/** Replaceable observations have no durable event sequence of their own. */
/** Outbox: a successful step and its indexing intent commit together. */
export const scriptCastSyncJobs = pgTable('script_cast_sync_jobs', {
  stepRunId: text('step_run_id').primaryKey(),
  stageRunId: text('stage_run_id').notNull(),
  accountId: text('account_id').notNull(),
  scriptId: text('script_id').notNull().references(() => scripts.id, { onDelete: 'cascade' }),
  reason: text('reason').$type<'stage_result' | 'intermediate' | 'recovery'>().notNull(),
  status: text('status').$type<'pending' | 'running' | 'done'>().notNull().default('pending'),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  leaseToken: text('lease_token'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  ...timestamps(),
}, table => [
  foreignKey({ columns: [table.stepRunId, table.stageRunId, table.accountId],
    foreignColumns: [scriptStepRuns.id, scriptStepRuns.stageRunId, scriptStepRuns.accountId], name: 'script_cast_jobs_owner_fk' }).onDelete('cascade'),
  foreignKey({ columns: [table.stageRunId, table.scriptId, table.accountId],
    foreignColumns: [scriptStageRuns.id, scriptStageRuns.scriptId, scriptStageRuns.accountId], name: 'script_cast_jobs_script_owner_fk' }).onDelete('cascade'),
  index('script_cast_jobs_pending_idx').on(table.availableAt, table.stepRunId).where(sql`${table.status} = 'pending'`),
  index('script_cast_jobs_lease_idx').on(table.leaseUntil, table.stepRunId).where(sql`${table.status} = 'running'`),
])

export const scriptModelProgress = pgTable('script_model_progress', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  scriptId: text('script_id').notNull().references(() => scripts.id, { onDelete: 'cascade' }),
  stageRunId: text('stage_run_id').notNull(),
  stepRunId: text('step_run_id').notNull(),
  modelCallId: text('model_call_id').notNull(),
  sequence: integer('sequence').notNull(),
  callStartedAt: timestamp('call_started_at', { withTimezone: true }).notNull(),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
  finished: boolean('finished').notNull(),
  progress: jsonb('progress').$type<import('@mina/contracts/schemas/model-call').ModelCallProgress>().notNull(),
  ...timestamps(),
}, table => [
  foreignKey({ columns: [table.stepRunId, table.stageRunId, table.accountId], foreignColumns: [scriptStepRuns.id, scriptStepRuns.stageRunId, scriptStepRuns.accountId], name: 'script_model_progress_owner_fk' }).onDelete('cascade'),
  uniqueIndex('script_model_progress_call_uidx').on(table.stepRunId, table.modelCallId),
  index('script_model_progress_list_idx').on(table.accountId, table.scriptId, table.updatedAt, table.id),
  index('script_model_progress_retention_idx').on(table.createdAt, table.id),
])

export const scriptRunEvents = pgTable(
  'script_run_events',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    scriptId: text('script_id').notNull().references(() => scripts.id),
    sequence: integer('sequence').notNull(),
    type: text('type').$type<ScriptRunEventType>().notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('script_run_events_seq_uidx').on(table.scriptId, table.sequence),
    index('script_run_events_list_idx').on(table.scriptId, table.sequence),
    index('script_events_proposal_ids_idx').using('gin', sql`(${table.payload}->'proposalIds')`),
    index('script_run_events_retention_idx').on(table.createdAt, table.scriptId, table.sequence),
    index('script_run_events_progress_snapshot_idx').on(table.accountId, table.scriptId,
      sql`(${table.payload}->>'stepRunId')`, sql`coalesce(${table.payload}->>'modelCallId', ${table.id})`, table.sequence.desc())
      .where(sql`${table.type} = 'step.delta' and coalesce(${table.payload}->>'phase','') = 'model_progress'`),
  ],
)

export const scriptLlmCalls = pgTable(
  'script_llm_calls',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    scriptId: text('script_id').notNull().references(() => scripts.id),
    stepRunId: text('step_run_id').references(() => scriptStepRuns.id, { onDelete: 'cascade' }),
    purpose: text('purpose').$type<'creative' | 'author_reply' | 'character_extract' | 'step' | 'router' | 'judge' | 'selection' | 'revision' | 'extract'>().notNull(),
    attempt: integer('attempt').notNull().default(1),
    credentialSource: text('credential_source').$type<CredentialSource>().notNull().default('system'),
    credentialVersionId: text('credential_version_id'),
    modelTier: text('model_tier').$type<ScriptModelTier>().notNull(),
    providerName: text('provider_name').notNull(),
    modelId: text('model_id'),
    requestSystem: text('request_system').notNull(),
    requestDetailsExpiredAt: timestamp('request_details_expired_at', { withTimezone: true }),
    diagnosticDetailsExpiredAt: timestamp('diagnostic_details_expired_at', { withTimezone: true }),
    requestMessages: jsonb('request_messages').$type<Array<{ role: string; content: string }>>().notNull(),
    responseText: text('response_text').notNull(),
    finishReason: text('finish_reason'),
    diagnostics: jsonb('diagnostics').$type<ModelCallDiagnostics>(),
    inputTokens: integer('input_tokens'),
    cachedTokens: integer('cached_tokens'),
    outputTokens: integer('output_tokens'),
    durationMs: integer('duration_ms').notNull(),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
    ...timestamps(),
  },
  (table) => [
    index('script_llm_calls_step_idx').on(table.stepRunId, table.startedAt),
    index('script_llm_calls_retention_idx').on(table.startedAt, table.id).where(sql`${table.requestDetailsExpiredAt} is null and ${table.finishReason} is not null and ${table.finishReason} <> 'pending'`),
    index('script_llm_calls_diagnostic_retention_idx').on(table.startedAt, table.id).where(sql`${table.diagnosticDetailsExpiredAt} is null and ${table.diagnostics} is not null and ${table.finishReason} is not null and ${table.finishReason} <> 'pending'`),
    index('script_llm_calls_account_idx').on(table.accountId, table.startedAt),
    foreignKey({
      columns: [table.credentialVersionId, table.accountId],
      foreignColumns: [aiProviderCredentialVersions.id, aiProviderCredentialVersions.accountId],
      name: 'script_llm_calls_credential_version_owner_fk',
    }),
    check(
      'script_llm_calls_credential_binding_check',
      sql`${table.credentialSource} = 'user' or ${table.credentialVersionId} is null`,
    ),
  ],
)

export const scriptLlmCallPayloads = pgTable('script_llm_call_payloads', {
  callId: text('call_id').primaryKey().references(() => scriptLlmCalls.id, { onDelete: 'cascade' }),
  requestSystem: text('request_system').notNull(),
  requestMessages: jsonb('request_messages').$type<Array<{ role: string; content: string }>>().notNull(),
  responseText: text('response_text').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('script_llm_payloads_created_idx').on(table.createdAt, table.callId)])

/** Durable script output kept after request diagnostics expire. */
export const scriptLlmCallResults = pgTable('script_llm_call_results', {
  callId: text('call_id').primaryKey().references(() => scriptLlmCalls.id, { onDelete: 'cascade' }),
  responseText: text('response_text').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('script_llm_results_created_idx').on(table.createdAt, table.callId)])

/** Platform overrides and revision tombstones; provider API keys are encrypted separately. */
export const systemSettings = pgTable('system_settings', {
  key: text('key').primaryKey(),
  config: jsonb('config').$type<MoguReferralConfig | AccountGenerationDefaultsConfig | SystemProviderConfig | BrowserAccessConfig | RuntimeTuningConfig | InvitePolicyConfig | MembershipAccessConfig | { enabled: boolean }>(),
  secret: jsonb('secret').$type<SealedSecret>(),
  revision: integer('revision').notNull(),
  updatedByUserId: text('updated_by_user_id').references(() => users.id),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const styleLibraryTemplates = pgTable(
  'style_library_templates',
  {
    id: text('id').primaryKey(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    summary: text('summary').notNull(),
    imageProfile: jsonb('image_profile').$type<StylePromptProfile>().notNull(),
    videoProfile: jsonb('video_profile').$type<StylePromptProfile>().notNull(),
    referenceNotes: jsonb('reference_notes').$type<string[]>().notNull().default([]),
    coverUrl: text('cover_url'),
    previewUrls: jsonb('preview_urls').$type<string[]>().notNull().default([]),
    status: text('status').$type<StyleLibraryStatus>().notNull().default('draft'),
    visible: boolean('visible').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    updatedByUserId: text('updated_by_user_id').references(() => users.id),
    ...timestamps(),
  },
  // Constraint names follow db:upgrade:style-library, which created them inline.
  table => [
    unique('style_library_templates_slug_key').on(table.slug),
    check('style_library_templates_status_check', sql`${table.status} in ('draft', 'published', 'archived')`),
    index('style_library_templates_visibility_idx').on(table.status, table.visible, table.sortOrder, table.id),
  ],
)

export const styleLibraryTags = pgTable('style_library_tags', {
  id: text('id').primaryKey(),
  key: text('key').notNull(),
  label: text('label').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  ...timestamps(),
}, table => [unique('style_library_tags_key_key').on(table.key)])

export const styleLibraryTemplateTags = pgTable('style_library_template_tags', {
  templateId: text('template_id').notNull().references(() => styleLibraryTemplates.id, { onDelete: 'cascade' }),
  tagId: text('tag_id').notNull().references(() => styleLibraryTags.id, { onDelete: 'cascade' }),
}, table => [primaryKey({ columns: [table.templateId, table.tagId], name: 'style_library_template_tags_pkey' }), index('style_library_template_tags_tag_idx').on(table.tagId)])

export const styleLibraryTemplateMedia = pgTable('style_library_template_media', {
  templateId: text('template_id').notNull().references(() => styleLibraryTemplates.id, { onDelete: 'cascade' }),
  mediaObjectId: text('media_object_id').notNull().references(() => mediaObjects.id),
  role: text('role').$type<StyleLibraryMediaRole>().notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.templateId, table.mediaObjectId], name: 'style_library_template_media_pkey' }),
  check('style_library_template_media_role_check', sql`${table.role} in ('cover', 'preview')`),
  index('style_library_template_media_media_idx').on(table.mediaObjectId),
])

export const systemModelOptions = pgTable('system_model_options', {
  provider: text('provider').$type<SystemProvider>().notNull(),
  capability: text('capability').$type<SystemModelOption['capability']>().notNull(),
  modelId: text('model_id').notNull(),
  label: text('label').notNull(),
  origin: text('origin').$type<SystemModelOption['origin']>().notNull(),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.provider, table.capability, table.modelId] })])

/**
 * The platform's language-model catalogue, keyed by official model id (docs/design/language-models).
 * Built-in rows are written on first use and can be edited or disabled, never deleted.
 */
export const languageModels = pgTable('language_models', {
  id: text('id').primaryKey(),
  displayName: text('display_name'),
  vendor: text('vendor'),
  pick: text('pick').$type<LanguageModelPick>(),
  vision: boolean('vision'),
  /** Reads video as input; null when not known. */
  video: boolean('video'),
  audio: boolean('audio'),
  price: jsonb('price').$type<LanguageModelPrice>(),
  note: text('note'),
  relayNames: jsonb('relay_names').$type<LanguageModelRelayNames>().notNull().default({}),
  defaultFor: jsonb('default_for').$type<AiUpstream[]>().notNull().default([]),
  /** Offered to people on the platform's AI. */
  platform: boolean('platform').notNull().default(false),
  enabled: boolean('enabled').notNull().default(true),
  origin: text('origin').$type<'builtin' | 'custom'>().notNull(),
  position: integer('position').notNull(),
  updatedByUserId: text('updated_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * The creative market (docs/design/creative-market). Listings, versions and purchases are small
 * rows; package prompts live only in `market_contents`, addressed by their hash and never read by
 * a list. A purchase is the licence and the order in one row.
 */
export const marketTags = pgTable('market_tags', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull(),
  nameZhHans: text('name_zh_hans').notNull(),
  nameEn: text('name_en').notNull(),
  scope: text('scope').$type<MarketTagScope>().notNull().default('both'),
  sortOrder: integer('sort_order').notNull().default(0),
  /** Disabled instead of deleted, so tag ids kept on listings never dangle. */
  enabled: boolean('enabled').notNull().default(true),
  ...timestamps(),
}, table => [uniqueIndex('market_tags_slug_uidx').on(table.slug)])

/** Immutable package prompts, addressed by content hash: a version that changes only its page reuses the row. */
export const marketContents = pgTable('market_contents', {
  id: text('id').primaryKey(),
  kind: text('kind').$type<MarketKind>().notNull(),
  locale: text('locale').$type<MarketLocale>().notNull(),
  formatVersion: integer('format_version').notNull().default(1),
  /** The platform structure the content was written against (script method schema, studio chain catalogue). */
  structureTag: text('structure_tag').notNull(),
  moduleCount: integer('module_count').notNull(),
  coverage: jsonb('coverage').$type<MarketCoverage>().notNull(),
  byteSize: integer('byte_size').notNull(),
  content: jsonb('content').$type<MarketContent>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const marketListings = pgTable('market_listings', {
  id: text('id').primaryKey(),
  sellerAccountId: text('seller_account_id').notNull().references(() => accounts.id),
  kind: text('kind').$type<MarketKind>().notNull(),
  /** The current version's language; null until the first submission. */
  locale: text('locale').$type<MarketLocale>(),
  status: text('status').$type<MarketListingStatus>().notNull().default('draft'),
  visibility: text('visibility').$type<MarketVisibility>().notNull().default('hidden'),
  priceCredits: integer('price_credits').notNull().default(0),
  currentVersionId: text('current_version_id'),
  pendingVersionId: text('pending_version_id'),
  versionSeq: integer('version_seq').notNull().default(0),
  /** The listing form as the seller left it; submitting freezes it into a version. */
  draft: jsonb('draft').$type<MarketDraft>().notNull().default({}),
  // Projection of the current approved version, read by cards without touching versions.
  title: text('title').notNull().default(''),
  summary: text('summary').notNull().default(''),
  coverCardMediaId: text('cover_card_media_id'),
  coverHeroMediaId: text('cover_hero_media_id'),
  tagIds: text('tag_ids').array().notNull().default(sql`ARRAY[]::text[]`),
  featuredRank: integer('featured_rank'),
  featuredNote: text('featured_note'),
  // Display counters; ranking keys are refreshed from daily stats, never by a purchase.
  salesCount: integer('sales_count').notNull().default(0),
  popularity30d: integer('popularity_30d').notNull().default(0),
  ratingSum: integer('rating_sum').notNull().default(0),
  ratingCount: integer('rating_count').notNull().default(0),
  ratingScore: numeric('rating_score', { precision: 6, scale: 4 }).notNull().default('0'),
  /** Ownership evidence: set once at the first approval, never changed. */
  firstPublishedAt: timestamp('first_published_at', { withTimezone: true }),
  lastVersionAt: timestamp('last_version_at', { withTimezone: true }),
  delistedAt: timestamp('delisted_at', { withTimezone: true }),
  /** Seller-only list organization; never changes buyer access or moderation state. */
  sellerArchivedAt: timestamp('seller_archived_at', { withTimezone: true }),
  suspendedAt: timestamp('suspended_at', { withTimezone: true }),
  removedAt: timestamp('removed_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  check('market_listings_price_check', sql`${table.priceCredits} >= 0`),
  check('market_listings_rating_check', sql`${table.ratingCount} >= 0 and ${table.ratingSum} between ${table.ratingCount} and ${table.ratingCount} * 5`),
  index('market_listings_popular_idx').on(table.kind, sql`${table.popularity30d} desc`, sql`${table.id} desc`).where(sql`${table.status} = 'published'`),
  index('market_listings_latest_idx').on(table.kind, sql`${table.lastVersionAt} desc`, sql`${table.id} desc`).where(sql`${table.status} = 'published'`),
  index('market_listings_rating_idx').on(table.kind, sql`${table.ratingScore} desc`, sql`${table.id} desc`).where(sql`${table.status} = 'published'`),
  index('market_listings_featured_idx').on(table.kind, table.featuredRank, table.id).where(sql`${table.status} = 'published' and ${table.featuredRank} is not null`),
  index('market_listings_tags_idx').using('gin', table.tagIds).where(sql`${table.status} = 'published'`),
  index('market_listings_seller_idx').on(table.sellerAccountId, sql`${table.updatedAt} desc`, sql`${table.id} desc`),
  index('market_listings_seller_archive_idx').on(table.sellerAccountId, sql`(${table.sellerArchivedAt} is not null)`, sql`${table.updatedAt} desc`, sql`${table.id} desc`),
  index('market_listings_status_idx').on(table.status, sql`${table.updatedAt} desc`, sql`${table.id} desc`),
])

export const marketListingVersions = pgTable('market_listing_versions', {
  id: text('id').primaryKey(),
  listingId: text('listing_id').notNull().references(() => marketListings.id),
  versionNo: integer('version_no').notNull(),
  status: text('status').$type<MarketVersionStatus>().notNull(),
  contentId: text('content_id').notNull().references(() => marketContents.id),
  /** The seller's package the content was frozen from; a record only. */
  sourcePackageId: text('source_package_id').notNull(),
  originListingId: text('origin_listing_id'),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  description: text('description').notNull(),
  coverCardMediaId: text('cover_card_media_id').notNull(),
  coverHeroMediaId: text('cover_hero_media_id').notNull(),
  coverTemplate: jsonb('cover_template').$type<MarketCoverTemplate>(),
  tagIds: text('tag_ids').array().notNull().default(sql`ARRAY[]::text[]`),
  trialScope: jsonb('trial_scope').$type<MarketTrialScope>().notNull(),
  examples: jsonb('examples').$type<MarketExample[]>().notNull().default([]),
  changelog: text('changelog').notNull().default(''),
  submittedByUserId: text('submitted_by_user_id').references(() => users.id),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull(),
  reviewedByUserId: text('reviewed_by_user_id').references(() => users.id),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  rejectReason: text('reject_reason'),
  ...timestamps(),
}, table => [
  uniqueIndex('market_listing_versions_no_uidx').on(table.listingId, table.versionNo),
  uniqueIndex('market_listing_versions_pending_uidx').on(table.listingId).where(sql`${table.status} = 'pending'`),
  index('market_listing_versions_queue_idx').on(table.submittedAt, table.id).where(sql`${table.status} = 'pending'`),
  index('market_listing_versions_content_idx').on(table.contentId),
])

/** A licence and its order in one row: one per buyer and listing, so ownership is one index lookup. */
export const marketPurchases = pgTable('market_purchases', {
  id: text('id').primaryKey(),
  orderNo: text('order_no').notNull(),
  listingId: text('listing_id').notNull().references(() => marketListings.id),
  versionId: text('version_id').notNull(),
  buyerAccountId: text('buyer_account_id').notNull().references(() => accounts.id),
  buyerUserId: text('buyer_user_id').references(() => users.id),
  sellerAccountId: text('seller_account_id').notNull().references(() => accounts.id),
  price: numeric('price', { precision: 16, scale: 6 }).notNull(),
  commissionBps: integer('commission_bps').notNull(),
  commissionAmount: numeric('commission_amount', { precision: 16, scale: 6 }).notNull(),
  sellerAmount: numeric('seller_amount', { precision: 16, scale: 6 }).notNull(),
  status: text('status').$type<MarketPurchaseStatus>().notNull().default('active'),
  settlementStatus: text('settlement_status').$type<MarketSettlementStatus>().notNull(),
  settleAt: timestamp('settle_at', { withTimezone: true }),
  settledAt: timestamp('settled_at', { withTimezone: true }),
  refundAmount: numeric('refund_amount', { precision: 16, scale: 6 }).notNull().default('0'),
  clawbackAmount: numeric('clawback_amount', { precision: 16, scale: 6 }).notNull().default('0'),
  /** What a refund after settlement could not take back from the seller. */
  platformAbsorbed: numeric('platform_absorbed', { precision: 16, scale: 6 }).notNull().default('0'),
  refundedAt: timestamp('refunded_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokeReason: text('revoke_reason'),
  riskFlags: text('risk_flags').$type<MarketRiskFlag>().array().notNull().default(sql`ARRAY[]::text[]`),
  /** Counted by rankings: a sale without risk flags. */
  ranked: boolean('ranked').notNull().default(true),
  ...timestamps(),
}, table => [
  check('market_purchases_amount_check', sql`${table.price} >= 0 and ${table.commissionAmount} >= 0 and ${table.sellerAmount} >= 0 and ${table.commissionAmount} + ${table.sellerAmount} = ${table.price} and ${table.refundAmount} <= ${table.price}`),
  uniqueIndex('market_purchases_buyer_listing_uidx').on(table.buyerAccountId, table.listingId),
  uniqueIndex('market_purchases_order_no_uidx').on(table.orderNo),
  index('market_purchases_buyer_idx').on(table.buyerAccountId, sql`${table.createdAt} desc`, sql`${table.id} desc`),
  index('market_purchases_seller_idx').on(table.sellerAccountId, sql`${table.createdAt} desc`, sql`${table.id} desc`),
  index('market_purchases_seller_pending_idx').on(table.sellerAccountId).where(sql`${table.settlementStatus} = 'pending'`),
  index('market_purchases_settle_idx').on(table.settleAt, table.id).where(sql`${table.settlementStatus} = 'pending'`),
  index('market_purchases_listing_idx').on(table.listingId, sql`${table.createdAt} desc`, sql`${table.id} desc`),
  index('market_purchases_created_idx').on(sql`${table.createdAt} desc`, sql`${table.id} desc`),
])

export const marketReviews = pgTable('market_reviews', {
  id: text('id').primaryKey(),
  listingId: text('listing_id').notNull().references(() => marketListings.id),
  purchaseId: text('purchase_id').notNull().references(() => marketPurchases.id),
  authorAccountId: text('author_account_id').notNull().references(() => accounts.id),
  authorUserId: text('author_user_id').references(() => users.id),
  rating: smallint('rating').notNull(),
  body: text('body').notNull().default(''),
  sellerReply: text('seller_reply'),
  sellerRepliedAt: timestamp('seller_replied_at', { withTimezone: true }),
  status: text('status').$type<'visible' | 'hidden'>().notNull().default('visible'),
  hiddenReason: text('hidden_reason'),
  /** Counted in the listing's rating: visible and backed by an active licence. */
  counted: boolean('counted').notNull().default(true),
  editedAt: timestamp('edited_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  check('market_reviews_rating_check', sql`${table.rating} between 1 and 5`),
  check('market_reviews_length_check', sql`char_length(${table.body}) <= 500 and (${table.sellerReply} is null or char_length(${table.sellerReply}) <= 500)`),
  uniqueIndex('market_reviews_purchase_uidx').on(table.purchaseId),
  index('market_reviews_listing_idx').on(table.listingId, sql`${table.createdAt} desc`, sql`${table.id} desc`).where(sql`${table.status} = 'visible'`),
])

export const marketReports = pgTable('market_reports', {
  id: text('id').primaryKey(),
  targetType: text('target_type').$type<MarketReportTarget>().notNull(),
  targetId: text('target_id').notNull(),
  listingId: text('listing_id').notNull().references(() => marketListings.id),
  reporterAccountId: text('reporter_account_id').notNull().references(() => accounts.id),
  reporterUserId: text('reporter_user_id').references(() => users.id),
  reason: text('reason').$type<MarketReportReason>().notNull(),
  details: text('details').notNull().default(''),
  evidenceListingId: text('evidence_listing_id'),
  status: text('status').$type<MarketReportStatus>().notNull().default('open'),
  action: text('action').$type<MarketReportAction>(),
  resolution: text('resolution'),
  handledByUserId: text('handled_by_user_id').references(() => users.id),
  handledAt: timestamp('handled_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  index('market_reports_queue_idx').on(table.status, table.createdAt, table.id),
  uniqueIndex('market_reports_open_uidx').on(table.reporterAccountId, table.targetType, table.targetId).where(sql`${table.status} = 'open'`),
  index('market_reports_reporter_idx').on(table.reporterAccountId, sql`${table.createdAt} desc`, sql`${table.id} desc`),
  index('market_reports_listing_idx').on(table.listingId, sql`${table.createdAt} desc`),
])

/** Trial turns per account and listing, counted by one conditional upsert. */
export const marketTrialUsage = pgTable('market_trial_usage', {
  accountId: text('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  listingId: text('listing_id').notNull().references(() => marketListings.id),
  turnsUsed: integer('turns_used').notNull().default(0),
  firstUsedAt: timestamp('first_used_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.accountId, table.listingId] }),
  index('market_trial_usage_first_used_idx').on(table.firstUsedAt),
])

/** Per listing and UTC day, written in the same transaction as the sale, refund or first trial. */
export const marketListingDailyStats = pgTable('market_listing_daily_stats', {
  day: date('day', { mode: 'string' }).notNull(),
  listingId: text('listing_id').notNull().references(() => marketListings.id),
  sellerAccountId: text('seller_account_id').notNull(),
  kind: text('kind').$type<MarketKind>().notNull(),
  orders: integer('orders').notNull().default(0),
  rankedOrders: integer('ranked_orders').notNull().default(0),
  freeClaims: integer('free_claims').notNull().default(0),
  gross: numeric('gross', { precision: 16, scale: 6 }).notNull().default('0'),
  commission: numeric('commission', { precision: 16, scale: 6 }).notNull().default('0'),
  sellerIncome: numeric('seller_income', { precision: 16, scale: 6 }).notNull().default('0'),
  refunds: integer('refunds').notNull().default(0),
  refundAmount: numeric('refund_amount', { precision: 16, scale: 6 }).notNull().default('0'),
  trialAccounts: integer('trial_accounts').notNull().default(0),
}, table => [
  primaryKey({ columns: [table.day, table.listingId] }),
  index('market_listing_daily_stats_listing_idx').on(table.listingId, table.day),
  index('market_listing_daily_stats_seller_idx').on(table.sellerAccountId, table.day),
])

/** Every administrator action on the market; append-only, small fields only. */
export const marketModerationEvents = pgTable('market_moderation_events', {
  id: text('id').primaryKey(),
  actorUserId: text('actor_user_id').references(() => users.id),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  listingId: text('listing_id'),
  reason: text('reason'),
  before: jsonb('before').$type<Record<string, unknown>>(),
  after: jsonb('after').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  index('market_moderation_events_listing_idx').on(table.listingId, sql`${table.createdAt} desc`),
  index('market_moderation_events_created_idx').on(sql`${table.createdAt} desc`, sql`${table.id} desc`),
])

export * from './knowledge-schema'
export * from './product-help-schema'

export const storyAssetImageReceipts = pgTable('story_asset_image_receipts', {
  accountId: text('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  planId: text('plan_id').notNull(),
  identityKey: text('identity_key').notNull(),
  nodeId: text('node_id').notNull(),
  lastJobId: bigint('last_job_id', { mode: 'number' }).notNull(),
  status: text('status').notNull(),
  reason: text('reason'),
}, table => [primaryKey({ columns: [table.accountId, table.planId, table.identityKey, table.nodeId] })])

/** Private image synchronization work. Task status and resources remain authoritative. */
export const storyAssetImageSyncJobs = pgTable('story_asset_image_sync_jobs', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  runId: text('run_id').notNull(),
  nodeId: text('node_id').notNull(),
  taskId: text('task_id').notNull(),
  assetId: text('asset_id').notNull(),
  variantId: text('variant_id').notNull(),
  renderKey: text('render_key').notNull(),
  planId: text('plan_id'),
  identityKey: text('identity_key'),
  candidate: boolean('candidate').notNull().default(false),
  dismissed: integer('dismissed').array().notNull().default([]),
  profile: jsonb('profile').$type<StoryAssetImageProfile>(),
  selectionVersion: integer('selection_version').notNull(),
  isPrimary: boolean('is_primary').notNull(),
  /** The person asked for this image to replace the state's main image, theirs included. */
  replacePrimary: boolean('replace_primary').notNull().default(false),
  eligible: boolean('eligible').notNull(),
  status: text('status').$type<'pending' | 'waiting' | 'ready' | 'retry' | 'done' | 'skipped'>().notNull().default('pending'),
  reason: text('reason'),
  attempts: integer('attempts').notNull().default(0),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  ...timestamps(),
}, table => [
  uniqueIndex('story_asset_image_sync_jobs_run_node_uidx').on(table.runId, table.nodeId),
  index('story_asset_image_sync_jobs_task_idx').on(table.taskId)
    .where(sql`${table.status} in ('pending', 'waiting')`),
  index('story_asset_image_sync_jobs_ready_idx').on(table.availableAt, table.id)
    .where(sql`${table.status} in ('ready', 'retry')`),
  index('story_asset_image_sync_jobs_primary_idx').on(table.variantId, table.id).where(sql`${table.isPrimary}`),
  index('story_asset_image_sync_jobs_plan_idx').on(table.accountId, table.planId, table.identityKey),
  index('story_asset_image_sync_jobs_cleanup_idx').on(table.updatedAt, table.id)
    .where(sql`${table.status} in ('done', 'skipped')`),
])
