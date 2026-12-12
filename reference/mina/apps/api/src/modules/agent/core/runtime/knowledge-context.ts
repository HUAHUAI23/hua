import { createHash } from 'node:crypto'
import { KnowledgeTaskFactsSchema, type KnowledgeTaskFacts } from '@mina/contracts/modules/knowledge'
import { defaultModelRequestLimits } from '@mina/contracts/schemas/model-call'
import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { ClassifiedChatAssistantError, toClassification } from '../../../chat/chat-error-classifier'
import { withAbort } from '../../../chat/run-control'
import { HttpError } from '../../../../lib/http/http-error'
import { KnowledgeRetrievalAccountingError } from '../../../knowledge/knowledge-runtime.port'
import type { ChainRuntimeDeps } from '../chain-module'
import { latestUserText } from './messages'

type KnowledgeDeps = Pick<ChainRuntimeDeps, 'modelFactory' | 'knowledgeRuntime' | 'knowledgeBinding' | 'knowledgeContext'>
const contexts = new WeakMap<KnowledgeDeps, Map<string, Promise<KnowledgeDeps>>>()
export const knowledgeTargetKey = (prefix: string, source: string) => `${prefix}:${createHash('sha256').update(source).digest('hex').slice(0, 32)}`
/** Unknown facts remain unknown. A source paragraph is never reclassified as
 * dialogue, synchronous speech, or an actual selected model by a text guess. */
export function taskKnowledgeFacts(input: GenerateAssistantMessageInput, target: { stage: KnowledgeTaskFacts['stage']; targetKey: string; sourceText: string; chainKey?: string; modelId?: string; actorIds?: string[]; durationSeconds?: number; referenceAvailable?: boolean; allowedFields?: string[]; assetBindings?: KnowledgeTaskFacts['assetBindings'] }): KnowledgeTaskFacts | undefined {
  const known = <T>(value: T | undefined, source: 'persisted_source' | 'runtime_model_config' = 'persisted_source') => ({ value: value ?? null, source })
  const parsed = KnowledgeTaskFactsSchema.safeParse({ targetKey: target.targetKey, stage: target.stage, chainKey: target.chainKey ?? input.run?.chainKey ?? 'unknown', instruction: latestUserText(input.history), sourceText: target.sourceText,
    modelId: known(target.modelId, 'runtime_model_config'), styleKeys: known(undefined), sceneConcepts: known(undefined), actorIds: known(target.actorIds), durationSeconds: known(target.durationSeconds), shotMode: known(undefined), dialogue: known(undefined), speechMode: known(undefined), referenceAvailable: known(target.referenceAvailable), allowedFields: known(target.allowedFields), assetBindings: target.assetBindings ?? [], beats: [] })
  return parsed.success ? parsed.data : undefined
}
/** One target has one snapshot across generation, retries and protocol repairs.
 * The caller passes the complete original prompt footprint before augmentation. */
export async function withTargetKnowledge<T extends KnowledgeDeps>(deps: T, input: GenerateAssistantMessageInput, facts: KnowledgeTaskFacts | undefined, promptFootprint: string): Promise<T> {
  if (!facts || !deps.knowledgeRuntime || deps.knowledgeBinding?.decision !== 'enabled') return deps
  let cache = contexts.get(deps); if (!cache) { cache = new Map(); contexts.set(deps, cache) }
  const key = JSON.stringify([input.run?.id, facts])
  const existing = cache.get(key); if (existing) return existing as Promise<T>
  const resolve = (async () => {
    const controller = new AbortController(), expire = () => controller.abort(Object.assign(new Error('Knowledge augmentation deadline exceeded.'), { name: 'KnowledgeAugmentationTimeout' }))
    let timer = setTimeout(expire, 3000)
    const signal = input.control ? AbortSignal.any([input.control.signal, controller.signal]) : controller.signal
    try {
      const limits = deps.modelFactory.requestLimits?.() ?? defaultModelRequestLimits
      const used = new TextEncoder().encode(promptFootprint).byteLength
      // Reserve output twice: the generated output can reappear in repair input.
      const output = Math.min(limits.maxOutputTokens ?? 8192, 8192)
      const budget = Math.max(0, Math.min(16000, (limits.maxInputCharacters ?? Infinity) - promptFootprint.length - 2048, (limits.contextWindowTokens ?? Infinity) - used - 2 * output - 2048))
      if (!budget) return deps
      if (deps.knowledgeRuntime!.retrievalTimeoutMs) {
        const deadline = await withAbort(deps.knowledgeRuntime!.retrievalTimeoutMs(deps.knowledgeBinding!), signal)
        signal.throwIfAborted()
        clearTimeout(timer); timer = setTimeout(expire, deadline + 1000)
      }
      const [plan] = await withAbort(deps.knowledgeRuntime!.prepareBatch({ binding: deps.knowledgeBinding!, facts: [facts], signal }), signal)
      if (!plan) return deps
      const snapshot = await withAbort(deps.knowledgeRuntime!.resolveTarget({ binding: deps.knowledgeBinding!, facts, plan, availableTokens: budget, attempt: 0, signal }), signal)
      if (!snapshot.text) return deps
      return { ...deps, knowledgeContext: snapshot }
    } catch (error) {
      if (error instanceof KnowledgeRetrievalAccountingError) throw error.cause instanceof ClassifiedChatAssistantError
        ? error.cause : new ClassifiedChatAssistantError(toClassification('AI_BILLING_FAILED', error.message))
      if (input.control?.signal.aborted) throw input.control.signal.reason
      if (error instanceof HttpError && error.code === 'KNOWLEDGE_RELEASE_REVOKED') throw error
      // No raw provider error, source text or private IDs are exposed to users.
      return deps
    } finally { clearTimeout(timer) }
  })()
  cache.set(key, resolve)
  return resolve
}
