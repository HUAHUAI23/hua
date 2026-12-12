import { and, count, desc, eq, sql } from 'drizzle-orm'
import { KnowledgeActivePointerSchema, KnowledgeHealthSchema, KnowledgeBuildSummarySchema, KnowledgeBuildReportSchema, KnowledgeManifestSchema, KnowledgeReleaseDetailSchema, KnowledgeReleaseSummarySchema, KnowledgeRuntimeStateSchema, type CreateKnowledgeRelease, type KnowledgeBuildRequest, type KnowledgeReleaseRevoke, type KnowledgeRuntimeUpdate } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient } from '../../../db/client'
import * as k from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { KNOWLEDGE_PROJECTION_VERSION, KNOWLEDGE_TOKENIZER_VERSION } from '../domain/search-text'
import { knowledgeError } from '../knowledge-error'
import { audit, conflict, graphLock, newId, notFound, type KnowledgeDb } from './knowledge-db.helpers'
import { enqueueKnowledgeJob } from './drizzle-knowledge-jobs.repository'
import { loadReleaseMaterial, readRelease } from './knowledge-release-material'
import { proposeKnowledgeRelease } from './knowledge-release-proposal'
import type { KnowledgePublicationRepository } from './knowledge-publication.repository'
import type { KnowledgeWriteActor } from './knowledge-content.repository'

const summary = (row: typeof k.knowledgeReleases.$inferSelect) => KnowledgeReleaseSummarySchema.parse({ ...row, createdAt: row.createdAt.toISOString(), firstActivatedAt: row.firstActivatedAt?.toISOString() ?? null, revokedAt: row.revokedAt?.toISOString() ?? null })
export async function releaseEmbeddingProfile(db: KnowledgeDb, id: string | null) {
  if (!id) return null
  const [row] = await db.select({ version: k.knowledgeModelProfileVersions, profile: k.knowledgeModelProfiles, secret: k.knowledgePlatformBindingVersions, binding: k.knowledgePlatformBindings }).from(k.knowledgeModelProfileVersions)
    .innerJoin(k.knowledgeModelProfiles, eq(k.knowledgeModelProfiles.id, k.knowledgeModelProfileVersions.profileId))
    .innerJoin(k.knowledgePlatformBindingVersions, eq(k.knowledgePlatformBindingVersions.id, k.knowledgeModelProfileVersions.encryptedBindingVersionId))
    .innerJoin(k.knowledgePlatformBindings, eq(k.knowledgePlatformBindings.id, k.knowledgePlatformBindingVersions.bindingId)).where(eq(k.knowledgeModelProfileVersions.id, id))
  if (!row || row.profile.purpose !== 'embedding' || !row.version.dimensions || row.version.distance !== 'cosine' || row.profile.retiredAt || row.secret.revokedAt || row.binding.retiredAt) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'The exact embedding profile is unavailable.')
  return row.version
}
export class DrizzleKnowledgePublicationRepository implements KnowledgePublicationRepository {
  constructor(private readonly db: MinaDbClient) {}
  async health() {
    const [row] = await this.db.execute(sql`select
      not exists(select 1 from knowledge_active_release p left join knowledge_releases r on r.id=p.release_id left join knowledge_index_builds b on b.id=p.build_id where p.release_id is not null and (r.id is null or r.revoked_at is not null or b.id is null or b.status <> 'succeeded' or b.release_id <> r.id or b.manifest_hash <> r.manifest_hash)) as consistent,
      (select count(*)::int from knowledge_jobs where state in ('queued','retry_wait')) as queued,
      (select coalesce(extract(epoch from (now()-min(created_at))),0)::float from knowledge_jobs where state in ('queued','retry_wait')) as age,
      (select count(*)::int from knowledge_jobs where state='running' and lease_until < now()) as expired,
      (select count(*)::int from knowledge_index_builds where status='failed' and created_at > now()-interval '24 hours') as failed,
      (select count(*)::int from knowledge_retrievals where created_at > now()-interval '24 hours') as retrievals,
      (select count(*)::int from knowledge_retrievals where state='degraded' and created_at > now()-interval '24 hours') as degraded,
      (select count(*)::int from knowledge_retrievals r join knowledge_context_snapshots s on s.retrieval_id=r.id where s.token_count=0 and r.created_at > now()-interval '24 hours') as empty,
      (select percentile_cont(0.95) within group(order by (timings_json->>'total')::float) from knowledge_retrievals where created_at > now()-interval '24 hours' and timings_json ? 'total') as p95`)
    return KnowledgeHealthSchema.parse({ checkedAt: new Date().toISOString(), activeConsistent: row!.consistent, queuedJobs: row!.queued, oldestQueuedSeconds: Math.max(0, Number(row!.age)), expiredLeases: row!.expired, failedBuilds24h: row!.failed, retrievals24h: row!.retrievals, degraded24h: row!.degraded, empty24h: row!.empty, retrievalP95Ms: row!.p95 === null ? null : Number(row!.p95) })
  }
  async list(query: { page: number; pageSize: number }) {
    const [rows, totals] = await Promise.all([this.db.select().from(k.knowledgeReleases).orderBy(desc(k.knowledgeReleases.sequence)).limit(query.pageSize).offset((query.page - 1) * query.pageSize), this.db.select({ total: count() }).from(k.knowledgeReleases)])
    return { items: rows.map(summary), total: totals[0]!.total, ...query }
  }
  async get(id: string) {
    const { release, manifest, policy } = await readRelease(this.db, id), material = await loadReleaseMaterial(this.db, manifest, Boolean(release.firstActivatedAt))
    const rows = await this.db.select({ build: k.knowledgeIndexBuilds, jobId: k.knowledgeJobs.id, jobState: k.knowledgeJobs.state }).from(k.knowledgeIndexBuilds).leftJoin(k.knowledgeJobs, and(eq(k.knowledgeJobs.targetId, k.knowledgeIndexBuilds.id), eq(k.knowledgeJobs.kind, 'index'))).where(eq(k.knowledgeIndexBuilds.releaseId, id)).orderBy(desc(k.knowledgeIndexBuilds.createdAt))
    const builds = rows.map(({ build, jobId, jobState }) => KnowledgeBuildSummarySchema.parse({ ...build, status: jobState === 'canceled' ? 'canceled' : jobState === 'failed' ? 'failed' : build.status, jobId, jobState, report: build.reportJson, createdAt: build.createdAt.toISOString() }))
    return KnowledgeReleaseDetailSchema.parse({ ...summary(release), status: release.status === 'building' && builds[0] && ['failed', 'canceled'].includes(builds[0].status) ? 'failed' : release.status, sampleEntityId: material.entities[0]?.identity.id ?? null, manifest, policy, builds, issues: material.issues })
  }
  async create(input: CreateKnowledgeRelease, actor: KnowledgeWriteActor) {
    const id = await this.db.transaction(async tx => {
      await graphLock(tx)
      const requestHash = contentFingerprint(input)
      const [previous] = await tx.select().from(k.knowledgeAuditEvents).where(and(eq(k.knowledgeAuditEvents.action, 'release.create'), eq(k.knowledgeAuditEvents.actorId, actor.userId), eq(k.knowledgeAuditEvents.requestId, actor.requestId)))
      if (previous) { if (previous.beforeHash !== requestHash) throw conflict(0); return previous.targetId }
      if (input.parentId) await readRelease(tx, input.parentId)
      await releaseEmbeddingProfile(tx, input.embeddingProfileVersionId)
      const policyHash = contentFingerprint(input.policy)
      let [policy] = await tx.select().from(k.knowledgePolicyVersions).where(eq(k.knowledgePolicyVersions.configHash, policyHash))
      if (!policy) {
        const [last] = await tx.select({ version: sql<number>`coalesce(max(${k.knowledgePolicyVersions.version}),0)::int` }).from(k.knowledgePolicyVersions)
        ;[policy] = await tx.insert(k.knowledgePolicyVersions).values({ id: newId('kpol'), version: last!.version + 1, routingJson: input.policy.routing, rankingJson: input.policy.ranking, budgetsJson: input.policy.budgets, sourcePolicyJson: input.policy.sourcePolicy, evaluatorVersion: input.policy.evaluatorVersion, configHash: policyHash }).returning()
      }
      const manifest = KnowledgeManifestSchema.parse({ baseVersionIds: [...input.baseVersionIds].sort(), entityVersionIds: [...input.entityVersionIds].sort(), relationVersionIds: [...input.relationVersionIds].sort(), policyVersionId: policy!.id, embeddingProfileVersionId: input.embeddingProfileVersionId })
      const material = await loadReleaseMaterial(tx, manifest, false, true)
      if (material.issues.length) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', material.issues[0]!.message, { issueCount: material.issues.length, targetId: material.issues[0]!.targetId ?? '' })
      const [last] = await tx.select({ sequence: sql<number>`coalesce(max(${k.knowledgeReleases.sequence}),0)::int` }).from(k.knowledgeReleases), id = newId('kr'), manifestHash = contentFingerprint(manifest)
      await tx.insert(k.knowledgeReleases).values({ id, sequence: last!.sequence + 1, parentId: input.parentId, manifestHash, manifestJson: manifest, policyVersionId: policy!.id, createdBy: actor.userId })
      await tx.insert(k.knowledgeReleaseBases).values(material.bases.map(row => ({ releaseId: id, baseId: row.identity.id, baseVersionId: row.version.id })))
      await tx.insert(k.knowledgeReleaseEntities).values(material.entities.map(row => ({ releaseId: id, entityId: row.identity.id, entityVersionId: row.version.id })))
      if (material.relations.length) await tx.insert(k.knowledgeReleaseRelations).values(material.relations.map(row => ({ releaseId: id, relationId: row.identity.id, relationVersionId: row.version.id })))
      await audit(tx, actor, 'release.create', 'release', id, requestHash, manifestHash)
      return id
    })
    return this.get(id)
  }
  async build(id: string, input: KnowledgeBuildRequest, actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      await graphLock(tx)
      const [locked] = await tx.select().from(k.knowledgeReleases).where(eq(k.knowledgeReleases.id, id)).for('update')
      if (!locked) throw notFound()
      const { release, manifest } = await readRelease(tx, id)
      const spec = { manifestHash: release.manifestHash, projectionVersion: KNOWLEDGE_PROJECTION_VERSION, tokenizerVersion: KNOWLEDGE_TOKENIZER_VERSION, mode: input.mode }, specHash = contentFingerprint(spec)
      const [existing] = await tx.select().from(k.knowledgeIndexBuilds).where(and(eq(k.knowledgeIndexBuilds.releaseId, id), eq(k.knowledgeIndexBuilds.buildSpecHash, specHash)))
      if (existing) return
      if (release.revision !== input.expectedRevision) throw conflict(release.revision)
      if (!['draft', 'failed', 'ready'].includes(release.status) || release.revokedAt) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'This release cannot start another build.')
      const material = await loadReleaseMaterial(tx, manifest, Boolean(release.firstActivatedAt))
      if (material.issues.length) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', material.issues[0]!.message)
      const profile = await releaseEmbeddingProfile(tx, manifest.embeddingProfileVersionId)
      let spaceId: string | null = null
      if (profile) {
        const fingerprint = contentFingerprint({ profileVersionId: profile.id, configHash: profile.configHash, inputFormatVersion: KNOWLEDGE_PROJECTION_VERSION, normalization: 'none' })
        await tx.insert(k.knowledgeEmbeddingSpaces).values({ id: newId('kes'), fingerprint, provider: profile.provider, modelRevision: profile.model, dimensions: profile.dimensions!, distance: profile.distance!, normalization: 'none', inputFormatVersion: KNOWLEDGE_PROJECTION_VERSION }).onConflictDoNothing({ target: k.knowledgeEmbeddingSpaces.fingerprint })
        spaceId = (await tx.select().from(k.knowledgeEmbeddingSpaces).where(eq(k.knowledgeEmbeddingSpaces.fingerprint, fingerprint)))[0]!.id
      }
      const buildId = newId('kib')
      await tx.insert(k.knowledgeIndexBuilds).values({ id: buildId, releaseId: id, embeddingProfileVersionId: profile?.id ?? null, embeddingSpaceId: spaceId, ...spec, buildSpecHash: specHash })
      const snapshot = { format: 'knowledge-index-v1', releaseId: id, buildId, manifestHash: release.manifestHash, specHash, mode: input.mode, profileVersionId: profile?.id ?? null }
      const job = await enqueueKnowledgeJob(tx, { kind: 'index', targetId: buildId, inputSnapshot: snapshot, idempotencyKey: `index:${id}:${specHash}`, items: [...material.projections.map(projection => ({ key: projection.id, inputHash: projection.contentHash })), { key: 'finalize', inputHash: specHash }] })
      await tx.update(k.knowledgeReleases).set({ status: 'building', revision: release.revision + 1 }).where(eq(k.knowledgeReleases.id, id))
      await audit(tx, actor, 'release.build', 'release', id, release.manifestHash, specHash, { buildId, jobId: job.id, mode: input.mode })
    })
    return this.get(id)
  }
  proposal() { return proposeKnowledgeRelease(this.db) }
  async active() { const [row] = await this.db.select().from(k.knowledgeActiveRelease); return KnowledgeActivePointerSchema.parse({ ...row, activatedAt: row?.activatedAt?.toISOString() ?? null }) }
  async activate(id: string, input: Parameters<KnowledgePublicationRepository['activate']>[1], actor: KnowledgeWriteActor, rollback: boolean) {
    await this.db.transaction(async tx => {
      await graphLock(tx)
      const [pointer] = await tx.select().from(k.knowledgeActiveRelease).where(eq(k.knowledgeActiveRelease.singletonKey, 'platform')).for('update')
      const [previous] = await tx.select().from(k.knowledgeReleaseEvents).where(eq(k.knowledgeReleaseEvents.requestId, actor.requestId))
      if (previous) {
        if (previous.releaseId !== id || previous.operatorId !== actor.userId || previous.reportHash !== input.reportHash || previous.action !== (rollback ? 'rollback' : 'activate')) throw conflict(pointer!.revision)
        return
      }
      if (pointer!.revision !== input.expectedPointerRevision) throw knowledgeError('KNOWLEDGE_ACTIVE_RELEASE_CHANGED', 'The active release changed. Compare the current release before retrying.', { currentRevision: pointer!.revision })
      const { release, manifest, policy } = await readRelease(tx, id)
      if (release.revokedAt) throw knowledgeError('KNOWLEDGE_RELEASE_REVOKED', 'This release has been revoked.')
      const [build] = await tx.select().from(k.knowledgeIndexBuilds).where(and(eq(k.knowledgeIndexBuilds.id, input.buildId), eq(k.knowledgeIndexBuilds.releaseId, id)))
      const [job] = build ? await tx.select().from(k.knowledgeJobs).where(and(eq(k.knowledgeJobs.targetId, build.id), eq(k.knowledgeJobs.kind, 'index'))) : []
      if (release.status !== 'ready' || !build || build.status !== 'succeeded' || job?.state !== 'succeeded' || job.cancelRequestedAt || build.reportHash !== input.reportHash || contentFingerprint(build.reportJson) !== input.reportHash || build.manifestHash !== release.manifestHash) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'The build and its report must be complete and match this manifest.')
      const report = KnowledgeBuildReportSchema.safeParse(build.reportJson)
      if (!report.success || !report.data.testsPassed || report.data.conclusion === 'blocked' || report.data.issues.some(issue => issue.severity === 'blocker')) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'The build report has blocking validation failures.')
      if (rollback && !release.firstActivatedAt) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'Only previously activated releases can be rolled back to.')
      if (!manifest.embeddingProfileVersionId && !policy.sourcePolicy.allowLexicalOnlyProduction) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'This policy requires a complete semantic index for production.')
      await releaseEmbeddingProfile(tx, manifest.embeddingProfileVersionId)
      const material = await loadReleaseMaterial(tx, manifest, Boolean(release.firstActivatedAt))
      if (material.issues.length) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', material.issues[0]!.message)
      const [total] = await tx.select({ total: count() }).from(k.knowledgeSearchUnits).where(eq(k.knowledgeSearchUnits.buildId, build.id))
      if (total!.total !== material.projections.length) throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'The index is incomplete.')
      const now = new Date()
      await tx.update(k.knowledgeActiveRelease).set({ releaseId: id, buildId: build.id, revision: pointer!.revision + 1, activatedAt: now, activatedBy: actor.userId }).where(eq(k.knowledgeActiveRelease.singletonKey, 'platform'))
      await tx.update(k.knowledgeReleases).set({ firstActivatedAt: release.firstActivatedAt ?? now }).where(eq(k.knowledgeReleases.id, id))
      await tx.insert(k.knowledgeReleaseEvents).values({ id: newId('kre'), releaseId: id, action: rollback ? 'rollback' : 'activate', expectedPointerRevision: input.expectedPointerRevision, operatorId: actor.userId, reason: input.reason, reportHash: input.reportHash, requestId: actor.requestId })
      await audit(tx, actor, rollback ? 'release.rollback' : 'release.activate', 'release', id, null, release.manifestHash, { buildId: build.id, revision: pointer!.revision + 1 })
    })
    return this.active()
  }
  async revoke(id: string, input: KnowledgeReleaseRevoke, actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      await graphLock(tx)
      const [pointer] = await tx.select().from(k.knowledgeActiveRelease).for('update'), [release] = await tx.select().from(k.knowledgeReleases).where(eq(k.knowledgeReleases.id, id)).for('update')
      if (!release) throw notFound()
      if (release.revokedAt) return
      if (release.revision !== input.expectedRevision) throw conflict(release.revision)
      if (pointer!.revision !== input.expectedPointerRevision) throw knowledgeError('KNOWLEDGE_ACTIVE_RELEASE_CHANGED', 'The active release changed. Review it before revoking.')
      await tx.update(k.knowledgeReleases).set({ status: 'revoked', revokedAt: new Date(), revision: release.revision + 1 }).where(eq(k.knowledgeReleases.id, id))
      if (pointer!.releaseId === id) await tx.update(k.knowledgeActiveRelease).set({ releaseId: null, buildId: null, revision: pointer!.revision + 1, activatedBy: actor.userId, activatedAt: new Date() }).where(eq(k.knowledgeActiveRelease.singletonKey, 'platform'))
      await tx.insert(k.knowledgeReleaseEvents).values({ id: newId('kre'), releaseId: id, action: 'revoke', expectedPointerRevision: input.expectedPointerRevision, operatorId: actor.userId, reason: input.reason, requestId: actor.requestId })
      await audit(tx, actor, 'release.revoke', 'release', id, release.manifestHash, null, { reason: input.reason })
    })
    return this.get(id)
  }
  async settings() { const [row] = await this.db.select().from(k.knowledgeRuntimeSettings); return KnowledgeRuntimeStateSchema.parse({ enabled: row!.enabled, enabledStages: row!.enabledStages, revision: row!.revision, rollout: row!.rolloutJson }) }
  async updateSettings(input: KnowledgeRuntimeUpdate, actor: KnowledgeWriteActor) {
    await this.db.transaction(async tx => {
      const [current] = await tx.select().from(k.knowledgeRuntimeSettings).for('update')
      if (current!.revision !== input.expectedRevision) throw conflict(current!.revision)
      await tx.update(k.knowledgeRuntimeSettings).set({ enabled: input.enabled, enabledStages: input.enabledStages, rolloutJson: input.rollout, revision: current!.revision + 1, updatedBy: actor.userId }).where(eq(k.knowledgeRuntimeSettings.singletonKey, 'platform'))
      await audit(tx, actor, 'runtime.settings', 'runtime', 'platform', null, contentFingerprint(input))
    })
    return this.settings()
  }
}
