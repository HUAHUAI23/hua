import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'

import {
  addEpisodeAsset,
  listEpisodeAssets,
  removeEpisodeAsset,
  setEpisodeAssetUsages,
} from '../api/episodes.client'
import { studioKeys } from '../api/studio-keys'

/**
 * The episode rail carries its own copy of each asset, images included, and stays mounted with
 * the studio. It gets the same freshness floor as the story-asset board it sits beside: fresh on
 * mount and on window focus, with live events as the fast path.
 */
export const useEpisodeAssets = (episodeId: string) =>
  useQuery({
    queryFn: ({ signal }) => listEpisodeAssets(episodeId, signal),
    queryKey: studioKeys.episodeAssets(episodeId),
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    select: (response) => response.items,
  })

export const useEpisodeAssetMutations = (episodeId: string, projectId: string) => {
  const queryClient = useQueryClient()
  const invalidate = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: studioKeys.episodeAssets(episodeId) }),
    queryClient.invalidateQueries({ queryKey: studioKeys.episodes(projectId) }),
  ])

  return {
    setUsages: useMutation({
      mutationFn: (input: { assetId: string; usages: EpisodeAssetUsage[] }) =>
        setEpisodeAssetUsages(episodeId, input.assetId, input.usages),
      onSuccess: invalidate,
    }),
    add: useMutation({
      mutationFn: (assetId: string) => addEpisodeAsset(episodeId, assetId),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: (assetId: string) => removeEpisodeAsset(episodeId, assetId),
      onSuccess: invalidate,
    }),
  }
}
