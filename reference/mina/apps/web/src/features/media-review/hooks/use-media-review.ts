import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { SaveMediaReviewBinding } from '@mina/contracts/modules/media-review'

import { generationProfileKeys } from '../../agent-settings/api/generation-profile-keys'
import { mediaReviewKeys } from '../api/media-review-keys'
import {
  checkMediaReviewBinding,
  deleteMediaReviewBinding,
  getRealPersonAvailability,
  listMediaReviewBindings,
  saveMediaReviewBinding,
  type MediaReviewScope,
} from '../api/media-review.client'

/** Whether real-person mode can be turned on for the signed-in account right now. */
export const useRealPersonAvailability = (enabled = true) => useQuery({
  enabled,
  queryFn: getRealPersonAvailability,
  queryKey: mediaReviewKeys.availability(),
  staleTime: 30_000,
})

export const useMediaReviewBindings = (scope: MediaReviewScope, enabled = true) => useQuery({
  enabled,
  queryFn: () => listMediaReviewBindings(scope),
  queryKey: mediaReviewKeys.bindings(scope),
})

export const useMediaReviewMutations = (scope: MediaReviewScope) => {
  const queryClient = useQueryClient()
  const settled = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: mediaReviewKeys.all }),
      queryClient.invalidateQueries({ queryKey: generationProfileKeys.all }),
    ])
  }
  return {
    save: useMutation({
      mutationFn: (input: { connectionId: string; binding: SaveMediaReviewBinding }) => saveMediaReviewBinding(scope, input.connectionId, input.binding),
      onSettled: settled,
    }),
    check: useMutation({ mutationFn: (connectionId: string) => checkMediaReviewBinding(scope, connectionId), onSettled: settled }),
    remove: useMutation({ mutationFn: (connectionId: string) => deleteMediaReviewBinding(scope, connectionId), onSettled: settled }),
  }
}

/**
 * Real-person registration on a relay that registers with its connections' own keys (蘑菇云): on
 * means each of the bundle's video connections has its settings, off means none has. Nothing to fill
 * in, so the bundle's form carries a single switch and this keeps the connections in step with it.
 * Answers whether every connection now registers, so the form can say when one did not.
 */
export const useBundleReviewSync = (scope: MediaReviewScope) => {
  const bindings = useMediaReviewBindings(scope)
  const mutations = useMediaReviewMutations(scope)
  const find = (connectionId: string) => bindings.data?.find(binding => binding.connection.id === connectionId)
  const has = (connectionId: string) => Boolean(find(connectionId))
  return {
    /** Whether the bundle registers now; on for a bundle not saved yet. */
    isOn: (connectionIds: readonly string[]) => connectionIds.length === 0 || connectionIds.some(has),
    loading: bindings.isPending,
    async sync(connectionIds: readonly string[], on: boolean): Promise<boolean> {
      const results = await Promise.all(connectionIds.map(async (connectionId) => {
        if (!on) {
          if (has(connectionId)) await mutations.remove.mutateAsync(connectionId)
          return true
        }
        const existing = find(connectionId)
        if (existing) return existing.status === 'ready'
        const saved = await mutations.save.mutateAsync({ connectionId, binding: { upstream: 'mogu', config: {} } })
        return saved.status === 'ready'
      }))
      return results.every(Boolean)
    },
  }
}
