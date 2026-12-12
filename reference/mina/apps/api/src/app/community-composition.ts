/** Hands the community page the media it needs: administrators' public-library images. */
import { HttpError } from '../lib/http/http-error'
import type { CommunityMedia } from '../modules/community/community.service'
import type { MediaObjectService } from '../modules/media/media-object.service'

const invalidImage = () => new HttpError(422, 'COMMUNITY_IMAGE_INVALID', { fallbackMessage: 'Upload the code as an image first.', messageKey: 'api_error_community_image_invalid' })

export const communityMedia = (media: MediaObjectService): CommunityMedia => ({
  async assertImage(accountId, mediaObjectId) {
    const item = await media.getMediaObject(accountId, mediaObjectId).catch(() => undefined)
    if (!item || item.kind !== 'image' || item.status !== 'ready' || item.purpose !== 'public_library') throw invalidImage()
  },
  async readBody(ownerAccountId, mediaObjectId) {
    const item = await media.getMediaObject(ownerAccountId, mediaObjectId)
    return { body: await media.readObject(ownerAccountId, mediaObjectId), mimeType: item.mimeType ?? 'application/octet-stream' }
  },
  discard: (ownerAccountId, mediaObjectId) => media.discardPublicLibraryImage(ownerAccountId, mediaObjectId),
})
