import { useEffect } from 'react'
import type { ReactElement } from 'react'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { DocumentTarget } from '@mina/contracts/modules/series/story-document'
import type { RunIntent } from '@mina/contracts/modules/chat'

import { useAgentChatUiStore } from '../../workflow-canvas/agent-chat/store/agent-chat-ui-store'

/**
 * Point the conversation panel at this stage's chain and document
 * slot while the stage is visible. A user who types their own
 * instruction gets the same landing as the stage button — the button
 * is a preset, not a private channel.
 */
export const useStageBinding = (
  chainKey: ChainKey,
  documentTarget?: DocumentTarget,
  runIntent?: RunIntent,
): void => {
  const targetDocType = documentTarget?.docType
  const targetEpisodeId = documentTarget?.episodeId
  const targetBatchId = documentTarget?.batchId
  // The selection changes as the user drags through the text, so it is
  // compared by value rather than identity.
  const selection = documentTarget?.selection
  const selectionKey = selection
    ? `${selection.start}:${selection.end}:${selection.version}`
    : ''
  const runIntentKey = JSON.stringify(runIntent ?? (selection ? { mode: 'revise', selection } : { mode: 'generate' }))
  useEffect(() => {
    const [start, end, version] = selectionKey.split(':').map(Number)
    useAgentChatUiStore.getState().setStageBinding({
      chainKey,
      runIntent: JSON.parse(runIntentKey) as RunIntent,
      ...(targetDocType
        ? {
            documentTarget: {
              docType: targetDocType,
              ...(targetBatchId ? { batchId: targetBatchId } : {}),
              ...(targetEpisodeId ? { episodeId: targetEpisodeId } : {}),
              ...(selectionKey ? { selection: { end: end as number, start: start as number, version: version as number } } : {}),
            },
          }
        : {}),
    })
    return () => useAgentChatUiStore.getState().setStageBinding(undefined)
  }, [chainKey, runIntentKey, selectionKey, targetBatchId, targetDocType, targetEpisodeId])
}

/**
 * Declarative form for stages that are not their own component — the
 * episode page's canvas tab binds the free conversation this way, so
 * the panel never keeps a previous stage's chain selected.
 */
export const StageBinding = ({
  chainKey,
  documentTarget,
  runIntent,
}: {
  chainKey: ChainKey
  documentTarget?: DocumentTarget
  runIntent?: RunIntent
}): ReactElement | null => {
  useStageBinding(chainKey, documentTarget, runIntent)
  return null
}
