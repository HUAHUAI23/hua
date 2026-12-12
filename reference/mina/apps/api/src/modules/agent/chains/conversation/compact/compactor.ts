import type { CompactionDetail } from '@mina/contracts/modules/chat'
import { COMPACTION_DETAIL_TOKENS, estimateTokens } from '@mina/contracts/modules/free-chat'

import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import { streamChainText } from '../../../core/runtime/llm-stream'
import { runLocale } from '../../../core/runtime/messages'
import { compactionSystemPrompt, compactionUserPrompt } from './prompt'

type CompactorDeps = Pick<ChainRuntimeDeps, 'credentialBinding' | 'llmTrace' | 'modelFactory' | 'knowledgeContext' | 'knowledgeRuntime' | 'knowledgeBinding'>

export interface CompactionRequest {
  /** Source transcript in order; several chunks when one call cannot hold it all. */
  chunks: string[]
  previousSummary?: string
  detail: CompactionDetail
  focus?: string
  stepId: string
  /** Streams the final summary into the visible message (compression runs). */
  onText?: (delta: string, text: string) => void | Promise<void>
}

/**
 * Summarize one transcript, map-reducing when it arrives in several chunks: each chunk is
 * summarized on its own, then the partial summaries are merged. Only the last call streams.
 */
export const compactTranscript = async (deps: CompactorDeps, input: GenerateAssistantMessageInput, request: CompactionRequest): Promise<string> => {
  const locale = runLocale(input)
  const system = compactionSystemPrompt(locale)
  const maxOutputTokens = Math.round(COMPACTION_DETAIL_TOKENS[request.detail] * 1.5)
  const call = (transcript: string, stepId: string, options: { previousSummary?: string; merge?: boolean; stream?: boolean }) =>
    streamChainText(deps, input, {
      data: { chainKey: 'conversation.compact' },
      messages: [{ role: 'user', content: compactionUserPrompt(locale, {
        transcript, detail: request.detail, inputTokens: estimateTokens(transcript),
        ...(options.previousSummary ? { previousSummary: options.previousSummary } : {}),
        ...(request.focus ? { focus: request.focus } : {}),
        ...(options.merge ? { merge: true } : {}),
      }) }],
      maxOutputTokens,
      outputLanguage: 'free',
      purpose: 'compact',
      stepId,
      system,
      ...(options.stream && request.onText ? { onText: request.onText } : {}),
    })
  const chunks = request.chunks.filter(chunk => chunk.trim())
  if (chunks.length <= 1) {
    return (await call(chunks[0] ?? '', request.stepId, { ...(request.previousSummary ? { previousSummary: request.previousSummary } : {}), stream: true })).trim()
  }
  const partials: string[] = []
  for (const [index, chunk] of chunks.entries()) {
    await input.control?.assertActive()
    input.publishStep?.({ kind: 'chain', status: 'start', stepId: `${request.stepId}.part`, data: { part: index + 1, parts: chunks.length } })
    partials.push((await call(chunk, `${request.stepId}.part-${index + 1}`, {})).trim())
  }
  input.publishStep?.({ kind: 'chain', status: 'complete', stepId: `${request.stepId}.part`, data: { part: chunks.length, parts: chunks.length } })
  return (await call(partials.map((partial, index) => `[${index + 1}/${partials.length}]\n${partial}`).join('\n\n'), `${request.stepId}.merge`, {
    ...(request.previousSummary ? { previousSummary: request.previousSummary } : {}), merge: true, stream: true,
  })).trim()
}
