import { useQuery } from '@tanstack/react-query'
import { AssetScopeResponseSchema } from '@mina/contracts/modules/story-assets'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const canvasAssetScopeKeys = {
  scope: (workflowId: string) => ['canvas-asset-scope', workflowId] as const,
}

/**
 * The asset scope this canvas resolves to right now: its project when
 * it belongs to one, otherwise the workflow itself. Drives the asset
 * drawer, style tab, and any other scope-bound chat panel surface.
 */
export const useCanvasAssetScope = (workflowId: string, enabled = true) =>
  useQuery({
    enabled: enabled && Boolean(workflowId),
    queryFn: async () => {
      const response = await apiClient.api.workflows[':workflowId']['asset-scope'].$get({
        param: { workflowId },
      })
      return (await readJson(response, AssetScopeResponseSchema)).scope
    },
    queryKey: canvasAssetScopeKeys.scope(workflowId),
    staleTime: 30_000,
  })
