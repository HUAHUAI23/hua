import type { ChainModule } from '../../../core/chain-module'
import { createStreamingTextExecutor } from '../../shared/streaming-text-executor'
import { generalConversationPrompts } from './prompt'

export { generalConversationSystemPrompt } from './prompt'

/**
 * Plain conversation as a chain like any other: full history, latest
 * attachments, tokens streamed straight into the message, the call
 * recorded in the LLM trace.
 */
export const generalConversationChain: ChainModule = {
  definition: {
    contextNeeds: {
      attachments: true,
      generationProfile: false,
      history: true,
      storyAssets: false,
      styleProfile: false,
    },
    descriptionMessageKey: 'agent_chain_conversation_general_description',
    family: 'conversation',
    key: 'conversation.general',
    resultKind: 'text',
    titleMessageKey: 'agent_chain_conversation_general_title',
  },
  prompts: generalConversationPrompts,
  createExecutor: (deps) => createStreamingTextExecutor('conversation.general', generalConversationPrompts, deps, {
    contextNeeds: generalConversationChain.definition.contextNeeds,
    defaultHistoryEnabled: generalConversationChain.definition.contextNeeds.history,
  }),
}
