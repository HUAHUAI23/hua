import { KnowledgeNeedPlanSchema, KnowledgeTaskFactsSchema } from '@mina/contracts/modules/knowledge'
import { HttpError } from '../../lib/http/http-error'
import { withAbort } from '../chat/run-control'
import { InsufficientCreditsError } from '../billing/billing.repository'
import { canonicalJson, contentFingerprint, textHash } from './domain/content-fingerprint'
import { deterministicNeedPlan, eligibleProjections, retrievalInputHash, retrieveKnowledge, type RetrievalResult } from './domain/retrieval'
import type { KnowledgeContextSnapshot, KnowledgeRunBinding, KnowledgeRunBindingInput, KnowledgeRuntimePort } from './knowledge-runtime.port'
import { KnowledgeRetrievalAccountingError } from './knowledge-runtime.port'
import type { KnowledgePlatformModel } from './providers/platform-knowledge-model'
import type { KnowledgeRuntimeMaterial, KnowledgeRuntimeRepository } from './repositories/knowledge-runtime.repository'
import { knowledgeSourceScenes } from './domain/source-scenes'
import { knowledgeTokenBound } from './domain/search-text'
import { knowledgeError } from './knowledge-error'
import { KNOWLEDGE_PLANNING_SYSTEM, KNOWLEDGE_RERANKING_SYSTEM, knowledgePlanningRequest, knowledgeRerankingRequest } from './domain/model-retrieval'

const empty = (reason: string | null): KnowledgeContextSnapshot => ({ id: null, text: '', hash: textHash(''), tokenCount: 0, visibility: 'user', degradedReason: reason, constraints: [] })
const emptyResult = (): RetrievalResult => ({ text: '', hash: textHash(''), tokenCount: 0, decisions: [], constraints: [], selectedVersionIds: [], candidateCount: 0 })
const retrievalDeadline = (material: KnowledgeRuntimeMaterial) => material.policy.budgets.timeoutMs + (material.planning?.timeoutMs ?? 0) + (material.reranking?.timeoutMs ?? 0)
export class KnowledgeRuntimeService implements KnowledgeRuntimePort {
  private readonly materialCache = new Map<string, Promise<KnowledgeRuntimeMaterial>>()
  private async material(binding: KnowledgeRunBinding) {
    await this.repository.assertUsable(binding)
    if (binding.decision !== 'enabled') throw knowledgeError('KNOWLEDGE_UNAVAILABLE', 'A fixed binding is required.')
    const key = `${binding.id}:${binding.releaseId}:${binding.buildId}:${binding.policyVersionId}`
    const existing = this.materialCache.get(key); if (existing) return existing
    if (this.materialCache.size >= 4) this.materialCache.delete(this.materialCache.keys().next().value!)
    const pending = this.repository.material(binding).catch(error => { this.materialCache.delete(key); throw error })
    this.materialCache.set(key, pending)
    return pending
  }
  private readonly queryCache = new Map<string, number[]>()
  constructor(private readonly repository: KnowledgeRuntimeRepository, private readonly model: KnowledgePlatformModel, private readonly outbound: { assertOutboundAllowed(): Promise<void> }, private readonly enabled = true, private readonly observe: (event: { stage: string; reason: string; durationMs: number; tokens: number }) => void = () => {}) {}
  async bindRun(input: KnowledgeRunBindingInput): Promise<KnowledgeRunBinding> {
    input.signal?.throwIfAborted()
    try { return await this.repository.bind(input, this.enabled) }
    catch (error) { if (input.signal?.aborted) throw input.signal.reason; if (error instanceof HttpError && error.code === 'KNOWLEDGE_RELEASE_REVOKED') throw error; return { id: null, decision: 'skipped', reason: 'binding_unavailable' } }
  }
  async assertUsable(binding: KnowledgeRunBinding) {
    if (binding.decision !== 'enabled') return
    await this.repository.assertUsable(binding)
    await this.outbound.assertOutboundAllowed()
  }
  async prepareBatch(input: Parameters<KnowledgeRuntimePort['prepareBatch']>[0]) {
    if (input.binding.decision !== 'enabled') return []
    input.signal?.throwIfAborted()
    const material = await this.material(input.binding)
    return input.facts.map(facts => deterministicNeedPlan(KnowledgeTaskFactsSchema.parse(facts), material.catalog, material.policy))
  }
  async retrievalTimeoutMs(binding: KnowledgeRunBinding) { return binding.decision === 'enabled' ? retrievalDeadline(await this.material(binding)) : 0 }
  async resolveTarget(input: Parameters<KnowledgeRuntimePort['resolveTarget']>[0]): Promise<KnowledgeContextSnapshot> {
    if (input.binding.decision !== 'enabled') return empty(input.binding.reason)
    const started = performance.now(), facts = KnowledgeTaskFactsSchema.parse(input.facts), plan = KnowledgeNeedPlanSchema.parse(input.plan)
    if (plan.targetKey !== facts.targetKey || plan.stage !== facts.stage || !Number.isFinite(input.availableTokens) || input.availableTokens < 0) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'The need plan and token budget must match this target.')
    await this.repository.assertUsable(input.binding)
    const material = await this.material(input.binding)
    if (plan.baseKeys.some(key => !material.catalog.bases.some(base => base.key === key)) || plan.needs.some(need => !material.catalog.entries.some(entry => entry.kind === 'concept' && entry.id === need.conceptKey))) throw knowledgeError('KNOWLEDGE_CONDITION_INVALID', 'The need plan references a catalog outside this fixed release.')
    const work = new AbortController(), timeout = AbortSignal.timeout(retrievalDeadline(material)), signal = AbortSignal.any([timeout, work.signal, ...(input.signal ? [input.signal] : [])])
    const target = await this.repository.start(input.binding, facts, plan, retrievalInputHash(facts, plan, input.availableTokens))
    if (target.snapshot) { await this.assertUsable(input.binding); return target.snapshot }
    const finish = async (result: RetrievalResult, reason: string | null, timings: Record<string, number>) => {
      const snapshot = await this.repository.finish(target.id, input.binding, result, material.policyHash, { ...timings, total: performance.now() - started }, reason)
      this.observe({ stage: facts.stage, reason: reason ?? (snapshot.text ? 'selected' : 'empty'), durationMs: performance.now() - started, tokens: snapshot.tokenCount })
      return snapshot
    }
    try {
      if (!target.created) {
        // A duplicate call waits for the same immutable snapshot. If its owner
        // died, the bounded wait settles an empty snapshot; late writes reuse it.
        while (true) {
          const snapshot = await this.repository.snapshot(target.id)
          if (snapshot) { await this.assertUsable(input.binding); return snapshot }
          await withAbort(new Promise<void>(resolve => setTimeout(resolve, 25)), signal)
        }
      }
      if (!await this.repository.stageEnabled(input.binding, facts.stage)) return finish(emptyResult(), 'stage_disabled', {})
      const scenes = knowledgeSourceScenes(facts), scenePlans = scenes.map(scene => scenes.length === 1 ? plan : deterministicNeedPlan(scene.facts, material.catalog, material.policy))
      const fallbacks = new Set<string>(), timings: Record<string, number> = { planning: 0, embedding: 0, reranking: 0, planningFallbacks: 0, rerankingFallbacks: 0 }
      const owner = material.run
      const ownedModel = owner && input.runModel?.assistantRunId === owner.assistantRunId && input.runModel.accountId === owner.accountId ? input.runModel : undefined
      let modelsEnabled = !owner || Boolean(ownedModel && await ownedModel.canUseModels())
      if (!modelsEnabled) fallbacks.add(ownedModel ? 'insufficient_credits' : 'run_model_unavailable')
      const sceneOverhead = scenes.length > 1 ? knowledgeTokenBound(scenes.map(scene => `Source scene [${scene.range.start},${scene.range.end}) (Unicode code points). Apply these instructions only within this source scene.\n\n`).join('')) : 0
      const sceneBudget = Math.max(0, Math.floor((Math.min(input.availableTokens, material.policy.budgets[facts.stage]) - sceneOverhead) / scenes.length))
      const modelInputLimit = (purpose: 'planning' | 'reranking') => {
        const config = material[purpose]
        return config?.source === 'user' ? Math.min(config.maxInputTokens, input.runModel?.maxInputTokens ?? 0) : Math.max(0, (config?.maxInputTokens ?? 0) - (material.run ? 2048 : 0))
      }
      let results = await withAbort(Promise.all(scenes.map(async (scene, sceneIndex) => {
        // Start the durable retrieval before any text call so cost, cancellation,
        // evaluation leases and duplicate requests use the existing call ledger.
        const assist = async <T>(purpose: 'planning' | 'reranking', system: string, request: { prompt: string; parse(text: string): T } | null, fallback: T): Promise<T> => {
          const config = purpose === 'planning' ? material.planning : material.reranking
          if (!modelsEnabled || !config || !request) return fallback
          const started = performance.now(), phaseSignal = AbortSignal.any([signal, AbortSignal.timeout(config.source === 'user' ? Math.min(config.timeoutMs, input.runModel?.timeoutMs ?? config.timeoutMs) : config.timeoutMs)])
          try {
            await this.assertUsable(input.binding)
            const requestKey = `${input.modelRequestKey ?? `retrieve:${target.id}`}:${purpose}:${sceneIndex}`
            const args = { purpose, retrievalId: target.id, requestKey, signal: phaseSignal, system, prompt: request.prompt }
            const owner = material.run ?? (config.source === 'user' ? config : undefined)
            if (owner && (!input.runModel || input.runModel.assistantRunId !== owner.assistantRunId || input.runModel.accountId !== owner.accountId)) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'The billed assistant run model binding is unavailable.')
            if (owner && !await input.runModel!.canUseModels()) throw new InsufficientCreditsError()
            // Every production text call uses the run's trace and credit ledger.
            // Offline lab/evaluation calls have no account and remain platform-funded.
            const text = await withAbort(owner ? input.runModel!.generate({ ...args, ...(config.source !== 'user' ? { profileVersionId: config.profileVersionId } : {}) })
              : config.source === 'user' ? Promise.reject(knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'An assistant run is required.'))
              : this.model.generate({ ...args, profileVersionId: config.profileVersionId, ...(input.lease ? { lease: input.lease } : {}) }), phaseSignal)
            phaseSignal.throwIfAborted()
            return request.parse(text)
          } catch (error) {
            if (error instanceof InsufficientCreditsError) { modelsEnabled = false; fallbacks.add('insufficient_credits'); return fallback }
            if (error instanceof KnowledgeRetrievalAccountingError) throw error
            signal.throwIfAborted()
            if (error instanceof HttpError && error.code === 'KNOWLEDGE_RELEASE_REVOKED') throw error
            fallbacks.add(`${purpose}_unavailable`); timings[`${purpose}Fallbacks`]!++
            return fallback
          } finally { timings[purpose]! += performance.now() - started }
        }
        if (sceneBudget <= 0) return emptyResult()
        const scenePlan = await assist('planning', KNOWLEDGE_PLANNING_SYSTEM, material.planning ? knowledgePlanningRequest(scene.facts, material.catalog, scenePlans[sceneIndex]!, material.policy.routing.maxBases, modelInputLimit('planning')) : null, scenePlans[sceneIndex]!)
        scenePlans[sceneIndex] = scenePlan
        const routes = new Set(material.catalog.bases.filter(base => scenePlan.baseKeys.includes(base.key)).map(base => base.id)), projectionIds = material.catalog.entries.filter(entry => routes.has(entry.baseId)).flatMap(entry => eligibleProjections(entry, scene.facts).map(projection => projection.id))
        let vectorRanks = new Map<string, number>()
        const embeddingStarted = performance.now()
        if (modelsEnabled && material.profileVersionId && projectionIds.length && sceneBudget > 0) {
          try {
          await this.assertUsable(input.binding)
          const embeddingSignal = AbortSignal.any([signal, AbortSignal.timeout(material.policy.budgets.timeoutMs)])
          const value = canonicalJson({ stage: scene.facts.stage, instruction: scene.facts.instruction, source: scene.facts.sourceText, concepts: scene.facts.sceneConcepts.value, model: scene.facts.modelId.value }), cacheKey = contentFingerprint({ account: owner?.accountId ?? 'platform-offline', profile: material.profileVersionId, space: material.spaceId, value })
          let vector = this.queryCache.get(cacheKey)
          if (!vector) {
            const requestKey = input.modelRequestKey ? (scenes.length === 1 ? input.modelRequestKey : `${input.modelRequestKey}:scene:${sceneIndex}`) : `query:${target.id}:${cacheKey}`
            const query = { profileVersionId: material.profileVersionId, retrievalId: target.id, requestKey, value, signal: embeddingSignal }
            vector = await withAbort(owner ? ownedModel!.embedding(query) : this.model.embedding({ ...query, ...(input.lease ? { lease: input.lease } : {}) }), embeddingSignal)
            embeddingSignal.throwIfAborted()
            if (vector.length !== material.dimensions || !vector.every(Number.isFinite) || !vector.some(value => value !== 0)) throw knowledgeError('KNOWLEDGE_EMBEDDING_SPACE_MISMATCH', 'The query vector is incompatible.')
            if (this.queryCache.size >= 128) this.queryCache.delete(this.queryCache.keys().next().value!)
            this.queryCache.set(cacheKey, vector)
          }
          vectorRanks = await withAbort(this.repository.vectors(input.binding, projectionIds, vector, material.policy.ranking.vectorTopK), embeddingSignal)
          } catch (error) {
            if (error instanceof KnowledgeRetrievalAccountingError) throw error
            if (error instanceof InsufficientCreditsError) { modelsEnabled = false; fallbacks.add('insufficient_credits') }
            else if (!owner || error instanceof HttpError && error.code === 'KNOWLEDGE_RELEASE_REVOKED') throw error
            else { signal.throwIfAborted(); fallbacks.add('embedding_unavailable') }
          }
        }
        timings.embedding! += performance.now() - embeddingStarted
        signal.throwIfAborted()
        const retrieval = { facts: scene.facts, plan: scenePlan, policy: material.policy, catalog: material.catalog, availableTokens: sceneBudget, vectorRanks }
        const rerankRanks = await assist('reranking', KNOWLEDGE_RERANKING_SYSTEM, material.reranking ? knowledgeRerankingRequest(retrieval, modelInputLimit('reranking')) : null, new Map<string, number>())
        signal.throwIfAborted()
        return retrieveKnowledge({ ...retrieval, rerankRanks })
      })), signal)
      // If funds ran out in any scene, finish with a consistent lexical-only
      // snapshot. Completed calls keep their receipts, but no more are issued.
      if (!modelsEnabled) results = scenes.map((scene, index) => {
        const baseline = deterministicNeedPlan(scene.facts, material.catalog, material.policy)
        scenePlans[index] = baseline
        return retrieveKnowledge({ facts: scene.facts, plan: baseline, policy: material.policy, catalog: material.catalog, availableTokens: sceneBudget })
      })
      const searchStarted = performance.now()
      const text = scenes.length === 1 ? results[0]!.text : results.flatMap((result, i) => result.text ? [`Source scene [${scenes[i]!.range.start},${scenes[i]!.range.end}) (Unicode code points). Apply these instructions only within this source scene.\n${result.text}`] : []).join('\n\n')
      const result: RetrievalResult = scenes.length === 1 ? results[0]! : { text, hash: textHash(text), tokenCount: knowledgeTokenBound(text), decisions: results.flatMap((result, i) => result.decisions.map(decision => ({ ...decision, scope: { ...decision.scope, targetKey: scenes[i]!.facts.targetKey, sourceRange: scenes[i]!.range } }))), selectedVersionIds: [...new Set(results.flatMap(result => result.selectedVersionIds))], constraints: results.flatMap(result => result.constraints), candidateCount: results.reduce((n,result) => n+result.candidateCount,0) }
      signal.throwIfAborted(); await this.assertUsable(input.binding)
      return await finish({ ...result, scenePlans }, fallbacks.size ? [...fallbacks].sort().join('+') : null, { ...timings, serialize: performance.now() - searchStarted, scenes: scenes.length })
    } catch (error) {
      if (error instanceof KnowledgeRetrievalAccountingError) {
        try { await this.repository.failAccounting(target.id, input.binding) } catch { /* Preserve the original fatal accounting error. */ }
        throw error
      }
      if (input.signal?.aborted && input.signal.reason?.name !== 'KnowledgeAugmentationTimeout') throw input.signal.reason
      if (error instanceof HttpError && error.code === 'KNOWLEDGE_RELEASE_REVOKED') throw error
      const reason = signal.aborted || error instanceof DOMException && error.name === 'TimeoutError' ? 'retrieval_timeout' : 'retrieval_unavailable'
      return finish(emptyResult(), reason, {})
    } finally { work.abort() }
  }
}
