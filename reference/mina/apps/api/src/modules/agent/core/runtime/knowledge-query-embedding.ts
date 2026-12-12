import { createHash } from 'node:crypto'
import { retryModelResultSave } from '../../../../lib/ai/persist-retry'
import { InsufficientCreditsError } from '../../../billing/billing.repository'
import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { KnowledgeRetrievalAccountingError, type KnowledgeRunRetrievalModel } from '../../../knowledge/knowledge-runtime.port'
import type { KnowledgeQueryEmbeddingResolver } from '../../../knowledge/providers/platform-knowledge-model'
import { KNOWLEDGE_RETRIEVAL_PROVIDER } from '../../../knowledge/providers/platform-knowledge-model'
import type { LlmCallTraceRecord, LlmCallTraceRecorder } from './llm-trace'

/** Online queries use the published embedding space, with a user credit receipt. */
export async function embedQueryForRun(trace: LlmCallTraceRecorder, input: GenerateAssistantMessageInput, request: Parameters<KnowledgeRunRetrievalModel['embedding']>[0], resolve?: KnowledgeQueryEmbeddingResolver): Promise<number[]> {
  if (!resolve || !input.run?.assistantMessageId || !input.thread) throw new Error('Query embedding is unavailable.')
  request.signal.throwIfAborted(); await input.control?.assertActive()
  const binding = await resolve(request.profileVersionId), startedAt = new Date()
  const signal = AbortSignal.any([request.signal, ...(input.control ? [input.control.signal] : [])])
  const record: LlmCallTraceRecord = {
    callId: `agent_llm_call_${crypto.randomUUID()}`, accountId: input.accountId, runId: input.run.id, threadId: input.thread.id, messageId: input.run.assistantMessageId,
    attempt: input.run.attempt ?? 1, ...(input.run.chainKey ? { chainKey: input.run.chainKey } : {}),
    stepId: `knowledge.embedding.${createHash('sha256').update(request.requestKey).digest('hex').slice(0, 16)}`,
    purpose: 'knowledge_embedding', providerName: KNOWLEDGE_RETRIEVAL_PROVIDER, modelId: binding.modelId, credentialSource: 'system', promptSource: input.run.promptSource ?? 'system', visibility: 'platform_restricted',
    requestSystem: '', requestMessages: [{ role: 'user', parts: [{ type: 'text', text: request.value }] }], responseText: '', startedAt, finishedAt: startedAt, durationMs: 0,
    diagnostics: { callKind: 'auxiliary', providerRequestStarted: false, estimatedInputTokens: new TextEncoder().encode(request.value).byteLength + 256, maxOutputTokens: 0 },
  }
  const finish = () => ({ ...record, finishedAt: new Date(), durationMs: Date.now() - startedAt.getTime() })
  try {
    if (!trace.begin) throw new Error('Query usage reservations are unavailable.')
    await retryModelResultSave(() => trace.begin!({ ...record, finishReason: 'pending' }), signal)
  } catch (error) {
    try { await trace.record({ ...finish(), finishReason: 'error', errorCode: 'KNOWLEDGE_QUERY_NOT_DISPATCHED' }) }
    catch (failure) { throw new KnowledgeRetrievalAccountingError(failure) }
    if (error instanceof InsufficientCreditsError) throw error
    throw new KnowledgeRetrievalAccountingError(error)
  }
  let result: Awaited<ReturnType<typeof binding.generate>>
  try {
    signal.throwIfAborted(); await input.control?.assertActive()
    result = await binding.generate(request.value, signal, () => { record.diagnostics!.providerRequestStarted = true })
  } catch (error) {
    try { await retryModelResultSave(() => trace.record({ ...finish(), finishReason: 'error', errorCode: 'KNOWLEDGE_QUERY_FAILED' })) }
    catch (failure) { throw new KnowledgeRetrievalAccountingError(failure) }
    throw error
  }
  try {
    await retryModelResultSave(() => trace.record({ ...finish(), finishReason: 'stop', responseText: JSON.stringify(result.vector), outputTokens: 0,
      ...(result.inputTokens !== null ? { inputTokens: result.inputTokens, totalTokens: result.inputTokens } : {}),
    }))
  } catch (error) { throw new KnowledgeRetrievalAccountingError(error) }
  signal.throwIfAborted()
  return result.vector
}
