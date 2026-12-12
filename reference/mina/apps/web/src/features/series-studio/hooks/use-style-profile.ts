import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import { chatKeys } from '../../workflow-canvas/agent-chat/api/chat-keys'
import { styleProfileKeys } from '../../agent-settings/api/style-profile-keys'
import { studioKeys } from '../api/studio-keys'
import type { UpsertStyleProfileRequest } from '@mina/contracts/modules/agent/style-profile'

import {
  deleteProjectStyleProfile,
  getProjectStyleProfile,
  updateProjectStyleProfile,
} from '../api/style-profile.client'

/**
 * Project style output persisted by style.bind. Shares its cache entry with the canvas resource
 * drawer's panel -- same row, same key, same unwrapped shape -- so a save in either surface is
 * immediately what the other reads.
 */
export const useStyleProfile = (scope: AssetScope, threadId: string | undefined, selectionThreadId?: string) => {
  const queryClient = useQueryClient()
  const queryKey = styleProfileKeys.scope(scope)
  const query = useQuery({
    queryFn: async () => (await getProjectStyleProfile(scope)).item ?? null,
    queryKey,
  })

  useEffect(() => {
    if (!threadId && !selectionThreadId) {
      return
    }
    const messagesKeys = new Set([threadId, selectionThreadId].filter((id): id is string => Boolean(id)).map(id => JSON.stringify(chatKeys.messages(id))))
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && messagesKeys.has(JSON.stringify(event.query.queryKey))) {
        void queryClient.invalidateQueries({ queryKey })
      }
    })
  }, [queryClient, queryKey, threadId, selectionThreadId])

  useEffect(() => {
    if (scope.type === 'project') void queryClient.invalidateQueries({ queryKey: studioKeys.overview(scope.id) })
    void queryClient.invalidateQueries({ queryKey: ['style-history', scope.type, scope.id] })
  }, [queryClient, scope.type, scope.id, query.data?.id, query.data?.updatedAt, query.data?.version])

  const remove = useMutation({
    mutationFn: () => deleteProjectStyleProfile(scope),
    onSuccess: () => {
      queryClient.setQueryData(queryKey, null)
      if (scope.type === 'project') void queryClient.invalidateQueries({ queryKey: studioKeys.overview(scope.id) })
    },
  })

  // The profile is the chain's output and the user's document at once:
  // style.bind writes it, and a hand edit is just as authoritative.
  const save = useMutation({
    mutationFn: (input: UpsertStyleProfileRequest) => updateProjectStyleProfile(scope, input),
    onSuccess: (response) => {
      queryClient.setQueryData(queryKey, response.item ?? null)
      if (scope.type === 'project') void queryClient.invalidateQueries({ queryKey: studioKeys.overview(scope.id) })
    },
  })

  return { profile: query.data ?? undefined, isLoading: query.isLoading, refresh: query.refetch, remove, save }
}
