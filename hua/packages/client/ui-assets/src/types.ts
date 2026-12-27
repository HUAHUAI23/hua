/** Shared Host/Client request, response, and upload-route contracts for `@hua/ui-assets`. */
import type { VariantId } from '@hua/story-assets/types'

/** Authenticated Host HTTP route accepting raw binary image uploads for asset variants. */
export const ASSET_IMAGE_UPLOAD_PATH = '/api/hua.assets.upload'

/** Maximum accepted raw image upload size in bytes (20 MiB). */
export const MAX_ASSET_IMAGE_UPLOAD_BYTES = 20 * 1024 * 1024

/** Client request to upload a raw binary image file to Host and bind it to an asset variant. */
export interface UploadAssetImageRequest {
  /** Target variant receiving the image binding. */
  readonly variantId: VariantId
  /** Raw binary image file or Blob (transferred directly via HTTP POST, never base64-encoded). */
  readonly file: Blob
  /** Declared MIME type from the picked file (`image/png`, `image/jpeg`, `image/webp`, or `image/gif`). */
  readonly mimeType: string
  /** Optional caption describing the reference image. */
  readonly caption?: string
  /** When `true`, promote the uploaded image to the variant's primary image. */
  readonly isPrimary?: boolean
}

export type { SaveAssetVariantRequest, OpenAssetImageNodeRequest, OpenAssetImageNodeResult } from '@hua/story-assets/types'
