import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm'
import { KnowledgeEvaluationCaseSchema, KnowledgeEvaluationRunSchema, KnowledgeLabResultSchema, type KnowledgeEvaluateRequest, type KnowledgeLabRequest, type KnowledgeSaveEvaluationCase } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient } from '../../../db/client'
import * as k from '../../../db/knowledge-schema'
import { contentFingerprint } from '../domain/content-fingerprint'
import { knowledgeError } from '../knowledge-error'
import { audit, conflict, newId, notFound } from './knowledge-db.helpers'
import { readRelease } from './knowledge-release-material'
import { checkpointKnowledgeItem, enqueueKnowledgeJob, lockKnowledgeLease } from './drizzle-knowledge-jobs.repository'
import type { KnowledgeRunBinding } from '../knowledge-runtime.port'
import type { KnowledgeWriteActor } from './knowledge-content.repository'
import type { KnowledgeLease } from './knowledge-jobs.repository'
import type { KnowledgeLabRepository } from './knowledge-lab.repository'
import { latestKnowledgeRetrievalProfiles, type KnowledgeRetrievalProfiles } from './knowledge-retrieval-models'

const caseDto = (identity: typeof k.knowledgeEvaluationCases.$inferSelect, version: typeof k.knowledgeEvaluationCaseVersions.$inferSelect) => KnowledgeEvaluationCaseSchema.parse({ id: identity.id, versionId: version.id, version: version.version, revision: identity.revision, contentHash: version.contentHash, content: { title: version.title, facts: version.inputFacts, expectedInclude: version.expectedInclude, expectedExclude: version.expectedExclude, invariants: version.invariants, tags: version.tags } })
export class DrizzleKnowledgeLabRepository implements KnowledgeLabRepository {
  constructor(private readonly db: MinaDbClient) {}
  async createLab(input: KnowledgeLabRequest, actor: KnowledgeWriteActor, fixedProfiles?: KnowledgeRetrievalProfiles) {
    return this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(current_schema()), hashtext(${actor.userId + ':' + actor.requestId}))`)
      const [previous] = await tx.select().from(k.knowledgeAuditEvents).where(and(eq(k.knowledgeAuditEvents.action, 'lab.create'), eq(k.knowledgeAuditEvents.actorId, actor.userId), eq(k.knowledgeAuditEvents.requestId, actor.requestId)))
      if (previous) {
        if (previous.afterHash !== contentFingerprint(input)) throw conflict(0)
        const [binding] = await tx.select().from(k.knowledgeRunBindings).where(eq(k.knowledgeRunBindings.labRunId, previous.targetId))
        if (!binding) throw notFound()
        return { id: previous.targetId, binding: { id: binding.id, decision: 'enabled', releaseId: binding.releaseId!, buildId: binding.buildId!, policyVersionId: binding.policyVersionId! } as KnowledgeRunBinding }
      }
      const { release } = await readRelease(tx, input.releaseId)
      const [build] = await tx.select().from(k.knowledgeIndexBuilds).where(and(eq(k.knowledgeIndexBuilds.id, input.buildId), eq(k.knowledgeIndexBuilds.releaseId, input.releaseId)))
      if (release.revokedAt) throw knowledgeError('KNOWLEDGE_RELEASE_REVOKED', 'This release has been revoked.')
      if (!build || build.status !== 'succeeded') throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'Laboratory retrieval requires a complete fixed build.')
      const id = newId('kel'), bindingId = newId('krb')
      const models = fixedProfiles ?? await latestKnowledgeRetrievalProfiles(tx)
      await tx.insert(k.knowledgeEvaluationRuns).values({ id, releaseId: release.id, buildId: build.id, suiteHash: contentFingerprint(input), kind: 'lab', inputSnapshot: input, modelConfigSnapshot: { profileVersionId: build.embeddingProfileVersionId, policyVersionId: release.policyVersionId, ...models }, state: 'running', artifactRefs: [], createdBy: actor.userId })
      await tx.insert(k.knowledgeRunBindings).values({ id: bindingId, labRunId: id, releaseId: release.id, buildId: build.id, policyVersionId: release.policyVersionId, decision: 'enabled', enabledStages: ['storyboard', 'image_prompt', 'video_prompt'], ...models })
      await audit(tx, actor, 'lab.create', 'evaluation_run', id, null, contentFingerprint(input))
      return { id, binding: { id: bindingId, decision: 'enabled', releaseId: release.id, buildId: build.id, policyVersionId: release.policyVersionId } as KnowledgeRunBinding }
    })
  }
  async getLab(id: string) {
    const [row] = await this.db.select({ run: k.knowledgeEvaluationRuns, retrieval: k.knowledgeRetrievals, snapshot: k.knowledgeContextSnapshots }).from(k.knowledgeEvaluationRuns).innerJoin(k.knowledgeRunBindings, eq(k.knowledgeRunBindings.labRunId, k.knowledgeEvaluationRuns.id)).innerJoin(k.knowledgeRetrievals, eq(k.knowledgeRetrievals.bindingId, k.knowledgeRunBindings.id)).innerJoin(k.knowledgeContextSnapshots, eq(k.knowledgeContextSnapshots.retrievalId, k.knowledgeRetrievals.id)).where(eq(k.knowledgeEvaluationRuns.id, id))
    if (!row) throw notFound()
    const items = await this.db.select({ item: k.knowledgeRetrievalItems, entity: k.knowledgeEntityVersions }).from(k.knowledgeRetrievalItems).innerJoin(k.knowledgeEntityVersions, eq(k.knowledgeEntityVersions.id, k.knowledgeRetrievalItems.entityVersionId)).where(eq(k.knowledgeRetrievalItems.retrievalId, row.retrieval.id)).orderBy(asc(k.knowledgeRetrievalItems.id))
    return KnowledgeLabResultSchema.parse({ id, releaseId: row.run.releaseId, buildId: row.run.buildId, state: row.retrieval.state, plan: row.retrieval.needPlan, scenePlans: row.retrieval.scenePlans, snapshot: { id: row.snapshot.id, text: row.snapshot.contextText, hash: row.snapshot.contextHash, tokenCount: row.snapshot.tokenCount, degradedReason: row.retrieval.degradedReason }, items: items.map(({ item, entity }) => ({ entityId: entity.entityId, entityVersionId: entity.id, title: entity.title, projectionId: item.projectionId, outcome: item.outcome, reasonCode: item.reasonCode, score: item.scoreJson, scope: item.scopeBinding })), timings: row.retrieval.timingsJson })
  }
  async completeLab(id: string) {
    const result = await this.getLab(id)
    await this.db.update(k.knowledgeEvaluationRuns).set({ state: 'succeeded', summary: { snapshotId: result.snapshot.id, degradedReason: result.snapshot.degradedReason, selected: result.items.filter(item => ['selected', 'dependency'].includes(item.outcome)).length } }).where(eq(k.knowledgeEvaluationRuns.id, id))
    return result
  }
  async saveCase(id: string | null, input: KnowledgeSaveEvaluationCase, actor: KnowledgeWriteActor) {
    return this.db.transaction(async tx => {
      const key = id ?? newId('kec')
      if (!id) await tx.insert(k.knowledgeEvaluationCases).values({ id: key })
      const [identity] = await tx.select().from(k.knowledgeEvaluationCases).where(eq(k.knowledgeEvaluationCases.id, key)).for('update')
      if (!identity) throw notFound()
      if (id && input.expectedRevision !== identity.revision) throw conflict(identity.revision)
      const [head] = identity.headVersionId ? await tx.select().from(k.knowledgeEvaluationCaseVersions).where(eq(k.knowledgeEvaluationCaseVersions.id, identity.headVersionId)) : []
      const content = input.content
      const [version] = await tx.insert(k.knowledgeEvaluationCaseVersions).values({ id: newId('kecv'), caseId: key, version: (head?.version ?? 0) + 1, contentHash: contentFingerprint(content), title: content.title, inputFacts: content.facts, expectedInclude: content.expectedInclude, expectedExclude: content.expectedExclude, invariants: content.invariants, tags: content.tags }).returning()
      const [updated] = await tx.update(k.knowledgeEvaluationCases).set({ headVersionId: version!.id, revision: id ? identity.revision + 1 : identity.revision }).where(eq(k.knowledgeEvaluationCases.id, key)).returning()
      await audit(tx, actor, 'evaluation.case.save', 'evaluation_case', key, head?.contentHash ?? null, version!.contentHash)
      return caseDto(updated!, version!)
    })
  }
  async cases(query: { page: number; pageSize: number }) {
    const rows = await this.db.select({ identity: k.knowledgeEvaluationCases, version: k.knowledgeEvaluationCaseVersions }).from(k.knowledgeEvaluationCases).innerJoin(k.knowledgeEvaluationCaseVersions, eq(k.knowledgeEvaluationCaseVersions.id, k.knowledgeEvaluationCases.headVersionId)).orderBy(asc(k.knowledgeEvaluationCases.id)).limit(query.pageSize).offset((query.page - 1) * query.pageSize)
    const [total] = await this.db.select({ n: count() }).from(k.knowledgeEvaluationCases)
    return { items: rows.map(row => caseDto(row.identity, row.version)), total: total!.n, ...query }
  }
  async caseVersions(ids: string[]) {
    const rows = await this.db.select({ identity: k.knowledgeEvaluationCases, version: k.knowledgeEvaluationCaseVersions }).from(k.knowledgeEvaluationCaseVersions).innerJoin(k.knowledgeEvaluationCases, eq(k.knowledgeEvaluationCases.id, k.knowledgeEvaluationCaseVersions.caseId)).where(inArray(k.knowledgeEvaluationCaseVersions.id, ids)).orderBy(asc(k.knowledgeEvaluationCaseVersions.id))
    if (rows.length !== ids.length) throw notFound()
    return rows.map(row => caseDto(row.identity, row.version))
  }
  async queue(input: KnowledgeEvaluateRequest, actor: KnowledgeWriteActor) {
    const cases = await this.caseVersions([...new Set(input.caseVersionIds)].sort()), suiteHash = contentFingerprint(cases.map(item => ({ id: item.versionId, hash: item.contentHash })))
    const id = await this.db.transaction(async tx => {
      const { release } = await readRelease(tx, input.releaseId)
      const [build] = await tx.select().from(k.knowledgeIndexBuilds).where(and(eq(k.knowledgeIndexBuilds.id, input.buildId), eq(k.knowledgeIndexBuilds.releaseId, input.releaseId)))
      if (release.revokedAt || build?.status !== 'succeeded') throw knowledgeError('KNOWLEDGE_BUILD_NOT_READY', 'Evaluation requires a complete, non-revoked build.')
      const requestHash = contentFingerprint({ ...input, caseVersionIds: cases.map(item => item.versionId), suiteHash }), idempotencyKey = `evaluate:${contentFingerprint({ actorId: actor.userId, requestId: actor.requestId })}`
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(current_schema()), hashtext(${idempotencyKey}))`)
      const [previous] = await tx.select().from(k.knowledgeAuditEvents).where(and(eq(k.knowledgeAuditEvents.action, 'evaluation.start'), eq(k.knowledgeAuditEvents.actorId, actor.userId), eq(k.knowledgeAuditEvents.requestId, actor.requestId)))
      if (previous) { if (previous.beforeHash !== requestHash) throw conflict(0); return previous.targetId }
      const models = await latestKnowledgeRetrievalProfiles(tx)
      const id = newId('kerun'), snapshot = { ...input, caseVersionIds: cases.map(item => item.versionId), suiteHash, actorId: actor.userId, runId: id, profileVersionId: build.embeddingProfileVersionId, ...models, format: 'knowledge-evaluate-v1' }
      await tx.insert(k.knowledgeEvaluationRuns).values({ id, releaseId: release.id, buildId: build.id, suiteHash, kind: 'retrieval', inputSnapshot: snapshot, modelConfigSnapshot: { profileVersionId: build.embeddingProfileVersionId, ...models }, state: 'queued', artifactRefs: [], createdBy: actor.userId })
      await enqueueKnowledgeJob(tx, { kind: 'evaluate', targetId: id, inputSnapshot: snapshot, idempotencyKey, items: [...cases.map(item => ({ key: item.versionId, inputHash: item.contentHash })), { key: 'finalize', inputHash: suiteHash }] })
      await audit(tx, actor, 'evaluation.start', 'evaluation_run', id, requestHash, suiteHash)
      return id
    })
    return this.getRun(id)
  }
  async getRun(id: string) {
    const [row] = await this.db.select({ run: k.knowledgeEvaluationRuns, jobId: k.knowledgeJobs.id, jobState: k.knowledgeJobs.state }).from(k.knowledgeEvaluationRuns).leftJoin(k.knowledgeJobs, and(eq(k.knowledgeJobs.targetId, k.knowledgeEvaluationRuns.id), eq(k.knowledgeJobs.kind, 'evaluate'))).where(eq(k.knowledgeEvaluationRuns.id, id))
    if (!row) throw notFound()
    return KnowledgeEvaluationRunSchema.parse({ ...row.run, state: row.jobState ?? row.run.state, jobId: row.jobId, createdAt: row.run.createdAt.toISOString() })
  }
  async runs(query: { page: number; pageSize: number }) {
    const rows = await this.db.select({ id: k.knowledgeEvaluationRuns.id }).from(k.knowledgeEvaluationRuns).where(eq(k.knowledgeEvaluationRuns.kind, 'retrieval')).orderBy(desc(k.knowledgeEvaluationRuns.createdAt)).limit(query.pageSize).offset((query.page - 1) * query.pageSize), [total] = await this.db.select({ n: count() }).from(k.knowledgeEvaluationRuns).where(eq(k.knowledgeEvaluationRuns.kind, 'retrieval'))
    return { items: await Promise.all(rows.map(row => this.getRun(row.id))), total: total!.n, ...query }
  }
  async checkpoint(lease: KnowledgeLease, runId: string, versionId: string, result: Parameters<KnowledgeLabRepository['checkpoint']>[3]) {
    await this.db.transaction(async tx => {
      const job = await lockKnowledgeLease(tx, lease); if (job.targetId !== runId || job.kind !== 'evaluate') throw notFound()
      const [row] = await tx.select().from(k.knowledgeEvaluationRuns).where(eq(k.knowledgeEvaluationRuns.id, runId)).for('update')
      if (!row) throw notFound()
      const results = (row.summary as { results?: Record<string, unknown> } | null)?.results ?? {}
      await tx.update(k.knowledgeEvaluationRuns).set({ state: 'running', summary: { results: { ...results, [versionId]: result } } }).where(eq(k.knowledgeEvaluationRuns.id, runId))
      await checkpointKnowledgeItem(tx, lease, versionId, result.labId)
    })
  }
  async finalize(lease: KnowledgeLease, runId: string) {
    await this.db.transaction(async tx => {
      const job = await lockKnowledgeLease(tx, lease); if (job.targetId !== runId || job.kind !== 'evaluate') throw notFound()
      const [row] = await tx.select().from(k.knowledgeEvaluationRuns).where(eq(k.knowledgeEvaluationRuns.id, runId)).for('update')
      if (!row) throw notFound()
      const results = (row.summary as { results?: Record<string, { recall: number; recallAt20?: number; forbidden: string[]; degraded: boolean }> } | null)?.results ?? {}, values = Object.values(results)
      const [unfinished] = await tx.select({ n: count() }).from(k.knowledgeJobItems).where(and(eq(k.knowledgeJobItems.jobId, lease.jobId), sql`${k.knowledgeJobItems.itemKey} <> 'finalize'`, sql`${k.knowledgeJobItems.state} <> 'succeeded'`))
      const recall = values.length ? values.reduce((n, value) => n + value.recall, 0) / values.length : 0, forbidden = values.reduce((n, value) => n + value.forbidden.length, 0), degraded = values.filter(value => value.degraded).length
      const recallAt20 = values.length ? values.reduce((n, value) => n + (value.recallAt20 ?? 0), 0) / values.length : 0
      await tx.update(k.knowledgeEvaluationRuns).set({ state: unfinished!.n ? 'failed' : 'succeeded', summary: { invariantsVerification: 'manual_review_required', results, count: values.length, recall, recallAt20, forbidden, degraded, passed: !unfinished!.n && !forbidden && !degraded && recallAt20 >= 0.9 } }).where(eq(k.knowledgeEvaluationRuns.id, runId))
      if (unfinished!.n) await tx.update(k.knowledgeJobItems).set({ state: 'failed', errorCode: 'KNOWLEDGE_EVALUATION_INCOMPLETE' }).where(and(eq(k.knowledgeJobItems.jobId, lease.jobId), eq(k.knowledgeJobItems.itemKey, 'finalize')))
      else await checkpointKnowledgeItem(tx, lease, 'finalize', runId)
    })
  }
}
