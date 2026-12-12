/** One send: the question, the answer as it streams, then the saved conversation. */
import { useCallback, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { HelpActivity, HelpContext, HelpMessage, HelpProgress, HelpUserPart } from '@mina/contracts/modules/product-help'

import { getErrorMessage } from '../../../lib/http'
import { cancelHelpMessage, helpKeys, sendHelpMessage } from '../api/help.client'
import { useHelpStore } from './help-store'

export interface LiveTurn {
  question: HelpUserPart[]
  messageId?: string
  text: string
  activities: HelpActivity[]
  phase: HelpProgress
  error?: string
}

export function useHelpTurn() {
  const queryClient = useQueryClient()
  const [live, setLive] = useState<LiveTurn>()
  const abort = useRef<AbortController>(undefined)

  const send = useCallback(async (parts: HelpUserPart[], context: HelpContext) => {
    const { conversationId, model, select } = useHelpStore.getState()
    const controller = new AbortController()
    abort.current = controller
    setLive({ question: parts, text: '', activities: [], phase: 'preparing' })
    let saved: string | undefined = conversationId
    try {
      for await (const event of sendHelpMessage({ parts, context, ...(conversationId ? { conversationId } : model ? { model } : {}) }, controller.signal)) {
        if (event.type === 'conversation') {
          saved = event.conversation.id
          if (!conversationId) select(saved)
        } else if (event.type === 'message' && event.message.role === 'assistant') {
          setLive(turn => turn && { ...turn, messageId: event.message.id })
        } else if (event.type === 'delta') {
          setLive(turn => turn && { ...turn, text: turn.text + event.text })
        } else if (event.type === 'activity') {
          setLive(turn => turn && { ...turn, activities: [...turn.activities, event.activity] })
        } else if (event.type === 'progress') {
          setLive(turn => turn && { ...turn, phase: event.phase })
        } else if (event.type === 'done') {
          if (saved) queryClient.setQueryData(helpKeys.conversation(saved), (detail: { messages: HelpMessage[] } | undefined) => detail && {
            ...detail, messages: [...detail.messages.filter(message => message.id !== event.message.id), event.message],
          })
        }
      }
      useHelpStore.getState().setError(undefined)
      setLive(undefined)
    } catch (error) {
      if (controller.signal.aborted) setLive(undefined)
      else setLive(turn => turn && { ...turn, error: getErrorMessage(error) })
    } finally {
      abort.current = undefined
      // The server saved the turn whatever happened to the stream.
      if (saved) await queryClient.invalidateQueries({ queryKey: helpKeys.conversation(saved) })
      await queryClient.invalidateQueries({ queryKey: helpKeys.conversations() })
    }
  }, [queryClient])

  const stop = useCallback(async () => {
    const messageId = live?.messageId
    if (messageId) await cancelHelpMessage(messageId).catch(() => undefined)
    abort.current?.abort()
  }, [live?.messageId])

  return { live, send, stop, clear: () => setLive(undefined) }
}
