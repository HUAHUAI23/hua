import {
  AdminWorkspacePromotionsResponseSchema,
  PublicWorkspacePromotionsResponseSchema,
  type WorkspacePromotionTheme,
  type SaveWorkspacePromotionsConfig,
} from '@mina/contracts/modules/workspace-promotions'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'
import { apiPath } from '../../../lib/media-url'
import { uploadMediaObject } from '../../workflow-canvas/api/media-mutations'

export const workspacePromotionKeys = {
  public: () => ['workspace-promotions'] as const,
  admin: () => ['admin', 'workspace-promotions'] as const,
}

export const getWorkspacePromotions = async () => (await readJson(await apiClient.api['workspace-promotions'].$get(), PublicWorkspacePromotionsResponseSchema)).item
export const getAdminWorkspacePromotions = async () => (await readJson(await apiClient.api.admin['workspace-promotions'].$get(), AdminWorkspacePromotionsResponseSchema)).item
export const saveAdminWorkspacePromotions = async (input: SaveWorkspacePromotionsConfig) =>
  (await readJson(await apiClient.api.admin['workspace-promotions'].$put({ json: input }), AdminWorkspacePromotionsResponseSchema)).item

export const getWorkspacePromotionSource = async (theme: WorkspacePromotionTheme): Promise<Blob> => {
  const response = await apiClient.api.admin['workspace-promotions']['modal-image'].$get({ query: { theme } })
  if (!response.ok) throw new Error(response.statusText)
  return response.blob()
}

export const uploadWorkspacePromotionImage = async (blob: Blob, name: string): Promise<string> =>
  (await uploadMediaObject(new File([blob], name, { type: blob.type || 'image/webp' }), { purpose: 'public_library', retention: 'library' })).item.id

export const workspacePromotionImageUrl = (path: string): string => apiPath(path)
