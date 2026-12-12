/** Defines persistence boundaries for logical BYOK credentials and immutable versions. */
import type { ModelEndpointLimits } from '@mina/contracts/schemas/model-call'
import type {
  AiCapability,
  AiCredentialProvider,
  AiCredentialPublicProviderConfig,
  AiCredentialState,
  AiCredentialVerificationStatus,
  CredentialSource,
} from '@mina/contracts/modules/ai-credentials'

import type { SealedSecret } from '../../lib/crypto/secret-box'
import type { AiCredentialAuditAction } from '../../db/schema'

export interface StoredAiCredentialVersion {
  id: string
  accountId: string
  credentialId: string
  baseUrl?: string
  sealedSecret: SealedSecret
  keyPreview: string
  providerConfig: AiCredentialPublicProviderConfig
  verificationStatus: AiCredentialVerificationStatus
  lastVerifiedAt?: string
  lastErrorCode?: string
  lastUsedAt?: string
  revokedAt?: string
  createdAt: string
}

export interface StoredAiCredential {
  id: string
  accountId: string
  capability: AiCapability
  provider: AiCredentialProvider
  /** The connections one all-in-one relay key opened together, managed as one. */
  bundleId?: string
  label: string
  currentVersionId: string
  state: AiCredentialState
  /** Share of the capability's traffic among the account's connections; 0 is standby. */
  weight: number
  /** Language connections: what the author said about the model; independent of the key's version. */
  limits?: ModelEndpointLimits
  currentVersion: StoredAiCredentialVersion
  createdAt: string
  updatedAt: string
}

export interface StoredAiCapabilitySetting {
  accountId: string
  capability: AiCapability
  source: CredentialSource
  revision: number
  createdAt: string
  updatedAt: string
}

export interface CredentialAuditInput {
  id: string
  accountId: string
  actorUserId?: string
  action: AiCredentialAuditAction
  credentialId?: string
  credentialVersionId?: string
  outcome: 'succeeded' | 'failed'
  requestIp?: string
  userAgent?: string
  metadata: Record<string, unknown>
  createdAt: string
}

export interface CreateStoredCredentialInput {
  credential: Omit<StoredAiCredential, 'currentVersion' | 'createdAt' | 'updatedAt'> & {
    createdAt: string
    updatedAt: string
  }
  version: StoredAiCredentialVersion
  activate: boolean
  audit: CredentialAuditInput
}

export interface RotateStoredCredentialInput {
  accountId: string
  credentialId: string
  label?: string
  weight?: number
  limits?: ModelEndpointLimits
  version?: StoredAiCredentialVersion
  audit: CredentialAuditInput
}

/** Why a pool change was refused; `undefined` results mean the row was not found. */
export type PoolUpdateResult =
  | { status: 'saved'; setting: StoredAiCapabilitySetting }
  | { status: 'conflict' }
  /** `user` was chosen, or kept, with no connection left that could serve it. */
  | { status: 'empty_pool' }
  | { status: 'unknown_credential' }

export interface AiCredentialsRepository {
  appendAudit(input: CredentialAuditInput): Promise<void>
  reserveVerificationAttempt(input: {
    audit: CredentialAuditInput
    limit: number
    since: string
  }): Promise<boolean>
  completeVerificationAttempt(input: {
    accountId: string
    auditId: string
    metadata: Record<string, unknown>
    outcome: 'succeeded' | 'failed'
  }): Promise<void>
  create(input: CreateStoredCredentialInput): Promise<StoredAiCredential>
  /** Several connections at once, all or none: one all-in-one relay key opening every use. */
  createMany(inputs: readonly CreateStoredCredentialInput[]): Promise<StoredAiCredential[]>
  /** Rotates several connections in one transaction; `undefined` entries were missing. */
  rotateMany(inputs: readonly RotateStoredCredentialInput[]): Promise<(StoredAiCredential | undefined)[]>
  /** `selected`: the last usable connection of a capability that is set to use the account's connections. */
  delete(input: {
    accountId: string
    capability: AiCapability
    credentialId: string
    audit: CredentialAuditInput
  }): Promise<'deleted' | 'selected' | 'not_found'>
  findById(accountId: string, credentialId: string): Promise<StoredAiCredential | undefined>
  findPinned(input: {
    accountId: string
    capability: AiCapability
    provider: AiCredentialProvider
    versionId: string
  }): Promise<StoredAiCredential | undefined>
  getSetting(accountId: string, capability: AiCapability): Promise<StoredAiCapabilitySetting | undefined>
  /**
   * The capability's setting and its usable connections — active, current version neither revoked
   * nor invalid — oldest first, which is also the order standby connections are tried in.
   */
  getPool(accountId: string, capability: AiCapability): Promise<{
    setting?: StoredAiCapabilitySetting
    members: StoredAiCredential[]
  }>
  list(accountId: string): Promise<StoredAiCredential[]>
  listSettings(accountId: string): Promise<StoredAiCapabilitySetting[]>
  markVersionAuthFailure(versionId: string, errorCode: string, now: string): Promise<void>
  markVersionVerificationFailure(versionId: string, errorCode: string, now: string): Promise<void>
  markVersionSuccess(versionId: string, now: string): Promise<void>
  /**
   * `undefined` when the credential is missing, or when it is the last usable connection of a
   * capability set to use the account's connections and no switch to the platform was given.
   */
  retire(input: {
    accountId: string
    capability: AiCapability
    credentialId: string
    switchToSystem: boolean
    audit: CredentialAuditInput
  }): Promise<StoredAiCredential | undefined>
  /** Brings a retired connection back; `undefined` when it is missing or not retired. */
  restore(input: {
    accountId: string
    credentialId: string
    audit: CredentialAuditInput
  }): Promise<StoredAiCredential | undefined>
  revokeCurrent(input: {
    accountId: string
    credentialId: string
    credentialVersionId: string
    audit: CredentialAuditInput
    now: string
  }): Promise<StoredAiCredential | undefined>
  rotate(input: RotateStoredCredentialInput): Promise<StoredAiCredential | undefined>
  updateSetting(input: {
    accountId: string
    capability: AiCapability
    source: CredentialSource
    /** Credential id → new weight, applied in the same transaction. */
    weights?: Record<string, number>
    expectedRevision: number
    audit: CredentialAuditInput
  }): Promise<PoolUpdateResult>
}
