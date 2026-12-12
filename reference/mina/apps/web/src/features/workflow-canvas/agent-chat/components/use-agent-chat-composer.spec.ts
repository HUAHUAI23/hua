/** Verifies fixed chat bindings and typed workbench action payloads. */
import { describe, expect, test } from 'bun:test'

import { resolveAgentChatSubmissionBinding } from './use-agent-chat-composer'
import { createStageActionMessage } from '../../../series-studio/hooks/use-stage-action'
import { createEpisodeAssetExtractionAction } from '../../../series-studio/domain/episode-asset-action'

describe('agent chat submission binding', () => {
  test('fixed stage chain wins over stale global and stage state', () => {
    expect(resolveAgentChatSubmissionBinding({
      fixedChainKey: 'style.bind',
      selectedChainKey: 'conversation.general',
      stageBinding: {
        chainKey: 'writing.screenplay',
        documentTarget: { docType: 'master_script' },
      },
    })).toEqual({ chainKey: 'style.bind' })
  })

  test('matching stage binding keeps its options and document target', () => {
    expect(resolveAgentChatSubmissionBinding({
      fixedChainKey: 'writing.screenplay',
      selectedChainKey: 'conversation.general',
      stageBinding: {
        chainKey: 'writing.screenplay',
        runIntent: { mode: 'append', scriptBatch: { batchIndex: 1, batchLabel: 'Batch 1', outline: true } },
        documentTarget: { docType: 'master_script' },
      },
    })).toEqual({
      chainKey: 'writing.screenplay',
      runIntent: { mode: 'append', scriptBatch: { batchIndex: 1, batchLabel: 'Batch 1', outline: true } },
      documentTarget: { docType: 'master_script' },
    })
  })
})

describe('series stage CTA messages', () => {
  test('selection thread routing remains transport-only and is not sent to the chain', () => {
    const message = createStageActionMessage({
      chainKey: 'writing.screenplay',
      documentTarget: {
        docType: 'episode_script',
        episodeId: 'ep_1',
        selection: { end: 20, start: 4, version: 3 },
      },
      text: 'Tighten this passage',
      threadId: 'selection_thread_1',
    })

    expect(message).toEqual({
      chainKey: 'writing.screenplay',
      documentTarget: {
        docType: 'episode_script',
        episodeId: 'ep_1',
        selection: { end: 20, start: 4, version: 3 },
      },
      runIntent: { mode: 'revise', selection: { end: 20, start: 4, version: 3 } },
      parts: [{ text: 'Tighten this passage', type: 'text' }],
    })
    expect('threadId' in message).toBe(false)
  })

  test('asset extraction carries the episode script target without a finalize action', () => {
    const message = createStageActionMessage(createEpisodeAssetExtractionAction('ep_1', 'zh-Hans'))

    expect(message).toEqual({
      chainKey: 'assets.extract',
      documentTarget: { docType: 'episode_script', episodeId: 'ep_1' },
      runIntent: { mode: 'extract_episode_assets' },
      parts: [{ text: '从本集剧本抽取人物、场景与道具资产。', type: 'text' }],
    })
    expect('finalize' in message).toBe(false)
  })

  test('storyboard video generation carries the storyboard target without a finalize action', () => {
    const message = createStageActionMessage({
      chainKey: 'production.storyboard_to_video',
      documentTarget: { docType: 'storyboard', episodeId: 'ep_1' },
      text: 'Compile storyboard',
    })

    expect(message).toEqual({
      chainKey: 'production.storyboard_to_video',
      documentTarget: { docType: 'storyboard', episodeId: 'ep_1' },
      runIntent: { mode: 'generate' },
      parts: [{ text: 'Compile storyboard', type: 'text' }],
    })
    expect('finalize' in message).toBe(false)
  })
})
