import {
  DeleteMediaReviewBindingResponseSchema,
  MediaReviewAvailabilitySchema,
  MediaReviewBindingListResponseSchema,
  MediaReviewBindingResponseSchema,
  type MediaReviewAvailability,
  type MediaReviewBinding,
  type SaveMediaReviewBinding,
} from '@mina/contracts/modules/media-review'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

/** Personal connections are reviewed by credential; platform connections by channel. */
export type MediaReviewScope = 'account' | 'platform'

const account = apiClient.api['media-review']
const platform = apiClient.api.admin['media-review']

export const getRealPersonAvailability = async (): Promise<MediaReviewAvailability> =>
  readJson(await account.availability.$get(), MediaReviewAvailabilitySchema)

export const listMediaReviewBindings = async (scope: MediaReviewScope): Promise<MediaReviewBinding[]> =>
  (await readJson(await (scope === 'account' ? account : platform).bindings.$get(), MediaReviewBindingListResponseSchema)).items

export const saveMediaReviewBinding = async (scope: MediaReviewScope, connectionId: string, input: SaveMediaReviewBinding): Promise<MediaReviewBinding> =>
  (await readJson(scope === 'account'
    ? await account.bindings[':credentialId'].$put({ param: { credentialId: connectionId }, json: input })
    : await platform.bindings[':channelId'].$put({ param: { channelId: connectionId }, json: input }), MediaReviewBindingResponseSchema)).item

export const checkMediaReviewBinding = async (scope: MediaReviewScope, connectionId: string): Promise<MediaReviewBinding> =>
  (await readJson(scope === 'account'
    ? await account.bindings[':credentialId'].check.$post({ param: { credentialId: connectionId } })
    : await platform.bindings[':channelId'].check.$post({ param: { channelId: connectionId } }), MediaReviewBindingResponseSchema)).item

export const deleteMediaReviewBinding = async (scope: MediaReviewScope, connectionId: string): Promise<void> => {
  await readJson(scope === 'account'
    ? await account.bindings[':credentialId'].$delete({ param: { credentialId: connectionId } })
    : await platform.bindings[':channelId'].$delete({ param: { channelId: connectionId } }), DeleteMediaReviewBindingResponseSchema)
}
