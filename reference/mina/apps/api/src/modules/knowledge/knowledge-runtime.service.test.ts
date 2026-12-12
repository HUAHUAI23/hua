import { expect, test } from 'bun:test'
import { DEFAULT_KNOWLEDGE_POLICY, KnowledgeTaskFactsSchema } from '@mina/contracts/modules/knowledge'
import { KnowledgeRuntimeService } from './knowledge-runtime.service'
import type { KnowledgeRuntimeRepository } from './repositories/knowledge-runtime.repository'
import type { KnowledgeContextSnapshot, KnowledgeRunBinding } from './knowledge-runtime.port'
import { KnowledgeRetrievalAccountingError, type KnowledgeRunRetrievalModel } from './knowledge-runtime.port'
import type { KnowledgePlatformModel } from './providers/platform-knowledge-model'
import { knowledgeError } from './knowledge-error'
import type { RetrievalResult } from './domain/retrieval'
import { InsufficientCreditsError } from '../billing/billing.repository'
const unknown = { value: null, source: 'persisted_source' }
const facts = KnowledgeTaskFactsSchema.parse({ targetKey: 'shot:one', stage: 'video_prompt', chainKey: 'production.single_shot', instruction: 'gaze', sourceText: 'Keep original dialogue.', modelId: unknown, styleKeys: unknown, sceneConcepts: unknown, actorIds: unknown, durationSeconds: unknown, shotMode: unknown, dialogue: unknown, speechMode: unknown, referenceAvailable: unknown, allowedFields: unknown, assetBindings: [], beats: [] })
const binding: KnowledgeRunBinding = { id: 'binding', decision: 'enabled', releaseId: 'release', buildId: 'build', policyVersionId: 'policy' }
function fixture() {
  let revoked = false, calls = 0, io = 0, failure: 'none' | 'timeout' | 'dimensions' = 'none'
  const snapshots = new Map<string, KnowledgeContextSnapshot>(), targets = new Map<string,string>(), profileRequests: string[] = [], accountingFailures = new Set<string>()
  const repository: KnowledgeRuntimeRepository = {
    async bind() { return binding }, async assertUsable() { io++; if (revoked) throw knowledgeError('KNOWLEDGE_RELEASE_REVOKED','Revoked') }, async stageEnabled() { return true },
    async material() { io++; return { planning: null, reranking: null, policy: { ...DEFAULT_KNOWLEDGE_POLICY, budgets: { ...DEFAULT_KNOWLEDGE_POLICY.budgets, timeoutMs: 100 } }, policyHash: 'p'.repeat(64), profileVersionId: 'profile-version', spaceId: 'space', dimensions: 3,
      catalog: { bases: [{ id: 'base', key: 'performance', name: 'Performance', routingSummary: 'gaze', stages: ['video_prompt'] }], entries: [{ id: 'entry', versionId: 'version', baseId: 'base', kind: 'method', title: 'Gaze', aliases: [], summary: '', applicability: { version: 1, stages: ['video_prompt'], modelIds: [], when: null, unless: null }, strength: 'guidance', projections: [{ id: 'projection', stage: 'video_prompt', slot: 'performance', text: 'Keep the original gaze and dialogue.', when: null, tokens: ['gaze','dialogue'] }] }], relations: [] } } },
    async start(_binding, _facts, _plan, inputHash) { io++; const existing = targets.get(inputHash), id = existing ?? `retrieval:${targets.size}`; if (accountingFailures.has(id)) throw new KnowledgeRetrievalAccountingError(); targets.set(inputHash,id); const snapshot = snapshots.get(id); return { id, created: !existing, ...(snapshot ? { snapshot } : {}) } },
    async failAccounting(id) { accountingFailures.add(id) },
    async snapshot(id) { if (accountingFailures.has(id)) throw new KnowledgeRetrievalAccountingError(); return snapshots.get(id) }, async vectors(_binding, ids, vector) { expect(ids).toEqual(['projection']); expect(vector).toHaveLength(3); return new Map([['projection',1]]) },
    async finish(id, _binding, result, _hash, _timings, degradedReason) { const saved = snapshots.get(id); if (saved) return saved; const snapshot: KnowledgeContextSnapshot = { id: `snapshot:${id}`, text: result.text, hash: result.hash, tokenCount: result.tokenCount, visibility: result.text ? 'platform_restricted' : 'user', degradedReason, constraints: result.constraints }; snapshots.set(id,snapshot); return snapshot },
  }
  const model: KnowledgePlatformModel = { async generate() { throw new Error('Unexpected text model.') }, async embedding(input) { calls++; profileRequests.push(input.profileVersionId); if (failure === 'timeout') return new Promise((_resolve,reject) => input.signal?.addEventListener('abort', () => reject(input.signal!.reason), { once: true })); return failure === 'dimensions' ? [1,0] : [1,0,0] } }
  const service = new KnowledgeRuntimeService(repository,model,{ async assertOutboundAllowed() {} })
  const resolve = async (targetKey = facts.targetKey, signal?: AbortSignal) => { const target = { ...facts,targetKey }, [plan] = await service.prepareBatch({ binding,facts:[target] }); return service.resolveTarget({ binding,facts:target,plan:plan!,availableTokens:2200,attempt:0,...(signal ? { signal } : {}) }) }
  return { service, repository, model, resolve, snapshots, counts: () => ({ calls,io,profileRequests }), fail: (value: typeof failure) => { failure=value }, revoke: () => { revoked=true } }
}
test('cached query embeddings stay in the fixed profile while different targets persist their own snapshots', async () => {
  const f = fixture(), a = await f.resolve('shot:a'), b = await f.resolve('shot:b')
  expect(a.id).not.toBe(b.id); expect(a.text).toContain('original gaze'); expect(f.counts().calls).toBe(1); expect(f.counts().profileRequests).toEqual(['profile-version']); expect(b.visibility).toBe('platform_restricted')
  f.revoke(); await expect(f.resolve('shot:a')).rejects.toMatchObject({ code:'KNOWLEDGE_RELEASE_REVOKED' })
})
test('timeout persists an empty snapshot that survives a service restart even after the provider recovers', async () => {
  const f = fixture(); f.fail('timeout'); const empty = await f.resolve(); expect(empty).toMatchObject({ text:'',degradedReason:'retrieval_timeout' }); expect(f.snapshots.size).toBe(1)
  f.fail('none'); const restarted = new KnowledgeRuntimeService(f.repository,f.model,{ async assertOutboundAllowed() {} }), [plan] = await restarted.prepareBatch({ binding,facts:[facts] })
  const retry = await restarted.resolveTarget({ binding,facts,plan:plan!,availableTokens:2200,attempt:2 }); expect(retry.id).toBe(empty.id); expect(retry.text).toBe(''); expect(f.counts().calls).toBe(1)
})
test('wrong dimensions fail closed to an empty augmentation; explicit caller cancellation does not settle a result', async () => {
  const invalid = fixture(); invalid.fail('dimensions'); expect(await invalid.resolve()).toMatchObject({ text:'',degradedReason:'retrieval_unavailable' })
  const canceled = fixture(), controller = new AbortController(); canceled.fail('timeout'); const pending = canceled.resolve(facts.targetKey,controller.signal); setTimeout(() => controller.abort(new Error('User canceled')),10)
  await expect(pending).rejects.toThrow('User canceled'); expect(canceled.snapshots.size).toBe(0)
})
test('disabled targets perform no material reads or model calls', async () => {
  const f = fixture(), off = { id:null,decision:'off' as const,reason:'disabled' }
  expect(await f.service.prepareBatch({ binding:off,facts:[facts] })).toEqual([])
  expect(await f.service.resolveTarget({ binding:off,facts,plan:{ targetKey:facts.targetKey,stage:facts.stage,needs:[],baseKeys:[],avoid:[],unknownFacts:[],summary:'' },availableTokens:2200,attempt:0 })).toMatchObject({ text:'' })
  expect(f.counts()).toEqual({ calls:0,io:0,profileRequests:[] })
})

async function modelFixture() {
  const f = fixture(), material = await f.repository.material(binding), first = material.catalog.entries[0]!
  material.planning = { profileVersionId: 'planner-v1', timeoutMs: 50, maxInputTokens: 24000 }
  material.reranking = { profileVersionId: 'reranker-v1', timeoutMs: 50, maxInputTokens: 24000 }
  material.catalog.entries.push({ ...first, id: 'second', versionId: 'second-version', projections: [{ ...first.projections[0]!, id: 'second-projection', text: 'Second gaze instruction.' }] })
  f.repository.material = async () => material
  f.repository.vectors = async (_binding, ids) => new Map(ids.map((id, index) => [id, index + 1]))
  const generated: Parameters<KnowledgePlatformModel['generate']>[0][] = [], results: RetrievalResult[] = []
  const finish = f.repository.finish
  f.repository.finish = async (...args) => { results.push(args[2]); return finish(...args) }
  f.model.generate = async input => {
    generated.push(input)
    return input.purpose === 'planning' ? '{"baseKeys":["performance"],"needs":[],"summary":"Model selected performance."}' : '{"orderedVersionIds":["second-version","version"]}'
  }
  return { ...f, material, generated, results }
}

test('planning and reranking execute inside the durable retrieval; exact snapshots replay without more calls', async () => {
  const f = await modelFixture(), original = JSON.stringify(facts)
  expect(await f.service.retrievalTimeoutMs(binding)).toBe(200)
  const first = await f.resolve()
  expect(first.degradedReason).toBeNull()
  expect(f.generated.map(input => [input.purpose, input.profileVersionId, input.retrievalId])).toEqual([['planning', 'planner-v1', 'retrieval:0'], ['reranking', 'reranker-v1', 'retrieval:0']])
  expect(f.results[0]!.scenePlans![0]!.summary).toBe('Model selected performance.')
  expect(f.results[0]!.decisions.find(item => item.entityVersionId === 'second-version')!.score).toMatchObject({ rerank: 1, rank: 1 })
  expect((await f.resolve()).id).toBe(first.id)
  expect(f.generated).toHaveLength(2)
  expect(JSON.stringify(facts)).toBe(original)
})

test('production sends text and query embeddings through the owning account and reuses the paid snapshot', async () => {
  const f = await modelFixture(), calls: Parameters<KnowledgeRunRetrievalModel['generate']>[0][] = []
  f.material.run = { assistantRunId: 'run', accountId: 'account' }
  f.material.planning = { source: 'user', ...f.material.run, timeoutMs: 50, maxInputTokens: 24000 }
  const embeddings: string[] = []
  const runModel: KnowledgeRunRetrievalModel = { ...f.material.run, maxInputTokens: 24000, timeoutMs: 50, async canUseModels() { return true }, async embedding(request) { embeddings.push(request.profileVersionId); return [1, 0, 0] }, async generate(request) { calls.push(request); return request.purpose === 'planning' ? '{"baseKeys":["performance"],"needs":[],"summary":"Inherited user model."}' : '{"orderedVersionIds":["second-version","version"]}' } }
  const [plan] = await f.service.prepareBatch({ binding, facts: [facts] })
  const request = { binding, facts, plan: plan!, availableTokens: 2200, attempt: 0, runModel }
  const result = await f.service.resolveTarget(request)
  expect(result.degradedReason).toBeNull()
  expect(calls.map(call => [call.purpose, call.profileVersionId])).toEqual([['planning', undefined], ['reranking', 'reranker-v1']])
  expect(f.generated).toEqual([]); expect(f.counts().profileRequests).toEqual([]); expect(embeddings).toEqual(['profile-version'])
  expect((await f.service.resolveTarget(request)).id).toBe(result.id); expect(calls).toHaveLength(2)
})

test('online query cache reuse stays within its owning account and never hides another account call', async () => {
  const f = await modelFixture(), calls: string[] = []
  f.material.planning = null; f.material.reranking = null
  for (const [index, accountId] of ['alice', 'bob', 'alice'].entries()) {
    f.material.run = { assistantRunId: `run-${index}`, accountId }
    const ownedBinding: KnowledgeRunBinding = { ...binding, id: `binding-${index}` }
    const target = { ...facts, targetKey: `target-${index}` }
    const [plan] = await f.service.prepareBatch({ binding: ownedBinding, facts: [target] })
    const runModel: KnowledgeRunRetrievalModel = { ...f.material.run, maxInputTokens: 24000, timeoutMs: 50,
      async canUseModels() { return true }, async generate() { throw new Error('No text models configured') },
      async embedding() { calls.push(accountId); return [1, 0, 0] },
    }
    const result = await f.service.resolveTarget({ binding: ownedBinding, facts: target, plan: plan!, availableTokens: 2200, attempt: 0, runModel })
    expect(result.text).toContain('original gaze')
  }
  expect(calls).toEqual(['alice', 'bob'])
  expect(f.counts().calls).toBe(0)
})

test('online query provider failures preserve keyword recall without a platform-funded retry', async () => {
  const f = await modelFixture(); f.material.run = { assistantRunId: 'run', accountId: 'account' }
  f.material.planning = null; f.material.reranking = null
  const [plan] = await f.service.prepareBatch({ binding, facts: [facts] })
  const runModel: KnowledgeRunRetrievalModel = { ...f.material.run, maxInputTokens: 24000, timeoutMs: 50,
    async canUseModels() { return true }, async embedding() { throw new Error('Provider offline') }, async generate() { throw new Error('Unexpected text call') },
  }
  const result = await f.service.resolveTarget({ binding, facts, plan: plan!, availableTokens: 2200, attempt: 0, runModel })
  expect(result.degradedReason).toBe('embedding_unavailable'); expect(result.text).toContain('original gaze')
  expect(f.counts().calls).toBe(0)
})

test('a wrong account cannot supply a retrieval model and accounting errors cannot become successful fallback snapshots', async () => {
  for (const failAccounting of [false, true]) {
    const f = await modelFixture(); f.material.run = { assistantRunId: 'run', accountId: 'account' }
    const [plan] = await f.service.prepareBatch({ binding, facts: [facts] })
    let generated = 0
    const runModel: KnowledgeRunRetrievalModel = { assistantRunId: 'run', accountId: failAccounting ? 'account' : 'another-account', maxInputTokens: 24000, timeoutMs: 50, async canUseModels() { return true }, async embedding() { throw new Error('Unexpected embedding') }, async generate() { generated++; throw new KnowledgeRetrievalAccountingError() } }
    const pending = f.service.resolveTarget({ binding, facts, plan: plan!, availableTokens: 2200, attempt: 0, runModel })
    if (failAccounting) {
      await expect(pending).rejects.toBeInstanceOf(KnowledgeRetrievalAccountingError)
      const restarted = new KnowledgeRuntimeService(f.repository, f.model, { async assertOutboundAllowed() {} })
      await expect(restarted.resolveTarget({ binding, facts, plan: plan!, availableTokens: 2200, attempt: 1, runModel })).rejects.toBeInstanceOf(KnowledgeRetrievalAccountingError)
      expect(f.snapshots.size).toBe(0); expect(generated).toBe(1)
    }
    else { expect((await pending).degradedReason).toBe('run_model_unavailable'); expect(generated).toBe(0) }
    expect(f.generated).toEqual([])
  }
})

test('zero balance and insufficient per-call funds produce lexical snapshots without further model calls', async () => {
  for (const stage of ['before', 'planning', 'embedding', 'reranking'] as const) {
    const f = await modelFixture(); f.material.run = { assistantRunId: 'run', accountId: 'account' }
    const dispatched: string[] = []
    const runModel: KnowledgeRunRetrievalModel = { ...f.material.run, maxInputTokens: 24000, timeoutMs: 50,
      async canUseModels() { return stage !== 'before' },
      async embedding() { if (stage === 'embedding') throw new InsufficientCreditsError(); dispatched.push('embedding'); return [1, 0, 0] },
      async generate(request) { if (request.purpose === stage) throw new InsufficientCreditsError(); dispatched.push(request.purpose); return request.purpose === 'planning' ? '{"baseKeys":["performance"],"needs":[],"summary":"Model route"}' : '{"orderedVersionIds":["second-version","version"]}' },
    }
    const [plan] = await f.service.prepareBatch({ binding, facts: [facts] })
    const request = { binding, facts, plan: plan!, availableTokens: 2200, attempt: 0, runModel }
    const snapshot = await f.service.resolveTarget(request)
    expect(snapshot.degradedReason).toBe('insufficient_credits'); expect(snapshot.text).toContain('original gaze')
    expect(dispatched).toEqual(stage === 'before' || stage === 'planning' ? [] : stage === 'embedding' ? ['planning'] : ['planning', 'embedding'])
    expect(f.results[0]!.scenePlans![0]!.summary).toStartWith('Deterministic')
    expect(f.results[0]!.decisions.every(item => item.score.rerank === undefined && item.score.vector === 0)).toBe(true)
    expect(f.counts().calls).toBe(0); expect(f.generated).toEqual([])
    expect((await f.service.resolveTarget(request)).id).toBe(snapshot.id)
  }
})

test('invalid planning and reranking responses fall back to rules without dropping valid knowledge', async () => {
  const f = await modelFixture()
  f.model.generate = async input => input.purpose === 'planning' ? '{"baseKeys":["outside-release"],"needs":[],"summary":"Bad route"}' : '{"orderedVersionIds":["invented","version"]}'
  const result = await f.resolve()
  expect(result.text).toContain('original gaze')
  expect(result.degradedReason).toBe('planning_unavailable+reranking_unavailable')
  expect(f.results[0]!.scenePlans![0]!.summary).toStartWith('Deterministic')
  expect(f.results[0]!.decisions.every(item => item.score.rerank === undefined)).toBe(true)
})

test('the model-selected route changes actual retrieval scope rather than only the displayed plan', async () => {
  const f = await modelFixture()
  f.material.policy.routing = { maxBases: 1 }
  f.material.catalog.bases.push({ id: 'other-base', key: 'other', name: 'Other', routingSummary: '', stages: ['video_prompt'] })
  f.material.catalog.entries[1]!.baseId = 'other-base'
  f.model.generate = async () => '{"baseKeys":["other"],"needs":[],"summary":"Choose the other library."}'
  const result = await f.resolve()
  expect(result.text).toContain('Second gaze instruction.')
  expect(result.text).not.toContain('Keep the original gaze and dialogue.')
  expect(f.results[0]!.scenePlans![0]!.baseKeys).toEqual(['other'])
})

test('a planning model timeout falls back and leaves time for embedding and reranking', async () => {
  const f = await modelFixture(), generate = f.model.generate
  f.model.generate = async input => input.purpose === 'planning' ? new Promise((_resolve, reject) => input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true })) : generate(input)
  const result = await f.resolve()
  expect(result.text).toContain('original gaze')
  expect(result.degradedReason).toBe('planning_unavailable')
  expect(f.results[0]!.decisions.some(item => item.score.rerank === 1)).toBe(true)
})

test('caller cancellation and release revocation during planning do not publish a fallback snapshot', async () => {
  const f = await modelFixture(), controller = new AbortController()
  f.model.generate = async () => { controller.abort(new Error('Canceled while planning')); throw controller.signal.reason }
  await expect(f.resolve(facts.targetKey, controller.signal)).rejects.toThrow('Canceled while planning')
  expect(f.snapshots.size).toBe(0)
  const revoked = await modelFixture()
  revoked.model.generate = async () => { throw knowledgeError('KNOWLEDGE_RELEASE_REVOKED', 'Revoked') }
  await expect(revoked.resolve()).rejects.toMatchObject({ code: 'KNOWLEDGE_RELEASE_REVOKED' })
  expect(revoked.snapshots.size).toBe(0)
})

test('evaluation calls share the lease but have distinct durable keys for each purpose', async () => {
  const f = await modelFixture(), [plan] = await f.service.prepareBatch({ binding, facts: [facts] })
  const lease = { jobId: 'job', token: 'lease-token' }
  await f.service.resolveTarget({ binding, facts, plan: plan!, availableTokens: 2200, attempt: 0, lease, modelRequestKey: 'evaluate:job:case:retry1' })
  expect(f.generated.map(input => input.requestKey)).toEqual(['evaluate:job:case:retry1:planning:0', 'evaluate:job:case:retry1:reranking:0'])
  expect(f.generated.every(input => input.lease === lease)).toBe(true)
})

test('storyboard scenes get separate model plans and request keys within one final snapshot', async () => {
  const f = await modelFixture()
  f.material.catalog.bases[0]!.stages = ['storyboard']
  for (const entry of f.material.catalog.entries) { entry.applicability.stages = ['storyboard']; entry.projections[0]!.stage = 'storyboard' }
  const target = { ...facts, stage: 'storyboard' as const, chainKey: 'writing.storyboard', sourceText: 'INT. ROOM - DAY\nGaze at the window.\nEXT. STREET - NIGHT\nGaze at the road.' }
  const [plan] = await f.service.prepareBatch({ binding, facts: [target] })
  const snapshot = await f.service.resolveTarget({ binding, facts: target, plan: plan!, availableTokens: 3000, attempt: 0 })
  expect(snapshot.text.match(/Source scene \[/g)).toHaveLength(2)
  expect(f.results[0]!.scenePlans).toHaveLength(2)
  expect(new Set(f.generated.map(input => input.requestKey)).size).toBe(4)
  const sources = f.generated.filter(input => input.purpose === 'planning').map(input => JSON.parse(input.prompt).task.source.text)
  expect(sources[0]).not.toContain('STREET'); expect(sources[1]).not.toContain('ROOM')
})

test('disabled stages and exhausted context budgets never invoke configured retrieval models', async () => {
  const disabled = await modelFixture(); disabled.repository.stageEnabled = async () => false
  expect((await disabled.resolve()).degradedReason).toBe('stage_disabled'); expect(disabled.generated).toHaveLength(0)
  const zero = await modelFixture(), [plan] = await zero.service.prepareBatch({ binding, facts: [facts] })
  expect((await zero.service.resolveTarget({ binding, facts, plan: plan!, availableTokens: 0, attempt: 0 })).text).toBe('')
  expect(zero.generated).toHaveLength(0); expect(zero.counts().calls).toBe(0)
  const policyZero = await modelFixture(); policyZero.material.policy.budgets.video_prompt = 0
  expect((await policyZero.resolve()).text).toBe('')
  expect(policyZero.generated).toHaveLength(0); expect(policyZero.counts().calls).toBe(0)
})
