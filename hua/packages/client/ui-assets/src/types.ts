/** Shared Host/Client request and response types for `@hua/ui-assets` remote operations. */
import type { CanvasId, NodeId } from '@hua/ids'
import type { AssetId, VariantId } from '@hua/story-assets/types'

/** Request to upload a local image file, import it into `@hua/media-store`, and bind it to an asset variant. */
export interface UploadAssetImageRequest {
  /** Target variant receiving the image binding. */
  readonly variantId: VariantId
  /** Base64-encoded raw image bytes (without a `data:` URI prefix). */
  readonly dataBase64: string
  /** Declared MIME type from the picked file (`image/png`, `image/jpeg`, `image/webp`, or `image/gif`). */
  readonly mimeType: string
  /** Optional caption describing the reference image. */
  readonly caption?: string
  /** When `true`, promote the uploaded image to the variant's primary image. */
  readonly isPrimary?: boolean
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
