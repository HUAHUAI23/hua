/** Shared Host/Client request, response, and upload-route contracts for `@hua/ui-assets`. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type { LibrarySelection } from '@hua/media-store/library-types'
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

/** A live node that still uses an original, including older versions and direct inputs. */
export interface MediaUse {
  readonly mediaId: MediaObjectId
  readonly canvasId: CanvasId
  readonly canvasTitle: string
  readonly nodeId: NodeId
  readonly nodeTitle: string
}

/** Destination of a library reference, including a canvas draft before its first message. */
export interface LibraryReference {
  readonly mediaId: MediaObjectId
  readonly sessionId: SessionId
  readonly canvasId?: CanvasId
}

/** Original and user-visible title to place on the destination canvas. */
export interface LibraryNode {
  readonly id: MediaObjectId
  readonly title: string
}

/** Global selection for a reference check. */
export type LibraryIds = MediaObjectId[]
/** Locations displayed before removal. */
export type LibraryUses = MediaUse[]
/** Selected revisions confirmed by the user. */
export type LibraryRemoval = LibrarySelection[]
/** One atomic placement on the chosen canvas. */
export interface LibraryPlacement {
  readonly canvasId: CanvasId
  readonly items: LibraryNode[]
}
/** First new node to focus. */
export interface LibraryFocus {
  readonly nodeId: NodeId
}
