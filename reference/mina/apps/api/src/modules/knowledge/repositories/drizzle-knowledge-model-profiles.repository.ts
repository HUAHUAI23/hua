import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { KnowledgeModelProfileDetailSchema, KnowledgeModelProfileSchema, KnowledgeModelProfileVersionSchema, KnowledgeRetrievalModelSettingsSchema, type UpdateKnowledgeRetrievalModelSettings } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient } from '../../../db/client'
import type { SealedSecret } from '../../../lib/crypto/secret-box'
import { knowledgeModelProfiles as profiles, knowledgeModelProfileVersions as versions, knowledgePlatformBindings as bindings, knowledgePlatformBindingVersions as secrets, knowledgeRetrievalModelSettings as retrievalSettings } from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeError } from '../knowledge-error'
import { audit, conflict, notFound } from './knowledge-db.helpers'
import type { KnowledgeModelProfilesRepository, KnowledgePreparedProfile } from './knowledge-model-profiles.repository'
import type { KnowledgeWriteActor } from './knowledge-content.repository'

const versionDto = (row: { version: typeof versions.$inferSelect; secret: typeof secrets.$inferSelect }) => KnowledgeModelProfileVersionSchema.parse({
  id: row.version.id, profileId: row.version.profileId, provider: row.version.provider, model: row.version.model,
  dimensions: row.version.dimensions, configHash: row.version.configHash,
  baseUrl: (row.secret.endpointConfig as { baseUrl: string }).baseUrl, parameters: row.version.parameters,
  bindingVersionId: row.secret.id, credentialRevoked: Boolean(row.secret.revokedAt), createdAt: row.version.createdAt.toISOString(),
})
export class DrizzleKnowledgeModelProfilesRepository implements KnowledgeModelProfilesRepository {
  constructor(private readonly db: MinaDbClient) {}
  async retrievalSettings() {
    const [row] = await this.db.select().from(retrievalSettings)
    return KnowledgeRetrievalModelSettingsSchema.parse({ planning: row!.planning, reranking: row!.reranking, revision: row!.revision })
  }
  async updateRetrievalSettings(input: UpdateKnowledgeRetrievalModelSettings, actor: KnowledgeWriteActor) {
    return this.db.transaction(async tx => {
      const [before] = await tx.select().from(retrievalSettings).for('update')
      if (before!.revision !== input.expectedRevision) throw conflict(before!.revision)
      const next = { planning: input.planning, reranking: input.reranking, revision: before!.revision + 1 }
      await tx.update(retrievalSettings).set({ ...next, updatedBy: actor.userId }).where(eq(retrievalSettings.singletonKey, 'platform'))
      await audit(tx, actor, 'retrieval-model-settings.update', 'retrieval-model-settings', 'platform', contentFingerprint({ planning: before!.planning, reranking: before!.reranking }), contentFingerprint(next), next)
      return KnowledgeRetrievalModelSettingsSchema.parse(next)
    })
  }
  async list() {
    const rows = await this.db.select({ profile: profiles, version: versions, secret: secrets }).from(profiles).innerJoin(versions, eq(versions.id, profiles.headVersionId)).innerJoin(secrets, eq(secrets.id, versions.encryptedBindingVersionId)).orderBy(asc(profiles.purpose), asc(profiles.id))
    return rows.map(row => KnowledgeModelProfileSchema.parse({ ...row.profile, retiredAt: row.profile.retiredAt?.toISOString() ?? null, version: versionDto(row) }))
  }
  async get(id: string) {
    const [profile] = await this.db.select().from(profiles).where(eq(profiles.id, id)); if (!profile) return undefined
    const rows = await this.db.select({ version: versions, secret: secrets }).from(versions).innerJoin(secrets, eq(secrets.id, versions.encryptedBindingVersionId)).where(eq(versions.profileId, id)).orderBy(desc(versions.createdAt), desc(versions.id))
    return KnowledgeModelProfileDetailSchema.parse({ ...profile, retiredAt: profile.retiredAt?.toISOString() ?? null, version: versionDto(rows.find(row => row.version.id === profile.headVersionId)!), versions: rows.map(versionDto) })
  }
  async secret(profileVersionId: string) {
    const [row] = await this.db.select({ secret: secrets, retiredAt: bindings.retiredAt, profileRetiredAt: profiles.retiredAt }).from(versions).innerJoin(profiles, eq(profiles.id, versions.profileId)).innerJoin(secrets, eq(secrets.id, versions.encryptedBindingVersionId)).innerJoin(bindings, eq(bindings.id, secrets.bindingId)).where(eq(versions.id, profileVersionId))
    return row ? { bindingId: row.secret.bindingId, bindingVersionId: row.secret.id, encryptedSecret: row.secret.encryptedSecret as SealedSecret, revoked: Boolean(row.secret.revokedAt), retired: Boolean(row.retiredAt || row.profileRetiredAt) } : undefined
  }
  async version(id: string) {
    const [row] = await this.db.select({ purpose: profiles.purpose, version: versions, secret: secrets }).from(versions).innerJoin(profiles, eq(profiles.id, versions.profileId)).innerJoin(secrets, eq(secrets.id, versions.encryptedBindingVersionId)).where(eq(versions.id, id))
    return row ? { purpose: row.purpose, version: versionDto(row) } : undefined
  }
  async write(input: KnowledgePreparedProfile, actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      if (input.expectedRevision !== undefined) {
        const [current] = await tx.select().from(profiles).where(eq(profiles.id, input.id)).for('update')
        if (!current) throw notFound()
        if (current.revision !== input.expectedRevision) throw conflict(current.revision)
        if (current.purpose !== input.purpose || current.retiredAt) throw knowledgeError('KNOWLEDGE_REFERENCE_PROTECTED', 'This model purpose cannot be changed.')
        const [head] = await tx.select().from(versions).where(eq(versions.id, current.headVersionId!))
        const [bound] = await tx.select().from(secrets).where(eq(secrets.id, head!.encryptedBindingVersionId))
        if (bound!.bindingId !== input.bindingId) throw knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'The credential binding has changed.')
      } else {
        await tx.insert(bindings).values({ id: input.bindingId, label: `Knowledge ${input.purpose}` })
        await tx.insert(profiles).values({ id: input.id, purpose: input.purpose })
      }
      await tx.select().from(bindings).where(eq(bindings.id, input.bindingId)).for('update')
      await tx.insert(secrets).values({ id: input.bindingVersionId, bindingId: input.bindingId, encryptedSecret: input.encryptedSecret, encryptionKeyVersion: String(input.encryptedSecret.keyVersion), endpointConfig: { baseUrl: input.config.baseUrl } })
      await tx.update(bindings).set({ headVersionId: input.bindingVersionId, revision: input.expectedRevision === undefined ? 1 : sql`${bindings.revision}+1` }).where(eq(bindings.id, input.bindingId))
      const configHash = contentFingerprint({ ...input.config, bindingVersionId: input.bindingVersionId })
      await tx.insert(versions).values({ id: input.versionId, profileId: input.id, provider: input.config.provider, model: input.config.model, dimensions: input.config.dimensions, distance: input.config.dimensions === null ? null : 'cosine', endpointPolicyId: 'public-https-pinned-v1', encryptedBindingVersionId: input.bindingVersionId, parameters: input.config.parameters, configHash })
      await tx.update(profiles).set({ headVersionId: input.versionId, revision: (input.expectedRevision ?? 0) + 1 }).where(eq(profiles.id, input.id))
      await audit(tx, actor, input.expectedRevision === undefined ? 'model-profile.create' : 'model-profile.version', 'model-profile', input.id, null, configHash)
    })
    return (await this.get(input.id))!
  }
  async revoke(id: string, bindingVersionId: string, expectedRevision: number, reason: string, actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      const [profile] = await tx.select().from(profiles).where(eq(profiles.id, id)).for('update'); if (!profile) throw notFound()
      if (profile.revision !== expectedRevision) throw conflict(profile.revision)
      const [version] = await tx.select().from(versions).where(and(eq(versions.profileId, id), eq(versions.encryptedBindingVersionId, bindingVersionId)))
      if (!version) throw notFound()
      const [secret] = await tx.select().from(secrets).where(eq(secrets.id, bindingVersionId)).for('update')
      if (secret!.revokedAt) return
      await tx.update(secrets).set({ revokedAt: new Date() }).where(eq(secrets.id, bindingVersionId))
      await tx.update(profiles).set({ revision: profile.revision + 1 }).where(eq(profiles.id, id))
      await audit(tx, actor, 'model-profile.revoke-credential', 'model-profile', id, null, null, { bindingVersionId, reason })
    })
  }
}
