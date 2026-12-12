import type { AiCapability, CredentialSource } from '@mina/contracts/modules/ai-credentials'

import type {
  AiCredentialsRepository,
  CreateStoredCredentialInput,
  CredentialAuditInput,
  PoolUpdateResult,
  RotateStoredCredentialInput,
  StoredAiCapabilitySetting,
  StoredAiCredential,
  StoredAiCredentialVersion,
} from '../../../modules/ai-credentials/ai-credentials.repository'

const clone = <T>(value: T): T => structuredClone(value)
const settingKey = (accountId: string, capability: AiCapability): string => `${accountId}:${capability}`
const isUsable = (credential: StoredAiCredential): boolean =>
  credential.state === 'active' && !credential.currentVersion.revokedAt && credential.currentVersion.verificationStatus !== 'invalid'

export class FakeAiCredentialsRepository implements AiCredentialsRepository {
  readonly audits: CredentialAuditInput[] = []
  readonly credentials = new Map<string, StoredAiCredential>()
  readonly settings = new Map<string, StoredAiCapabilitySetting>()
  readonly versions = new Map<string, StoredAiCredentialVersion>()

  async appendAudit(input: CredentialAuditInput): Promise<void> {
    this.audits.push(clone(input))
  }

  async reserveVerificationAttempt(input: {
    audit: CredentialAuditInput
    limit: number
    since: string
  }): Promise<boolean> {
    const count = this.audits.filter((audit) =>
      audit.accountId === input.audit.accountId
      && audit.credentialId === input.audit.credentialId
      && audit.action === 'credential.verify'
      && audit.createdAt >= input.since).length
    if (count >= input.limit) return false
    this.audits.push(clone(input.audit))
    return true
  }

  async completeVerificationAttempt(input: {
    accountId: string
    auditId: string
    metadata: Record<string, unknown>
    outcome: 'succeeded' | 'failed'
  }): Promise<void> {
    const index = this.audits.findIndex((audit) =>
      audit.id === input.auditId
      && audit.accountId === input.accountId
      && audit.action === 'credential.verify')
    if (index < 0) return
    this.audits[index] = {
      ...this.audits[index]!,
      metadata: clone(input.metadata),
      outcome: input.outcome,
    }
  }

  async create(input: CreateStoredCredentialInput): Promise<StoredAiCredential> {
    const stored: StoredAiCredential = {
      ...clone(input.credential),
      currentVersion: clone(input.version),
    }
    this.credentials.set(stored.id, stored)
    this.versions.set(input.version.id, clone(input.version))
    if (input.activate) this.setSelection(stored.accountId, stored.capability, 'user')
    await this.appendAudit(input.audit)
    return clone(stored)
  }

  async createMany(inputs: readonly CreateStoredCredentialInput[]): Promise<StoredAiCredential[]> {
    const created: StoredAiCredential[] = []
    for (const input of inputs) created.push(await this.create(input))
    return created
  }

  async rotateMany(inputs: readonly RotateStoredCredentialInput[]): Promise<(StoredAiCredential | undefined)[]> {
    const rotated: (StoredAiCredential | undefined)[] = []
    for (const input of inputs) rotated.push(await this.rotate(input))
    return rotated
  }

  async findById(accountId: string, credentialId: string): Promise<StoredAiCredential | undefined> {
    const credential = this.credentials.get(credentialId)
    return credential?.accountId === accountId && credential.state !== 'deleted' ? clone(credential) : undefined
  }

  async delete(input: {
    accountId: string
    capability: AiCapability
    credentialId: string
    audit: CredentialAuditInput
  }): Promise<'deleted' | 'selected' | 'not_found'> {
    const credential = await this.findById(input.accountId, input.credentialId)
    if (!credential || credential.capability !== input.capability) return 'not_found'
    if (this.isLastUsableMember(credential)) return 'selected'
    await this.appendAudit(input.audit)
    for (const version of this.versions.values()) {
      if (version.accountId !== input.accountId || version.credentialId !== input.credentialId) continue
      this.updateVersion(version.id, {
        sealedSecret: { ...version.sealedSecret, ciphertext: '', iv: '', authTag: '' },
        keyPreview: '—', revokedAt: input.audit.createdAt, verificationStatus: 'invalid', lastErrorCode: 'AI_CREDENTIAL_REVOKED',
      })
    }
    this.credentials.set(credential.id, { ...this.credentials.get(credential.id)!, state: 'deleted', updatedAt: input.audit.createdAt })
    return 'deleted'
  }

  async findPinned(input: {
    accountId: string
    capability: AiCapability
    provider: StoredAiCredential['provider']
    versionId: string
  }): Promise<StoredAiCredential | undefined> {
    const version = this.versions.get(input.versionId)
    const credential = version ? this.credentials.get(version.credentialId) : undefined
    if (
      !version
      || !credential
      || version.accountId !== input.accountId
      || credential.accountId !== input.accountId
      || credential.capability !== input.capability
      || credential.provider !== input.provider
    ) return undefined
    return clone({ ...credential, currentVersionId: version.id, currentVersion: version })
  }

  async getSetting(accountId: string, capability: AiCapability): Promise<StoredAiCapabilitySetting | undefined> {
    const setting = this.settings.get(settingKey(accountId, capability))
    return setting ? clone(setting) : undefined
  }

  async getPool(accountId: string, capability: AiCapability): Promise<{
    setting?: StoredAiCapabilitySetting
    members: StoredAiCredential[]
  }> {
    const setting = await this.getSetting(accountId, capability)
    return { ...(setting ? { setting } : {}), members: this.members(accountId, capability).map(clone) }
  }

  async list(accountId: string): Promise<StoredAiCredential[]> {
    return [...this.credentials.values()]
      .filter((credential) => credential.accountId === accountId && credential.state !== 'deleted')
      .map(clone)
  }

  async listSettings(accountId: string): Promise<StoredAiCapabilitySetting[]> {
    return [...this.settings.values()].filter((setting) => setting.accountId === accountId).map(clone)
  }

  async markVersionAuthFailure(versionId: string, errorCode: string, now: string): Promise<void> {
    if (this.versions.get(versionId)?.revokedAt) return
    this.updateVersion(versionId, {
      verificationStatus: 'invalid',
      lastErrorCode: errorCode,
      lastVerifiedAt: now,
    })
  }

  async markVersionVerificationFailure(versionId: string, errorCode: string, now: string): Promise<void> {
    if (this.versions.get(versionId)?.revokedAt) return
    this.updateVersion(versionId, { lastErrorCode: errorCode, lastVerifiedAt: now })
  }

  async markVersionSuccess(versionId: string, now: string): Promise<void> {
    if (this.versions.get(versionId)?.revokedAt) return
    this.updateVersion(versionId, {
      verificationStatus: 'verified',
      lastUsedAt: now,
      lastVerifiedAt: now,
    }, true)
  }

  async retire(input: {
    accountId: string
    capability: AiCapability
    credentialId: string
    switchToSystem: boolean
    audit: CredentialAuditInput
  }): Promise<StoredAiCredential | undefined> {
    const credential = await this.findById(input.accountId, input.credentialId)
    if (!credential || credential.capability !== input.capability) return undefined
    if (input.switchToSystem && this.isLastUsableMember(credential)) this.setSelection(input.accountId, credential.capability, 'system')
    const retired = { ...credential, state: 'retired' as const, updatedAt: new Date().toISOString() }
    this.credentials.set(retired.id, retired)
    await this.appendAudit(input.audit)
    return clone(retired)
  }

  async restore(input: {
    accountId: string
    credentialId: string
    audit: CredentialAuditInput
  }): Promise<StoredAiCredential | undefined> {
    const credential = await this.findById(input.accountId, input.credentialId)
    if (!credential || credential.state !== 'retired') return undefined
    const restored = { ...credential, state: 'active' as const, updatedAt: new Date().toISOString() }
    this.credentials.set(restored.id, restored)
    await this.appendAudit(input.audit)
    return clone(restored)
  }

  async revokeCurrent(input: {
    accountId: string
    credentialId: string
    credentialVersionId: string
    audit: CredentialAuditInput
    now: string
  }): Promise<StoredAiCredential | undefined> {
    const credential = await this.findById(input.accountId, input.credentialId)
    if (!credential || credential.currentVersionId !== input.credentialVersionId) return undefined
    this.updateVersion(credential.currentVersionId, {
      revokedAt: input.now,
      verificationStatus: 'invalid',
      lastErrorCode: 'AI_CREDENTIAL_REVOKED',
    })
    await this.appendAudit(input.audit)
    return this.findById(input.accountId, input.credentialId)
  }

  async rotate(input: RotateStoredCredentialInput): Promise<StoredAiCredential | undefined> {
    const credential = await this.findById(input.accountId, input.credentialId)
    if (!credential) return undefined
    if (input.version) this.versions.set(input.version.id, clone(input.version))
    const updated: StoredAiCredential = {
      ...credential,
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.weight !== undefined ? { weight: input.weight } : {}),
      ...(input.version ? {
        currentVersionId: input.version.id,
        currentVersion: clone(input.version),
        state: 'active' as const,
      } : {}),
      updatedAt: new Date().toISOString(),
    }
    this.credentials.set(updated.id, updated)
    await this.appendAudit(input.audit)
    return clone(updated)
  }

  async updateSetting(input: {
    accountId: string
    capability: AiCapability
    source: CredentialSource
    weights?: Record<string, number>
    expectedRevision: number
    audit: CredentialAuditInput
  }): Promise<PoolUpdateResult> {
    const current = await this.getSetting(input.accountId, input.capability)
    if ((current?.revision ?? 0) !== input.expectedRevision) return { status: 'conflict' }
    const weighted = Object.entries(input.weights ?? {})
    for (const [id] of weighted) {
      const credential = this.credentials.get(id)
      if (!credential || credential.accountId !== input.accountId || credential.capability !== input.capability || credential.state === 'deleted') {
        return { status: 'unknown_credential' }
      }
    }
    for (const [id, weight] of weighted) this.credentials.set(id, { ...this.credentials.get(id)!, weight })
    if (input.source === 'user' && !this.members(input.accountId, input.capability).length) return { status: 'empty_pool' }
    const updated = this.setSelection(input.accountId, input.capability, input.source)
    await this.appendAudit(input.audit)
    return { status: 'saved', setting: clone(updated) }
  }

  private members(accountId: string, capability: AiCapability): StoredAiCredential[] {
    return [...this.credentials.values()]
      .filter((credential) => credential.accountId === accountId && credential.capability === capability && isUsable(credential))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  private isLastUsableMember(credential: StoredAiCredential): boolean {
    const setting = this.settings.get(settingKey(credential.accountId, credential.capability))
    if (setting?.source !== 'user' || !isUsable(credential)) return false
    return this.members(credential.accountId, credential.capability).every((member) => member.id === credential.id)
  }

  private setSelection(
    accountId: string,
    capability: AiCapability,
    source: CredentialSource,
  ): StoredAiCapabilitySetting {
    const key = settingKey(accountId, capability)
    const current = this.settings.get(key)
    const now = new Date().toISOString()
    const setting: StoredAiCapabilitySetting = {
      accountId,
      capability,
      source,
      revision: (current?.revision ?? 0) + 1,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    }
    this.settings.set(key, setting)
    return setting
  }

  private updateVersion(
    versionId: string,
    patch: Partial<StoredAiCredentialVersion>,
    clearLastError = false,
  ): void {
    const version = this.versions.get(versionId)
    if (!version) return
    const updated = { ...version, ...patch }
    if (clearLastError) delete updated.lastErrorCode
    this.versions.set(versionId, updated)
    const credential = this.credentials.get(version.credentialId)
    if (credential?.currentVersionId === versionId) {
      this.credentials.set(credential.id, { ...credential, currentVersion: updated })
    }
  }
}
