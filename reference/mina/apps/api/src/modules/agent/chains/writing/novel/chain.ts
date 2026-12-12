import type { ChainModule } from '../../../core/chain-module'
import { createStreamingTextExecutor } from '../../shared/streaming-text-executor'
import { novelWritingPrompts as prompts } from './prompt'

export const novelWritingChain: ChainModule = {
  definition: {
    contextNeeds: {
      attachments: true,
      generationProfile: false,
      history: true,
      storyAssets: false,
      styleProfile: false,
    },
    descriptionMessageKey: 'agent_chain_writing_novel_description',
    family: 'writing',
    key: 'writing.novel',
    resultKind: 'text',
    titleMessageKey: 'agent_chain_writing_novel_title',
  },
  prompts,
  createExecutor: (deps) => createStreamingTextExecutor('writing.novel', prompts, deps, {
    contextNeeds: novelWritingChain.definition.contextNeeds,
    defaultHistoryEnabled: novelWritingChain.definition.contextNeeds.history,
  }),
}
