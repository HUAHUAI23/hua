import { expect, test } from 'bun:test'
import { taskKnowledgeFacts, withTargetKnowledge } from './knowledge-context'
import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import type { KnowledgeRuntimePort } from '../../../knowledge/knowledge-runtime.port'
import { KnowledgeRetrievalAccountingError } from '../../../knowledge/knowledge-runtime.port'
import { ClassifiedChatAssistantError, toClassification } from '../../../chat/chat-error-classifier'
import type { AiChatModelFactory } from '../../../chat/ai-chat-provider'
import { HttpError } from '../../../../lib/http/http-error'

const input: GenerateAssistantMessageInput = { accountId: 'a', userId: 'u', history: [], run: { id: 'run', chainKey: 'production.single_shot' } }
const modelFactory = { requestLimits: () => ({ maxInputCharacters: 100000, maxOutputTokens: 4096, contextWindowTokens: 100000 }) } as AiChatModelFactory
const binding = { id: 'binding', decision: 'enabled' as const, releaseId: 'release', buildId: 'build', policyVersionId: 'policy' }
function fixture() {
  let prepares = 0, resolves = 0
  const runtime: KnowledgeRuntimePort = { async bindRun() { return binding }, async prepareBatch(value) { prepares++; return value.facts.map(facts => ({ targetKey: facts.targetKey, stage: facts.stage, needs: [], baseKeys: [], avoid: [], unknownFacts: [], summary: '' })) }, async resolveTarget() { resolves++; return { id: 'snapshot', text: 'Private reviewed reference.', hash: 'h', tokenCount: 30, visibility: 'platform_restricted', degradedReason: null, constraints: [] } } }
  return { deps: { modelFactory, knowledgeRuntime: runtime, knowledgeBinding: binding }, counts: () => ({ prepares, resolves }) }
}
test('target facts preserve unknowns and exact source; concurrent generation and repair share one snapshot', async () => {
  const f = fixture(), sourceText = 'Actor says “do not change this” at 8 seconds, according to an unverified note.'
  const facts = taskKnowledgeFacts(input, { stage: 'video_prompt', targetKey: 'shot:1', sourceText, modelId: 'actual-model', durationSeconds: 5, actorIds: ['actual-actor'], assetBindings: [{ assetId: 'actual-actor', referenceId: 'char_actual' }] })!
  expect(facts.sourceText).toBe(sourceText); expect(facts.durationSeconds.value).toBe(5); expect(facts.modelId).toEqual({ value: 'actual-model', source: 'runtime_model_config' }); expect(facts.dialogue.value).toBeNull(); expect(facts.speechMode.value).toBeNull()
  const [generation, repair] = await Promise.all([withTargetKnowledge(f.deps, input, facts, 'original'), withTargetKnowledge(f.deps, input, facts, 'original plus invalid output')])
  expect(generation).toBe(repair); expect((generation as typeof generation & { knowledgeContext?: { id: string | null } }).knowledgeContext?.id).toBe('snapshot'); expect(f.counts()).toEqual({ prepares: 1, resolves: 1 })
  const other = await withTargetKnowledge(f.deps, input, { ...facts, targetKey: 'shot:2' }, 'original'); expect(other).not.toBe(generation); expect(f.counts().resolves).toBe(2)
})
test('off, skipped, oversize facts and exhausted budgets avoid every retrieval call', async () => {
  const f = fixture(), facts = taskKnowledgeFacts(input, { stage: 'image_prompt', targetKey: 'image:1', sourceText: 'Still portrait.' })!
  for (const decision of ['off', 'skipped'] as const) { const deps = { ...f.deps, knowledgeBinding: { id: null, decision, reason: 'user_credential_disabled' } }; expect(await withTargetKnowledge(deps, input, facts, '')).toBe(deps) }
  expect(taskKnowledgeFacts(input, { stage: 'storyboard', targetKey: 'scene:1', sourceText: 'x'.repeat(120001) })).toBeUndefined()
  expect(await withTargetKnowledge(f.deps, input, facts, 'x'.repeat(100000))).toBe(f.deps); expect(f.counts()).toEqual({ prepares: 0, resolves: 0 })
})
test('retrieval errors keep the original generation path; a revoked release stops generation', async () => {
  const facts = taskKnowledgeFacts(input, { stage: 'video_prompt', targetKey: 'shot:1', sourceText: 'Original.' })!, f = fixture()
  f.deps.knowledgeRuntime.prepareBatch = async () => { throw new Error('private provider payload') }
  expect(await withTargetKnowledge(f.deps, input, facts, '')).toBe(f.deps)
  const revoked = fixture(); revoked.deps.knowledgeRuntime.prepareBatch = async () => { throw new HttpError(409, 'KNOWLEDGE_RELEASE_REVOKED', 'Revoked') }
  await expect(withTargetKnowledge(revoked.deps, input, facts, '')).rejects.toMatchObject({ code: 'KNOWLEDGE_RELEASE_REVOKED' })
})

test('configured model deadlines allow the retrieval chain to finish beyond the original three seconds', async () => {
  const f = fixture(), resolve = f.deps.knowledgeRuntime.resolveTarget
  f.deps.knowledgeRuntime.retrievalTimeoutMs = async () => 5000
  f.deps.knowledgeRuntime.resolveTarget = async input => { await new Promise(resolve => setTimeout(resolve, 3100)); input.signal?.throwIfAborted(); return resolve(input) }
  const facts = taskKnowledgeFacts(input, { stage: 'video_prompt', targetKey: 'shot:slow-model', sourceText: 'Original facts.' })!
  expect(await withTargetKnowledge(f.deps, input, facts, 'Original prompt.')).toMatchObject({ knowledgeContext: { id: 'snapshot' } })
})

test('retrieval receipt and billing failures stop generation with their original error classification', async () => {
  for (const code of ['AI_BILLING_FAILED', 'AI_RESPONSE_PERSIST_FAILED'] as const) {
    const f = fixture(), failure = new ClassifiedChatAssistantError(toClassification(code, 'Cannot finalize retrieval usage.'))
    f.deps.knowledgeRuntime.resolveTarget = async () => { throw new KnowledgeRetrievalAccountingError(failure) }
    const facts = taskKnowledgeFacts(input, { stage: 'video_prompt', targetKey: 'shot:billing', sourceText: 'Original facts.' })!
    await expect(withTargetKnowledge(f.deps, input, facts, '')).rejects.toBe(failure)
  }
})
