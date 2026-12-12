import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CreateEpisodeRequest, UpdateEpisodeRequest } from '@mina/contracts/modules/series/episode'

import {
  createEpisode,
  deleteEpisode,
  listEpisodes,
  updateEpisode,
} from '../api/episodes.client'
import { studioKeys } from '../api/studio-keys'

export const useEpisodes = (projectId: string) =>
  useQuery({
    queryFn: ({ signal }) => listEpisodes(projectId, signal),
    queryKey: studioKeys.episodes(projectId),
    select: (response) => response.items,
  })

export const useEpisodeMutations = (projectId: string) => {
  const queryClient = useQueryClient()
  const invalidate = () => queryClient.invalidateQueries({ queryKey: studioKeys.episodes(projectId) })

  return {
    clearAll: useMutation({
      mutationFn: async (episodeIds: readonly string[]) => {
        for (const episodeId of episodeIds) {
          await deleteEpisode(episodeId)
        }
      },
      onSuccess: invalidate,
    }),
    create: useMutation({
      mutationFn: (input: CreateEpisodeRequest) => createEpisode(projectId, input),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: (episodeId: string) => deleteEpisode(episodeId),
      onSuccess: invalidate,
    }),
    update: useMutation({
      mutationFn: ({ episodeId, input }: { episodeId: string; input: UpdateEpisodeRequest }) =>
        updateEpisode(episodeId, input),
      onSuccess: invalidate,
    }),
  }
}
