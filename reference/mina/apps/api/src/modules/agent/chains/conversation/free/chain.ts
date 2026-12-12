import type { ModelMessage } from 'ai'
import { CHAT_MESSAGE_TEXT_MAX_CHARS } from '@mina/contracts/modules/chat'

import type { ChainModule, ChainRuntimeDeps } from '../../../core/chain-module'
import { streamChainText } from '../../../core/runtime/llm-stream'
import { chainModelMessages, runLocale } from '../../../core/runtime/messages'
import { applicationFailure } from '../../../../chat/chat-error-classifier'
import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import { compactTranscript } from '../compact/compactor'
import { mergeAdjacentRoles } from './messages'
import { earlierContextSummary, freeConversationPrompts, freeConversationSystem } from './prompt'

/**
 * Free chat reply (docs/design/free-chat/03 §4): the lane's own prompts, its frozen references,
 * an optional rolling summary, then the turns it keeps verbatim. No prompt package, no forced
 * output language. When the lane is due for compaction the older turns are folded first; a
 * failed fold never fails the reply.
 */
const createFreeConversationExecutor = (deps: ChainRuntimeDeps) => async (input: GenerateAssistantMessageInput, onDelta: Parameters<ReturnType<ChainModule['createExecutor']>>[1]) => {
  const conversation = input.conversation
  if (conversation?.kind !== 'reply') {
    throw applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED', 'A free chat reply needs its lane context.')
  }
  const locale = runLocale(input)
  let summary = conversation.summary
  let history = conversation.history
  const report = { ...conversation.report }
  const pending = conversation.compaction
  if (pending) {
    input.publishStep?.({ kind: 'chain', status: 'start', stepId: 'context.compact', data: { foldedTurns: pending.foldedTurns } })
    try {
      const compactionDeps = deps.compactionModel ? { ...deps, modelFactory: deps.compactionModel.modelFactory,
        ...(deps.compactionModel.credentialBinding ? { credentialBinding: deps.compactionModel.credentialBinding } : {}) } : deps
      summary = await compactTranscript(compactionDeps, input, {
        chunks: pending.chunks, detail: pending.detail, stepId: 'context.compact.llm',
        ...(pending.previousSummary ? { previousSummary: pending.previousSummary } : {}),
      })
      if (!summary) throw new Error('The compaction returned no summary.')
      await pending.save(summary, { runId: input.run?.id ?? '', ...(pending.model ? { model: pending.model } : {}) })
      input.publishStep?.({ kind: 'chain', status: 'complete', stepId: 'context.compact', data: { foldedTurns: pending.foldedTurns } })
    } catch (error) {
      await input.control?.assertActive()
      // The reply goes on with the turns that still fit; the next turn tries again.
      summary = conversation.summary
      history = pending.fallbackHistory
      report.omittedTurns = pending.fallbackOmittedTurns
      report.compactionFailed = true
      input.publishStep?.({ kind: 'chain', status: 'failed', stepId: 'context.compact', data: {
        foldedTurns: pending.foldedTurns, omittedTurns: pending.fallbackOmittedTurns, reason: error instanceof Error ? error.message.slice(0, 200) : 'unknown' } })
    }
  }
  input.publishStep?.({ kind: 'chain', status: 'complete', stepId: 'context', data: report })

  const contextBlocks = [...conversation.references, ...(summary ? [earlierContextSummary(locale)(summary)] : [])]
  const system = freeConversationSystem(conversation.system, locale)
  const lead: ModelMessage[] = contextBlocks.length ? [{ role: 'user', content: contextBlocks.join('\n\n') }] : []
  const turns = await chainModelMessages(deps, { ...input, history }, { includeAttachments: true })
  const messages = mergeAdjacentRoles([...lead, ...turns])
  const text = await streamChainText(deps, input, {
    data: { chainKey: 'conversation.free' },
    messages,
    onText: (delta, streamed) => onDelta({ delta, text: streamed }),
    outputLanguage: 'free',
    purpose: 'generate',
    stepId: 'chain.generate',
    system,
    maxCharacters: CHAT_MESSAGE_TEXT_MAX_CHARS,
  })
  return { status: 'sent' as const, parts: [{ type: 'text' as const, text: text.trim() }] }
}

export const freeConversationChain: ChainModule = {
  definition: {
    contextNeeds: { attachments: true, generationProfile: false, history: true, storyAssets: false, styleProfile: false },
    descriptionMessageKey: 'agent_chain_conversation_free_description',
    family: 'conversation',
    key: 'conversation.free',
    resultKind: 'text',
    titleMessageKey: 'agent_chain_conversation_free_title',
  },
  prompts: freeConversationPrompts,
  createExecutor: createFreeConversationExecutor,
}
