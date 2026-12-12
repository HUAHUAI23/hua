import { useQuery } from '@tanstack/react-query'
import { WorkflowEpisodeResponseSchema } from '@mina/contracts/modules/series/episode'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'
import { studioKeys } from '../api/studio-keys'

/**
 * The episode a canvas belongs to, if any. Drives the canvas header's
 * "back to studio" affordance; a plain canvas has none (`null`). A failed
 * lookup stays an error, and the header then offers the plain way back.
 */
export const useEpisodeForWorkflow = (workflowId: string) =>
  useQuery({
    queryFn: async () => {
      const response = await apiClient.api.workflows[':workflowId'].episode.$get({
        param: { workflowId },
      })
      return (await readJson(response, WorkflowEpisodeResponseSchema)).item
    },
    queryKey: [...studioKeys.all, 'workflow-episode', workflowId],
    retry: false,
    staleTime: 60_000,
  })
