import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { KnowledgeModelParametersSchema, KnowledgeRuntimeSettingsSchema, type KnowledgeNeedPlan, type KnowledgeTaskFacts } from '@mina/contracts/modules/knowledge'
import type { MinaDbClient } from '../../../db/client'
import { chatAssistantRuns, users } from '../../../db/schema'
import * as k from '../../../db/knowledge-schema'
import { textHash } from '../domain/content-fingerprint'
import type { RetrievalCatalog, RetrievalResult } from '../domain/retrieval'
import { knowledgeError } from '../knowledge-error'
import type { KnowledgeContextSnapshot, KnowledgeRunBinding, KnowledgeRunBindingInput } from '../knowledge-runtime.port'
import { KnowledgeRetrievalAccountingError } from '../knowledge-runtime.port'
import { newId, notFound, type KnowledgeDb } from './knowledge-db.helpers'
import { readRelease } from './knowledge-release-material'
import type { KnowledgeRuntimeRepository, KnowledgeRuntimeMaterial, KnowledgeRetrievalModel } from './knowledge-runtime.repository'
import { latestKnowledgeRetrievalProfiles } from './knowledge-retrieval-models'

const bindingDto = (row: typeof k.knowledgeRunBindings.$inferSelect): KnowledgeRunBinding => row.decision === 'enabled' ? { id: row.id, decision: 'enabled', releaseId: row.releaseId!, buildId: row.buildId!, policyVersionId: row.policyVersionId! } : { id: row.id, decision: row.decision === 'off' ? 'off' : 'skipped', reason: row.decisionReason ?? 'not_eligible' }
export async function assertKnowledgeBinding(db: KnowledgeDb, binding: KnowledgeRunBinding) {
  if (binding.decision !== 'enabled') return
  const [row] = await db.select({ binding: k.knowledgeRunBindings, release: k.knowledgeReleases, build: k.knowledgeIndexBuilds }).from(k.knowledgeRunBindings).innerJoin(k.knowledgeReleases, eq(k.knowledgeReleases.id, k.knowledgeRunBindings.releaseId)).innerJoin(k.knowledgeIndexBuilds, eq(k.knowledgeIndexBuilds.id, k.knowledgeRunBindings.buildId)).where(eq(k.knowledgeRunBindings.id, binding.id))
  if (!row || row.binding.releaseId !== binding.releaseId || row.binding.buildId !== binding.buildId || row.binding.policyVersionId !== binding.policyVersionId || row.build.status !== 'succeeded') throw knowledgeError('KNOWLEDGE_UNAVAILABLE', 'The fixed knowledge run binding is unavailable.')
  if (row.release.revokedAt) throw knowledgeError('KNOWLEDGE_RELEASE_REVOKED', 'The knowledge release for this run was revoked. Start a new run after the platform configuration is corrected.')
}
async function readSnapshot(db: KnowledgeDb, retrievalId: string): Promise<KnowledgeContextSnapshot | undefined> {
  const [row] = await db.select({ snapshot: k.knowledgeContextSnapshots, retrieval: k.knowledgeRetrievals }).from(k.knowledgeRetrievals).leftJoin(k.knowledgeContextSnapshots, eq(k.knowledgeRetrievals.id, k.knowledgeContextSnapshots.retrievalId)).where(eq(k.knowledgeRetrievals.id, retrievalId))
  if (row?.retrieval.state === 'failed' && row.retrieval.degradedReason === 'accounting_failed') throw new KnowledgeRetrievalAccountingError()
  if (!row?.snapshot) return undefined
  if (textHash(row.snapshot.contextText) !== row.snapshot.contextHash) throw knowledgeError('KNOWLEDGE_UNAVAILABLE', 'Knowledge snapshot integrity verification failed.')
  const constraints = await db.select({ entityVersionId: k.knowledgeRetrievalItems.entityVersionId, instruction: k.knowledgeProjections.text }).from(k.knowledgeRetrievalItems).innerJoin(k.knowledgeEntityVersions, eq(k.knowledgeEntityVersions.id, k.knowledgeRetrievalItems.entityVersionId)).innerJoin(k.knowledgeProjections, eq(k.knowledgeProjections.id, k.knowledgeRetrievalItems.projectionId)).where(and(eq(k.knowledgeRetrievalItems.retrievalId, retrievalId), inArray(k.knowledgeRetrievalItems.outcome, ['selected', 'dependency']), eq(k.knowledgeEntityVersions.strength, 'constraint'))).orderBy(asc(k.knowledgeProjections.id))
  return { id: row.snapshot.id, text: row.snapshot.contextText, hash: row.snapshot.contextHash, tokenCount: row.snapshot.tokenCount, visibility: row.snapshot.contextText ? 'platform_restricted' : 'user', degradedReason: row.retrieval.degradedReason, constraints }
}
export class DrizzleKnowledgeRuntimeRepository implements KnowledgeRuntimeRepository {
  constructor(private readonly db: MinaDbClient) {}
  async bind(input: KnowledgeRunBindingInput, enabled: boolean) {
    return this.db.transaction(async tx => {
      // The caller's role flag is advisory. Persisted ownership/role are authority.
      const [run] = await tx.select({ id: chatAssistantRuns.id, role: users.role }).from(chatAssistantRuns).innerJoin(users, eq(users.id, chatAssistantRuns.userId)).where(and(eq(chatAssistantRuns.id, input.assistantRunId), eq(chatAssistantRuns.accountId, input.accountId))).for('update', { of: chatAssistantRuns })
      if (!run) throw notFound()
      const [existing] = await tx.select().from(k.knowledgeRunBindings).where(eq(k.knowledgeRunBindings.assistantRunId, run.id))
      if (existing) return bindingDto(existing)
      const [settingsRow] = await tx.select().from(k.knowledgeRuntimeSettings).for('share'), settings = KnowledgeRuntimeSettingsSchema.parse({ enabled: settingsRow!.enabled, enabledStages: settingsRow!.enabledStages, rollout: settingsRow!.rolloutJson })
      const [sources] = await tx.select().from(k.knowledgeRetrievalModelSettings).for('share')
      const [pointer] = await tx.select().from(k.knowledgeActiveRelease).for('share')
      const bucket = parseInt(textHash(input.accountId).slice(0, 8), 16) % 100
      let reason = !enabled || !settings.enabled ? 'runtime_disabled' : !pointer?.releaseId ? 'no_active_release' : settings.rollout.adminOnly && run.role !== 'admin' ? 'admin_rollout_only' : bucket >= settings.rollout.percentage ? 'outside_rollout' : null
      let versions: { releaseId: string; buildId: string; policyVersionId: string } | undefined
      if (!reason) {
        const { release, policy } = await readRelease(tx, pointer!.releaseId!)
        const [build] = await tx.select().from(k.knowledgeIndexBuilds).where(eq(k.knowledgeIndexBuilds.id, pointer!.buildId!))
        // Selecting follow-user is an explicit platform opt-in to that run's
        // credential. Other release and rollout gates remain independent.
        const allowUserCredential = policy.sourcePolicy.allowUserCredential || sources!.planning === 'user' || sources!.reranking === 'user'
        reason = release.revokedAt ? 'release_revoked' : !build || build.status !== 'succeeded' ? 'build_unavailable' : input.promptSource !== 'system' && !policy.sourcePolicy.allowUserPrompt ? 'user_prompt_disabled' : input.credentialSource === 'user' && !allowUserCredential ? 'user_credential_disabled' : null
        if (!reason) versions = { releaseId: release.id, buildId: build!.id, policyVersionId: release.policyVersionId }
      }
      const models = versions ? await latestKnowledgeRetrievalProfiles(tx) : { planningProfileVersionId: null, rerankingProfileVersionId: null }
      const [created] = await tx.insert(k.knowledgeRunBindings).values({ id: newId('krb'), assistantRunId: run.id, enabledStages: settings.enabledStages, decision: versions ? 'enabled' : reason === 'runtime_disabled' ? 'off' : 'skipped', decisionReason: reason, ...versions,
        planningSource: sources!.planning, rerankingSource: sources!.reranking,
        planningProfileVersionId: sources!.planning === 'platform' ? models.planningProfileVersionId : null,
        rerankingProfileVersionId: sources!.reranking === 'platform' ? models.rerankingProfileVersionId : null,
      }).returning()
      return bindingDto(created!)
    })
  }
  async assertUsable(binding: KnowledgeRunBinding) { await assertKnowledgeBinding(this.db, binding) }
  async stageEnabled(binding: KnowledgeRunBinding, stage: KnowledgeTaskFacts['stage']) { if (!binding.id) return false; const [row] = await this.db.select().from(k.knowledgeRunBindings).where(eq(k.knowledgeRunBindings.id, binding.id)); return Boolean(row?.enabledStages.includes(stage)) }
  async material(binding: KnowledgeRunBinding): Promise<KnowledgeRuntimeMaterial> {
    await this.assertUsable(binding)
    if (binding.decision !== 'enabled') throw notFound()
    const { manifest, policy, policyHash } = await readRelease(this.db, binding.releaseId)
    const [fixed] = await this.db.select().from(k.knowledgeRunBindings).where(eq(k.knowledgeRunBindings.id, binding.id))
    const [run] = fixed!.assistantRunId ? await this.db.select({ id: chatAssistantRuns.id, accountId: chatAssistantRuns.accountId }).from(chatAssistantRuns).where(eq(chatAssistantRuns.id, fixed!.assistantRunId)) : []
    const profileIds = [fixed!.planningProfileVersionId, fixed!.rerankingProfileVersionId].filter((id): id is string => Boolean(id))
    const models = profileIds.length ? await this.db.select().from(k.knowledgeModelProfileVersions).where(inArray(k.knowledgeModelProfileVersions.id, profileIds)) : []
    const modelConfig = (id: string | null, source: string): KnowledgeRetrievalModel | null => {
      if (source === 'user') return run ? { source: 'user', assistantRunId: run.id, accountId: run.accountId, timeoutMs: 60000, maxInputTokens: 24000 } : null
      const model = models.find(model => model.id === id)
      if (!model) return null
      const parameters = KnowledgeModelParametersSchema.parse(model.parameters)
      return { profileVersionId: model.id, timeoutMs: parameters.timeoutMs, maxInputTokens: parameters.maxInputTokens }
    }
    const [bases, entries, projected, edges, evidence, builds] = await Promise.all([
      this.db.select({ identity: k.knowledgeBases, version: k.knowledgeBaseVersions }).from(k.knowledgeBaseVersions).innerJoin(k.knowledgeBases, eq(k.knowledgeBases.id, k.knowledgeBaseVersions.baseId)).where(inArray(k.knowledgeBaseVersions.id, manifest.baseVersionIds)),
      this.db.select({ identity: k.knowledgeEntities, version: k.knowledgeEntityVersions }).from(k.knowledgeEntityVersions).innerJoin(k.knowledgeEntities, eq(k.knowledgeEntities.id, k.knowledgeEntityVersions.entityId)).where(inArray(k.knowledgeEntityVersions.id, manifest.entityVersionIds)),
      this.db.select({ projection: k.knowledgeProjections, unit: k.knowledgeSearchUnits }).from(k.knowledgeSearchUnits).innerJoin(k.knowledgeProjections, eq(k.knowledgeProjections.id, k.knowledgeSearchUnits.projectionId)).where(eq(k.knowledgeSearchUnits.buildId, binding.buildId)),
      this.db.select({ identity: k.knowledgeRelations, version: k.knowledgeRelationVersions }).from(k.knowledgeRelationVersions).innerJoin(k.knowledgeRelations, eq(k.knowledgeRelations.id, k.knowledgeRelationVersions.relationId)).where(inArray(k.knowledgeRelationVersions.id, manifest.relationVersionIds)),
      this.db.select().from(k.knowledgeRelationEvidence).where(inArray(k.knowledgeRelationEvidence.relationVersionId, manifest.relationVersionIds)),
      this.db.select({ build: k.knowledgeIndexBuilds, dimensions: k.knowledgeEmbeddingSpaces.dimensions }).from(k.knowledgeIndexBuilds).leftJoin(k.knowledgeEmbeddingSpaces, eq(k.knowledgeEmbeddingSpaces.id, k.knowledgeIndexBuilds.embeddingSpaceId)).where(eq(k.knowledgeIndexBuilds.id, binding.buildId)),
    ])
    const projectionMap = new Map<string, RetrievalCatalog['entries'][number]['projections']>()
    for (const { projection, unit } of projected) { const list = projectionMap.get(projection.entityVersionId) ?? []; list.push({ id: projection.id, stage: projection.stage, slot: projection.slot, text: projection.text, when: projection.applicabilityJson, tokens: unit.tokens }); projectionMap.set(projection.entityVersionId, list) }
    const catalog: RetrievalCatalog = {
      bases: bases.map(({ identity, version }) => ({ id: identity.id, key: identity.key, name: version.name, routingSummary: version.routingSummary, stages: version.enabledStages as KnowledgeTaskFacts['stage'][] })),
      entries: entries.map(({ identity, version }) => ({ id: identity.id, versionId: version.id, baseId: identity.primaryBaseId, kind: identity.kind, title: version.title, aliases: version.aliases, summary: version.summary, applicability: version.applicabilityJson, strength: version.strength, projections: projectionMap.get(version.id) ?? [] })),
      relations: edges.map(({ identity, version }) => ({ id: identity.id, type: identity.type, fromEntityId: version.fromEntityId, toEntityId: version.toEntityId, fromVersionId: version.fromVersionId, toVersionId: version.toVersionId, condition: version.conditionJson, origin: version.origin, rationale: version.rationale, evidenceSpanIds: evidence.filter(item => item.relationVersionId === version.id).map(item => item.spanId) })),
    }
    return { ...(run ? { run: { assistantRunId: run.id, accountId: run.accountId } } : {}), catalog, policy, policyHash, profileVersionId: manifest.embeddingProfileVersionId, spaceId: builds[0]!.build.embeddingSpaceId, dimensions: builds[0]!.dimensions, planning: modelConfig(fixed!.planningProfileVersionId, fixed!.planningSource), reranking: modelConfig(fixed!.rerankingProfileVersionId, fixed!.rerankingSource) }
  }
  async start(binding: KnowledgeRunBinding, facts: KnowledgeTaskFacts, plan: KnowledgeNeedPlan, inputHash: string) {
    if (binding.decision !== 'enabled') throw notFound()
    await this.assertUsable(binding)
    const [created] = await this.db.insert(k.knowledgeRetrievals).values({ id: newId('kret'), bindingId: binding.id, targetKey: facts.targetKey, stage: facts.stage, inputHash, attempt: 0, state: 'running', factsSnapshot: facts, needPlan: plan, timingsJson: {} }).onConflictDoNothing({ target: [k.knowledgeRetrievals.bindingId, k.knowledgeRetrievals.targetKey, k.knowledgeRetrievals.inputHash, k.knowledgeRetrievals.attempt] }).returning()
    const row = created ?? (await this.db.select().from(k.knowledgeRetrievals).where(and(eq(k.knowledgeRetrievals.bindingId, binding.id), eq(k.knowledgeRetrievals.targetKey, facts.targetKey), eq(k.knowledgeRetrievals.inputHash, inputHash), eq(k.knowledgeRetrievals.attempt, 0))))[0]!
    const snapshot = await readSnapshot(this.db, row.id)
    return { id: row.id, created: Boolean(created), ...(snapshot ? { snapshot } : {}) }
  }
  snapshot(id: string) { return readSnapshot(this.db, id) }
  async failAccounting(id: string, binding: KnowledgeRunBinding) {
    // Persist the failure even if a duplicate request has just timed out. Every
    // subsequent snapshot read checks this state before returning any context.
    await this.db.update(k.knowledgeRetrievals).set({ state: 'failed', degradedReason: 'accounting_failed' }).where(and(eq(k.knowledgeRetrievals.id, id), eq(k.knowledgeRetrievals.bindingId, binding.id!)))
  }
  async vectors(binding: KnowledgeRunBinding, projectionIds: string[], vector: number[], limit: number) {
    if (binding.decision !== 'enabled' || !projectionIds.length) return new Map<string, number>()
    const [build] = await this.db.select({ spaceId: k.knowledgeIndexBuilds.embeddingSpaceId, dimensions: k.knowledgeEmbeddingSpaces.dimensions }).from(k.knowledgeIndexBuilds).innerJoin(k.knowledgeEmbeddingSpaces, eq(k.knowledgeEmbeddingSpaces.id, k.knowledgeIndexBuilds.embeddingSpaceId)).where(eq(k.knowledgeIndexBuilds.id, binding.buildId))
    if (!build || vector.length !== build.dimensions || !vector.every(Number.isFinite) || !vector.some(value => value !== 0)) throw knowledgeError('KNOWLEDGE_EMBEDDING_SPACE_MISMATCH', 'Query vector does not match the fixed embedding space.')
    const distance = sql<number>`${k.knowledgeEmbeddings.vector} <=> ${JSON.stringify(vector)}::vector`
    const rows = await this.db.select({ projectionId: k.knowledgeSearchUnits.projectionId }).from(k.knowledgeSearchUnits).innerJoin(k.knowledgeEmbeddings, and(eq(k.knowledgeEmbeddings.id, k.knowledgeSearchUnits.embeddingId), eq(k.knowledgeEmbeddings.spaceId, build.spaceId!))).where(and(eq(k.knowledgeSearchUnits.buildId, binding.buildId), eq(k.knowledgeSearchUnits.embeddingSpaceId, build.spaceId!), inArray(k.knowledgeSearchUnits.projectionId, projectionIds))).orderBy(distance, asc(k.knowledgeSearchUnits.projectionId)).limit(limit)
    return new Map(rows.map((row, i) => [row.projectionId, i + 1]))
  }
  async finish(id: string, binding: KnowledgeRunBinding, result: RetrievalResult, policyHash: string, timings: Record<string, number>, degradedReason: string | null) {
    return this.db.transaction(async tx => {
      await assertKnowledgeBinding(tx, binding)
      const [row] = await tx.select().from(k.knowledgeRetrievals).where(eq(k.knowledgeRetrievals.id, id)).for('update')
      if (!row || row.bindingId !== binding.id) throw notFound()
      const previous = await readSnapshot(tx, id); if (previous) return previous
      const itemKey = (decision: RetrievalResult['decisions'][number]) => `${decision.scope.targetKey ?? ''}:${decision.projectionId}`
      const ids = new Map(result.decisions.map(decision => [itemKey(decision), newId('krit')]))
      const parents = new Map(result.decisions.map(decision => [`${decision.scope.targetKey ?? ''}:${decision.entityVersionId}`, ids.get(itemKey(decision))!]))
      if (result.decisions.length) await tx.insert(k.knowledgeRetrievalItems).values(result.decisions.map(decision => ({ id: ids.get(itemKey(decision))!, retrievalId: id, entityVersionId: decision.entityVersionId, projectionId: decision.projectionId, outcome: decision.outcome, reasonCode: decision.reasonCode, scoreJson: decision.score, scopeBinding: decision.scope, parentItemId: decision.parentVersionId ? parents.get(`${decision.scope.targetKey ?? ''}:${decision.parentVersionId}`) ?? null : null })))
      await tx.insert(k.knowledgeContextSnapshots).values({ id: newId('kctx'), retrievalId: id, contextText: result.text, contextHash: result.hash, tokenCount: result.tokenCount, policyHash, serializerVersion: 'knowledge-context-v2' })
      await tx.update(k.knowledgeRetrievals).set({ state: degradedReason ? 'degraded' : 'succeeded', degradedReason, ...(result.scenePlans ? { scenePlans: result.scenePlans, ...(result.scenePlans.length === 1 ? { needPlan: result.scenePlans[0]! } : {}) } : {}), timingsJson: { ...timings, candidates: result.candidateCount, selected: result.selectedVersionIds.length, tokens: result.tokenCount } }).where(eq(k.knowledgeRetrievals.id, id))
      return (await readSnapshot(tx, id))!
    })
  }
}
