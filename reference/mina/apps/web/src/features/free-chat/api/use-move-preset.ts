import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { FreeChatPack } from '@mina/contracts/modules/free-chat'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { transferPresetInPacks } from '../domain/preset-transfer'
import { freeChatClient } from './free-chat-client'
import { freeChatKeys } from './free-chat-keys'

/** Drag/drop and the keyboard destination picker use the same cache and error behavior. */
export function useMovePreset() {
  const client = useQueryClient()
  const m = useMessages()
  return useMutation({
    mutationFn: ({ presetId, packId }: { presetId: string; packId: string }) => freeChatClient.presets.update(presetId, { packId }),
    onSuccess: saved => {
      client.setQueryData(freeChatKeys.preset(saved.id), saved)
      client.setQueryData<FreeChatPack[]>(freeChatKeys.packs(), current => current ? transferPresetInPacks(current, saved) : current)
    },
    onError: error => toast.error(getErrorMessage(error, m.free_chat_action_failed())),
  })
}
