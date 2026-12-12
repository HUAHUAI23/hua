/** Persists BYOK logical credentials, immutable versions, settings, and audits in PostgreSQL. */
import type { AiCapability } from '@mina/contracts/modules/ai-credentials'
import { and, asc, desc, eq, gte, inArray, isNull, ne, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import {
  accountAiCapabilitySettings,
  aiCredentialAuditEvents,
  aiProviderCredentials,
  aiProviderCredentialVersions,
} from '../../db/schema'
import type {
  AiCredentialsRepository,
  CreateStoredCredentialInput,
  CredentialAuditInput,
  PoolUpdateResult,
  RotateStoredCredentialInput,
  StoredAiCapabilitySetting,
  StoredAiCredential,
  StoredAiCredentialVersion,
} from './ai-credentials.repository'

type CredentialRow = typeof aiProviderCredentials.$inferSelect
type VersionRow = typeof aiProviderCredentialVersions.$inferSelect
type SettingRow = typeof accountAiCapabilitySettings.$inferSelect

const toIso = (value: Date): string => value.toISOString()
const toDate = (value: string): Date => new Date(value)

const versionFromRow = (row: VersionRow): StoredAiCredentialVersion => ({
  id: row.id,
  accountId: row.accountId,
  credentialId: row.credentialId,
  ...(row.baseUrl ? { baseUrl: row.baseUrl } : {}),
  sealedSecret: {
    authTag: row.secretAuthTag,
    ciphertext: row.secretCiphertext,
    iv: row.secretIv,
    keyVersion: row.encryptionKeyVersion,
  },
  keyPreview: row.keyPreview,
  providerConfig: row.providerConfig,
  verificationStatus: row.verificationStatus,
  ...(row.lastVerifiedAt ? { lastVerifiedAt: toIso(row.lastVerifiedAt) } : {}),
  ...(row.lastErrorCode ? { lastErrorCode: row.lastErrorCode } : {}),
  ...(row.lastUsedAt ? { lastUsedAt: toIso(row.lastUsedAt) } : {}),
  ...(row.revokedAt ? { revokedAt: toIso(row.revokedAt) } : {}),
  createdAt: toIso(row.createdAt),
})

const credentialFromRows = (credential: CredentialRow, version: VersionRow): StoredAiCredential => ({
  id: credential.id,
  accountId: credential.accountId,
  capability: credential.capability,
  provider: credential.provider,
  ...(credential.bundleId ? { bundleId: credential.bundleId } : {}),
  label: credential.label,
  currentVersionId: credential.currentVersionId,
  state: credential.state,
  weight: credential.weight,
  limits: credential.limits ?? {},
  currentVersion: versionFromRow(version),
  createdAt: toIso(credential.createdAt),
  updatedAt: toIso(credential.updatedAt),
})

const settingFromRow = (row: SettingRow): StoredAiCapabilitySetting => ({
  accountId: row.accountId,
  capability: row.capability,
  source: row.source,
  revision: row.revision,
  createdAt: toIso(row.createdAt),
  updatedAt: toIso(row.updatedAt),
})

const versionInsert = (version: StoredAiCredentialVersion): typeof aiProviderCredentialVersions.$inferInsert => ({
  id: version.id,
  accountId: version.accountId,
  credentialId: version.credentialId,
  baseUrl: version.baseUrl ?? null,
  secretCiphertext: version.sealedSecret.ciphertext,
  secretIv: version.sealedSecret.iv,
  secretAuthTag: version.sealedSecret.authTag,
  encryptionKeyVersion: version.sealedSecret.keyVersion,
  keyPreview: version.keyPreview,
  providerConfig: version.providerConfig,
  verificationStatus: version.verificationStatus,
  lastVerifiedAt: version.lastVerifiedAt ? toDate(version.lastVerifiedAt) : null,
  lastErrorCode: version.lastErrorCode ?? null,
  lastUsedAt: version.lastUsedAt ? toDate(version.lastUsedAt) : null,
  revokedAt: version.revokedAt ? toDate(version.revokedAt) : null,
  createdAt: toDate(version.createdAt),
})

export const insertCredentialAudit = async (
  db: MinaDbClient | MinaDbTransaction,
  input: CredentialAuditInput,
): Promise<void> => {
  await db.insert(aiCredentialAuditEvents).values({
    id: input.id,
    accountId: input.accountId,
    actorUserId: input.actorUserId ?? null,
    action: input.action,
    credentialId: input.credentialId ?? null,
    credentialVersionId: input.credentialVersionId ?? null,
    outcome: input.outcome,
    requestIp: input.requestIp ?? null,
    userAgent: input.userAgent ?? null,
    metadata: input.metadata,
    createdAt: toDate(input.createdAt),
  })
}

const loadCredential = async (
  db: MinaDbClient | MinaDbTransaction,
  accountId: string,
  credentialId: string,
): Promise<StoredAiCredential | undefined> => {
  const [row] = await db
    .select({ credential: aiProviderCredentials, version: aiProviderCredentialVersions })
    .from(aiProviderCredentials)
    .innerJoin(
      aiProviderCredentialVersions,
      eq(aiProviderCredentialVersions.id, aiProviderCredentials.currentVersionId),
    )
    .where(and(eq(aiProviderCredentials.accountId, accountId), eq(aiProviderCredentials.id, credentialId), ne(aiProviderCredentials.state, 'deleted')))
    .limit(1)
  return row ? credentialFromRows(row.credential, row.version) : undefined
}

const loadCredentialForUpdate = async (
  tx: MinaDbTransaction,
  accountId: string,
  credentialId: string,
): Promise<StoredAiCredential | undefined> => {
  const [row] = await tx
    .select({ credential: aiProviderCredentials, version: aiProviderCredentialVersions })
    .from(aiProviderCredentials)
    .innerJoin(
      aiProviderCredentialVersions,
      eq(aiProviderCredentialVersions.id, aiProviderCredentials.currentVersionId),
    )
    .where(and(eq(aiProviderCredentials.accountId, accountId), eq(aiProviderCredentials.id, credentialId), ne(aiProviderCredentials.state, 'deleted')))
    .for('update', { of: [aiProviderCredentials, aiProviderCredentialVersions] })
    .limit(1)
  return row ? credentialFromRows(row.credential, row.version) : undefined
}

const lockCapabilitySelection = async (
  tx: MinaDbTransaction,
  accountId: string,
  capability: AiCapability,
): Promise<void> => {
  const lockKey = `${accountId}:${capability}:credential.selection`
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`)
}

/** A connection the router may send traffic to; the same rule as the resolver's pool. */
const usableMember = and(
  eq(aiProviderCredentials.state, 'active'),
  isNull(aiProviderCredentialVersions.revokedAt),
  ne(aiProviderCredentialVersions.verificationStatus, 'invalid'),
)!

const isUsable = (credential: StoredAiCredential): boolean =>
  credential.state === 'active'
  && !credential.currentVersion.revokedAt
  && credential.currentVersion.verificationStatus !== 'invalid'

const loadPoolMembers = async (
  db: MinaDbClient | MinaDbTransaction,
  accountId: string,
  capability: AiCapability,
): Promise<StoredAiCredential[]> => {
  const rows = await db
    .select({ credential: aiProviderCredentials, version: aiProviderCredentialVersions })
    .from(aiProviderCredentials)
    .innerJoin(aiProviderCredentialVersions, eq(aiProviderCredentialVersions.id, aiProviderCredentials.currentVersionId))
    .where(and(eq(aiProviderCredentials.accountId, accountId), eq(aiProviderCredentials.capability, capability), usableMember))
    .orderBy(asc(aiProviderCredentials.createdAt), asc(aiProviderCredentials.id))
  return rows.map((row) => credentialFromRows(row.credential, row.version))
}

const loadSettingForUpdate = async (
  tx: MinaDbTransaction,
  accountId: string,
  capability: AiCapability,
): Promise<SettingRow | undefined> => {
  const [row] = await tx.select().from(accountAiCapabilitySettings).where(and(
    eq(accountAiCapabilitySettings.accountId, accountId),
    eq(accountAiCapabilitySettings.capability, capability),
  )).limit(1)
  return row
}

/** True when removing this credential would leave a capability that uses the account's connections with none. */
const isLastUsableMember = async (
  tx: MinaDbTransaction,
  credential: StoredAiCredential,
): Promise<boolean> => {
  const setting = await loadSettingForUpdate(tx, credential.accountId, credential.capability)
  if (setting?.source !== 'user' || !isUsable(credential)) return false
  const members = await loadPoolMembers(tx, credential.accountId, credential.capability)
  return members.every((member) => member.id === credential.id)
}

const setSelection = async (
  tx: MinaDbTransaction,
  input: { accountId: string; capability: AiCapability; source: 'system' | 'user' },
): Promise<void> => {
  const now = new Date()
  await tx.insert(accountAiCapabilitySettings).values({
    accountId: input.accountId,
    capability: input.capability,
    source: input.source,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoUpdate({
    target: [accountAiCapabilitySettings.accountId, accountAiCapabilitySettings.capability],
    set: {
      source: input.source,
      revision: sql`${accountAiCapabilitySettings.revision} + 1`,
      updatedAt: now,
    },
  })
}

/** One connection with its first version, inside the caller's transaction. */
const insertCredential = async (tx: MinaDbTransaction, input: CreateStoredCredentialInput): Promise<StoredAiCredential> => {
  await tx.insert(aiProviderCredentials).values({
    id: input.credential.id,
    accountId: input.credential.accountId,
    capability: input.credential.capability,
    provider: input.credential.provider,
    bundleId: input.credential.bundleId ?? null,
    label: input.credential.label,
    currentVersionId: input.credential.currentVersionId,
    state: input.credential.state,
    weight: input.credential.weight,
    limits: input.credential.limits,
    createdAt: toDate(input.credential.createdAt),
    updatedAt: toDate(input.credential.updatedAt),
  })
  await tx.insert(aiProviderCredentialVersions).values(versionInsert(input.version))
  if (input.activate) {
    await lockCapabilitySelection(tx, input.credential.accountId, input.credential.capability)
    await setSelection(tx, {
      accountId: input.credential.accountId,
      capability: input.credential.capability,
      source: 'user',
    })
  }
  await insertCredentialAudit(tx, input.audit)
  const created = await loadCredential(tx, input.credential.accountId, input.credential.id)
  if (!created) throw new Error('AI credential was not persisted.')
  return created
}

/** A new version, label, weight or limits for one connection, inside the caller's transaction. */
const rotateCredential = async (tx: MinaDbTransaction, input: RotateStoredCredentialInput): Promise<StoredAiCredential | undefined> => {
  const current = await loadCredentialForUpdate(tx, input.accountId, input.credentialId)
  if (!current) return undefined
  if (input.version) await tx.insert(aiProviderCredentialVersions).values(versionInsert(input.version))
  await tx.update(aiProviderCredentials).set({
    ...(input.label !== undefined ? { label: input.label } : {}),
    ...(input.weight !== undefined ? { weight: input.weight } : {}),
    ...(input.limits !== undefined ? { limits: input.limits } : {}),
    ...(input.version ? { currentVersionId: input.version.id, state: 'active' as const } : {}),
    updatedAt: new Date(),
  }).where(and(eq(aiProviderCredentials.accountId, input.accountId), eq(aiProviderCredentials.id, input.credentialId)))
  await insertCredentialAudit(tx, input.audit)
  return loadCredential(tx, input.accountId, input.credentialId)
}

export class DrizzleAiCredentialsRepository implements AiCredentialsRepository {
  constructor(private readonly db: MinaDbClient) {}

  appendAudit(input: CredentialAuditInput): Promise<void> {
    return insertCredentialAudit(this.db, input)
  }

  async reserveVerificationAttempt(input: {
    audit: CredentialAuditInput
    limit: number
    since: string
  }): Promise<boolean> {
    const credentialId = input.audit.credentialId
    if (!credentialId) throw new Error('Credential verification audit requires a credential ID.')
    return this.db.transaction(async (tx) => {
      const lockKey = `${input.audit.accountId}:${credentialId}:credential.verify`
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`)
      const [row] = await tx.select({ count: sql<number>`count(*)::int` })
        .from(aiCredentialAuditEvents)
        .where(and(
          eq(aiCredentialAuditEvents.accountId, input.audit.accountId),
          eq(aiCredentialAuditEvents.credentialId, credentialId),
          eq(aiCredentialAuditEvents.action, 'credential.verify'),
          gte(aiCredentialAuditEvents.createdAt, toDate(input.since)),
        ))
      if ((row?.count ?? 0) >= input.limit) return false
      await insertCredentialAudit(tx, input.audit)
      return true
    })
  }

  async completeVerificationAttempt(input: {
    accountId: string
    auditId: string
    metadata: Record<string, unknown>
    outcome: 'succeeded' | 'failed'
  }): Promise<void> {
    await this.db.update(aiCredentialAuditEvents).set({
      metadata: input.metadata,
      outcome: input.outcome,
    }).where(and(
      eq(aiCredentialAuditEvents.id, input.auditId),
      eq(aiCredentialAuditEvents.accountId, input.accountId),
      eq(aiCredentialAuditEvents.action, 'credential.verify'),
    ))
  }

  async create(input: CreateStoredCredentialInput): Promise<StoredAiCredential> {
    return this.db.transaction((tx) => insertCredential(tx, input))
  }

  async createMany(inputs: readonly CreateStoredCredentialInput[]): Promise<StoredAiCredential[]> {
    return this.db.transaction(async (tx) => {
      const created: StoredAiCredential[] = []
      for (const input of inputs) created.push(await insertCredential(tx, input))
      return created
    })
  }

  async rotateMany(inputs: readonly RotateStoredCredentialInput[]): Promise<(StoredAiCredential | undefined)[]> {
    return this.db.transaction(async (tx) => {
      const rotated: (StoredAiCredential | undefined)[] = []
      for (const input of inputs) rotated.push(await rotateCredential(tx, input))
      return rotated
    })
  }

  findById(accountId: string, credentialId: string): Promise<StoredAiCredential | undefined> {
    return loadCredential(this.db, accountId, credentialId)
  }

  async delete(input: {
    accountId: string
    capability: AiCapability
    credentialId: string
    audit: CredentialAuditInput
  }): Promise<'deleted' | 'selected' | 'not_found'> {
    return this.db.transaction(async (tx) => {
      await lockCapabilitySelection(tx, input.accountId, input.capability)
      const current = await loadCredentialForUpdate(tx, input.accountId, input.credentialId)
      if (!current || current.capability !== input.capability) return 'not_found'
      if (await isLastUsableMember(tx, current)) return 'selected'
      const now = toDate(input.audit.createdAt)
      // Keep version identities referenced by task/billing history, but erase every secret.
      await tx.update(aiProviderCredentialVersions).set({
        secretCiphertext: '', secretIv: '', secretAuthTag: '', keyPreview: '—',
        revokedAt: now, verificationStatus: 'invalid', lastErrorCode: 'AI_CREDENTIAL_REVOKED',
      }).where(and(eq(aiProviderCredentialVersions.accountId, input.accountId), eq(aiProviderCredentialVersions.credentialId, input.credentialId)))
      await tx.update(aiProviderCredentials).set({ state: 'deleted', updatedAt: now })
        .where(and(eq(aiProviderCredentials.accountId, input.accountId), eq(aiProviderCredentials.id, input.credentialId)))
      await insertCredentialAudit(tx, input.audit)
      return 'deleted'
    })
  }

  async findPinned(input: {
    accountId: string
    capability: AiCapability
    provider: StoredAiCredential['provider']
    versionId: string
  }): Promise<StoredAiCredential | undefined> {
    const [row] = await this.db
      .select({ credential: aiProviderCredentials, version: aiProviderCredentialVersions })
      .from(aiProviderCredentialVersions)
      .innerJoin(aiProviderCredentials, eq(aiProviderCredentials.id, aiProviderCredentialVersions.credentialId))
      .where(and(
        eq(aiProviderCredentialVersions.id, input.versionId),
        eq(aiProviderCredentials.accountId, input.accountId),
        eq(aiProviderCredentials.capability, input.capability),
        eq(aiProviderCredentials.provider, input.provider),
      ))
      .limit(1)
    return row
      ? { ...credentialFromRows(row.credential, row.version), currentVersionId: row.version.id }
      : undefined
  }

  async getSetting(accountId: string, capability: AiCapability): Promise<StoredAiCapabilitySetting | undefined> {
    const [row] = await this.db.select().from(accountAiCapabilitySettings)
      .where(and(
        eq(accountAiCapabilitySettings.accountId, accountId),
        eq(accountAiCapabilitySettings.capability, capability),
      )).limit(1)
    return row ? settingFromRow(row) : undefined
  }

  async getPool(accountId: string, capability: AiCapability): Promise<{
    setting?: StoredAiCapabilitySetting
    members: StoredAiCredential[]
  }> {
    const [setting, members] = await Promise.all([
      this.getSetting(accountId, capability),
      loadPoolMembers(this.db, accountId, capability),
    ])
    return { ...(setting ? { setting } : {}), members }
  }

  async list(accountId: string): Promise<StoredAiCredential[]> {
    const rows = await this.db
      .select({ credential: aiProviderCredentials, version: aiProviderCredentialVersions })
      .from(aiProviderCredentials)
      .innerJoin(
        aiProviderCredentialVersions,
        eq(aiProviderCredentialVersions.id, aiProviderCredentials.currentVersionId),
      )
      .where(and(eq(aiProviderCredentials.accountId, accountId), ne(aiProviderCredentials.state, 'deleted')))
      .orderBy(desc(aiProviderCredentials.createdAt))
    return rows.map((row) => credentialFromRows(row.credential, row.version))
  }

  async listSettings(accountId: string): Promise<StoredAiCapabilitySetting[]> {
    const rows = await this.db.select().from(accountAiCapabilitySettings)
      .where(eq(accountAiCapabilitySettings.accountId, accountId))
    return rows.map(settingFromRow)
  }

  async markVersionAuthFailure(versionId: string, errorCode: string, now: string): Promise<void> {
    await this.db.update(aiProviderCredentialVersions).set({
      verificationStatus: 'invalid',
      lastErrorCode: errorCode,
      lastVerifiedAt: toDate(now),
    }).where(and(
      eq(aiProviderCredentialVersions.id, versionId),
      isNull(aiProviderCredentialVersions.revokedAt),
    ))
  }

  async markVersionVerificationFailure(versionId: string, errorCode: string, now: string): Promise<void> {
    await this.db.update(aiProviderCredentialVersions).set({
      lastErrorCode: errorCode,
      lastVerifiedAt: toDate(now),
    }).where(and(
      eq(aiProviderCredentialVersions.id, versionId),
      isNull(aiProviderCredentialVersions.revokedAt),
    ))
  }

  async markVersionSuccess(versionId: string, now: string): Promise<void> {
    await this.db.update(aiProviderCredentialVersions).set({
      verificationStatus: 'verified',
      lastErrorCode: null,
      lastUsedAt: toDate(now),
      lastVerifiedAt: toDate(now),
    }).where(and(
      eq(aiProviderCredentialVersions.id, versionId),
      isNull(aiProviderCredentialVersions.revokedAt),
    ))
  }

  async retire(input: {
    accountId: string
    capability: AiCapability
    credentialId: string
    switchToSystem: boolean
    audit: CredentialAuditInput
  }): Promise<StoredAiCredential | undefined> {
    return this.db.transaction(async (tx) => {
      await lockCapabilitySelection(tx, input.accountId, input.capability)
      const current = await loadCredentialForUpdate(tx, input.accountId, input.credentialId)
      if (!current || current.capability !== input.capability) return undefined
      // Pausing the last connection is allowed: the capability then has none until one is
      // enabled again, and its calls say so. Only an explicit replacement switches it to the platform.
      if (input.switchToSystem && await isLastUsableMember(tx, current)) {
        await setSelection(tx, { accountId: input.accountId, capability: current.capability, source: 'system' })
      }
      await tx.update(aiProviderCredentials).set({ state: 'retired', updatedAt: new Date() })
        .where(and(eq(aiProviderCredentials.accountId, input.accountId), eq(aiProviderCredentials.id, input.credentialId)))
      await insertCredentialAudit(tx, input.audit)
      return loadCredential(tx, input.accountId, input.credentialId)
    })
  }

  async restore(input: {
    accountId: string
    credentialId: string
    audit: CredentialAuditInput
  }): Promise<StoredAiCredential | undefined> {
    return this.db.transaction(async (tx) => {
      const current = await loadCredentialForUpdate(tx, input.accountId, input.credentialId)
      if (!current || current.state !== 'retired') return undefined
      await tx.update(aiProviderCredentials).set({ state: 'active', updatedAt: new Date() })
        .where(and(eq(aiProviderCredentials.accountId, input.accountId), eq(aiProviderCredentials.id, input.credentialId)))
      await insertCredentialAudit(tx, input.audit)
      return loadCredential(tx, input.accountId, input.credentialId)
    })
  }

  async revokeCurrent(input: {
    accountId: string
    credentialId: string
    credentialVersionId: string
    audit: CredentialAuditInput
    now: string
  }): Promise<StoredAiCredential | undefined> {
    return this.db.transaction(async (tx) => {
      const current = await loadCredentialForUpdate(tx, input.accountId, input.credentialId)
      if (!current || current.currentVersionId !== input.credentialVersionId) return undefined
      await tx.update(aiProviderCredentialVersions).set({
        revokedAt: toDate(input.now),
        verificationStatus: 'invalid',
        lastErrorCode: 'AI_CREDENTIAL_REVOKED',
      }).where(eq(aiProviderCredentialVersions.id, current.currentVersionId))
      await insertCredentialAudit(tx, input.audit)
      return loadCredential(tx, input.accountId, input.credentialId)
    })
  }

  async rotate(input: RotateStoredCredentialInput): Promise<StoredAiCredential | undefined> {
    return this.db.transaction((tx) => rotateCredential(tx, input))
  }

  async updateSetting(input: {
    accountId: string
    capability: AiCapability
    source: 'system' | 'user'
    weights?: Record<string, number>
    expectedRevision: number
    audit: CredentialAuditInput
  }): Promise<PoolUpdateResult> {
    return this.db.transaction(async (tx) => {
      await lockCapabilitySelection(tx, input.accountId, input.capability)
      const existing = await loadSettingForUpdate(tx, input.accountId, input.capability)
      if ((existing?.revision ?? 0) !== input.expectedRevision) return { status: 'conflict' as const }
      const weighted = Object.entries(input.weights ?? {})
      if (weighted.length) {
        const owned = await tx.select({ id: aiProviderCredentials.id }).from(aiProviderCredentials).where(and(
          eq(aiProviderCredentials.accountId, input.accountId),
          eq(aiProviderCredentials.capability, input.capability),
          ne(aiProviderCredentials.state, 'deleted'),
          inArray(aiProviderCredentials.id, weighted.map(([id]) => id)),
        ))
        if (owned.length !== weighted.length) return { status: 'unknown_credential' as const }
        const now = new Date()
        for (const [id, weight] of weighted) {
          await tx.update(aiProviderCredentials).set({ weight, updatedAt: now })
            .where(and(eq(aiProviderCredentials.accountId, input.accountId), eq(aiProviderCredentials.id, id)))
        }
      }
      if (input.source === 'user' && !(await loadPoolMembers(tx, input.accountId, input.capability)).length) {
        return { status: 'empty_pool' as const }
      }
      await setSelection(tx, { accountId: input.accountId, capability: input.capability, source: input.source })
      await insertCredentialAudit(tx, input.audit)
      const saved = await loadSettingForUpdate(tx, input.accountId, input.capability)
      return { status: 'saved' as const, setting: settingFromRow(saved!) }
    })
  }
}
