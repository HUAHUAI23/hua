import type { ChainModule } from '../../../core/chain-module'
import { applicationFailure, ClassifiedChatAssistantError, toClassification } from '../../../../chat/chat-error-classifier'
import { compactTranscript } from './compactor'
import { compactPrompts } from './prompt'

/**
 * Free chat compression (docs/design/free-chat/03 §4.1): a lane's reference summary when it is
 * created, or a manual compaction. The summary streams into a visible card; the free chat module
 * freezes it when the run completes.
 */
export const compactConversationChain: ChainModule = {
  definition: {
    contextNeeds: { attachments: false, generationProfile: false, history: false, storyAssets: false, styleProfile: false },
    descriptionMessageKey: 'agent_chain_conversation_compact_description',
    family: 'conversation',
    key: 'conversation.compact',
    resultKind: 'text',
    titleMessageKey: 'agent_chain_conversation_compact_title',
  },
  prompts: compactPrompts,
  createExecutor: deps => async (input, onDelta) => {
    const conversation = input.conversation
    if (conversation?.kind !== 'compact') {
      throw applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED', 'A compression run needs its conversation context.')
    }
    input.publishStep?.({ kind: 'chain', status: 'complete', stepId: 'context', data: conversation.report })
    const text = await compactTranscript(deps, input, {
      chunks: conversation.chunks,
      detail: conversation.detail,
      stepId: 'compact.generate',
      ...(conversation.previousSummary ? { previousSummary: conversation.previousSummary } : {}),
      ...(conversation.focus ? { focus: conversation.focus } : {}),
      onText: (delta, streamed) => onDelta({ delta, text: streamed }),
    })
    if (!text) throw new ClassifiedChatAssistantError(toClassification('AI_OUTPUT_EMPTY', 'The compression returned no summary.'))
    return { status: 'sent', parts: [{ type: 'reference_summary', text }] }
  },
}
