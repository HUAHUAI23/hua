import {
  AdminCommunityViewResponseSchema,
  PublicCommunityResponseSchema,
  type CommunityChannelKind,
  type SaveCommunityConfig,
} from '@mina/contracts/modules/community'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'
import { apiPath } from '../../../lib/media-url'
import { uploadMediaObject } from '../../workflow-canvas/api/media-mutations'

export const communityKeys = {
  public: () => ['community'] as const,
  admin: () => ['admin', 'community'] as const,
}

export const getCommunity = async () => (await readJson(await apiClient.api.community.$get(), PublicCommunityResponseSchema)).item
export const getAdminCommunity = async () => (await readJson(await apiClient.api.admin.community.$get(), AdminCommunityViewResponseSchema)).item
export const saveAdminCommunity = async (input: SaveCommunityConfig) =>
  (await readJson(await apiClient.api.admin.community.$put({ json: input }), AdminCommunityViewResponseSchema)).item

/** The original image of a channel's code, to cut again from. */
export const getCommunitySource = async (kind: CommunityChannelKind): Promise<Blob> => {
  const response = await apiClient.api.admin.community.channels[':kind'].source.$get({ param: { kind } })
  if (!response.ok) throw new Error(response.statusText)
  return response.blob()
}

/** Community codes are platform images: administrators upload them to the public library. */
export const uploadCommunityImage = async (blob: Blob, name: string): Promise<string> =>
  (await uploadMediaObject(new File([blob], name, { type: blob.type || 'image/png' }), { purpose: 'public_library', retention: 'library' })).item.id

/** A code's image served by the API, absolute so it also works when the API lives elsewhere. */
export const communityImageUrl = (path: string): string => apiPath(path)
