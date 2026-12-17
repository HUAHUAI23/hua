/** Shared Host/Client request, response, and upload-route contracts for `@hua/ui-assets`. */
import type { CanvasId, NodeId } from '@hua/ids'
import type { AssetId, VariantId, VariantInput } from '@hua/story-assets/types'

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

/** Request to create or update one variant while preserving the asset's current Host metadata (such as name). */
export interface SaveAssetVariantRequest {
  /** Owning story asset ID. */
  readonly assetId: AssetId
  /** Explicit operation kind so Host never recreates a deleted variant during an edit. */
  readonly mode: 'create' | 'edit'
  /** Required when `mode === 'edit'`: original variant ID being edited for conflict detection. */
  readonly variantId?: VariantId
  /** Variant create or display-title update payload. */
  readonly variant: VariantInput
}

/** Request to locate an existing image-generation node for an asset/variant or create one on the canvas. */
export interface OpenAssetImageNodeRequest {
  /** Target canvas where the image-generation node lives or should be created. */
  readonly canvasId: CanvasId
  /** Asset being generated or located. */
  readonly assetId: AssetId
  /** Optional variant ID; defaults to the asset's default variant when omitted. */
  readonly variantId?: VariantId
}

/** Result returned after locating or creating an associated image-generation node. */
export interface OpenAssetImageNodeResult {
  /** Canvas containing the target node. */
  readonly canvasId: CanvasId
  /** Existing or newly created image-generation node ID. */
  readonly nodeId: NodeId
  /** `true` when a new image-generation node was created; `false` when an existing node was located. */
  readonly created: boolean
}
