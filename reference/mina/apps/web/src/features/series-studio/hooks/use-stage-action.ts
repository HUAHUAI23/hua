/** Sends typed series-workbench actions to either the stage thread or an explicit local thread. */
import { useCallback } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { CreateChatMessageInput } from '@mina/contracts/modules/chat'
import type { RunIntent } from '@mina/contracts/modules/chat'
import type { DocumentTarget } from '@mina/contracts/modules/series/story-document'

import { createChatMessage } from '../../workflow-canvas/agent-chat/api/chat-client'
import { chatKeys } from '../../workflow-canvas/agent-chat/api/chat-keys'
import { studioKeys } from '../api/studio-keys'
import { useStageChatLayoutStore } from '../store/stage-chat-layout'

export interface StageActionInput {
  chainKey: ChainKey
  documentTarget?: DocumentTarget
  runIntent?: RunIntent
  text: string
  attachments?: CreateChatMessageInput['parts']
  /** Local editors can isolate a run from the stage's whole-document transcript. */
  threadId?: string
}

/** Build the durable user message shared by every workbench CTA. */
export const createStageActionMessage = (
  action: StageActionInput,
): CreateChatMessageInput => ({
  chainKey: action.chainKey,
  ...(action.documentTarget ? { documentTarget: action.documentTarget } : {}),
  runIntent: action.runIntent ?? (action.documentTarget?.selection
    ? { mode: 'revise', selection: action.documentTarget.selection }
    : { mode: 'generate' }),
  parts: [...(action.text.trim() ? [{ text: action.text, type: 'text' as const }] : []), ...(action.attachments ?? [])],
})

/**
 * A stage's primary action is one chat message with an explicit chain
 * and landing target — the same operation the user could type in the
 * conversation panel. The button is a preset, never a private channel.
 */
export const useStageAction = (input: {
  projectId: string
  threadId: string | undefined
}) => {
  const queryClient = useQueryClient()

  const mutation = useMutation({
    mutationFn: async (action: StageActionInput) => {
      const targetThreadId = action.threadId ?? input.threadId
      if (!targetThreadId) {
        throw new Error('The stage conversation is not ready yet.')
      }
      if (!action.threadId) useStageChatLayoutStore.getState().setOpen(true)
      return createChatMessage(targetThreadId, createStageActionMessage(action))
    },
    onSuccess: (_response, action) => {
      const targetThreadId = action.threadId ?? input.threadId
      if (targetThreadId) {
        void queryClient.invalidateQueries({ queryKey: chatKeys.messages(targetThreadId) })
      }
      void queryClient.invalidateQueries({ queryKey: studioKeys.episodes(input.projectId) })
      void queryClient.invalidateQueries({ queryKey: studioKeys.scriptBatches(input.projectId) })
    },
  })

  const run = useCallback((action: StageActionInput) => mutation.mutate(action), [mutation])
  const runAsync = useCallback((action: StageActionInput) => mutation.mutateAsync(action), [mutation])

  return {
    error: mutation.error,
    isRunning: mutation.isPending,
    runningChainKey: mutation.isPending ? mutation.variables?.chainKey : undefined,
    run,
    runAsync,
  }
}
