import { HttpError } from '../lib/http/http-error'
import type { WorkspacePromotionMedia } from '../modules/workspace-promotions/workspace-promotions.service'
import type { MediaObjectService } from '../modules/media/media-object.service'

const invalidImage = () => new HttpError(422, 'WORKSPACE_PROMOTION_IMAGE_INVALID', {
  fallbackMessage: 'Upload the promotion image as an image first.',
  messageKey: 'api_error_workspace_promotion_image_invalid',
})

export const workspacePromotionMedia = (media: MediaObjectService): WorkspacePromotionMedia => ({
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
