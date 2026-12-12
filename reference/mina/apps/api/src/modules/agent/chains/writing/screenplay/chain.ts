import type { ChainModule } from '../../../core/chain-module'
import { createStreamingTextExecutor } from '../../shared/streaming-text-executor'
import { screenplayWritingPrompts as prompts } from './prompt'

export const screenplayWritingChain: ChainModule = {
  definition: {
    contextNeeds: {
      attachments: true,
      documents: { scriptBatch: true },
      generationProfile: false,
      history: true,
      storyAssets: false,
      styleProfile: false,
      reference: true,
    },
    descriptionMessageKey: 'agent_chain_writing_screenplay_description',
    family: 'writing',
    key: 'writing.screenplay',
    resultKind: 'text',
    titleMessageKey: 'agent_chain_writing_screenplay_title',
  },
  prompts,
  createExecutor: (deps) => createStreamingTextExecutor('writing.screenplay', prompts, deps, {
    contextNeeds: screenplayWritingChain.definition.contextNeeds,
    defaultHistoryEnabled: screenplayWritingChain.definition.contextNeeds.history,
    structuredScreenplay: true,
    referenceLayers: ['narrative', 'structure', 'cast'],
  }),
}
