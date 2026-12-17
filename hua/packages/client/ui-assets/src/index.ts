/** Host-side remote operations for `@hua/ui-assets`: local image upload/binding and canvas image-node jump. */
import { ReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CanvasError } from '@hua/canvas'
import type {} from '@hua/canvas'
import { CanvasIdSchema, type CanvasNode } from '@hua/contracts'
import type { MediaObjectId, NodeId } from '@hua/ids'
import type {} from '@hua/media-store'
import { AssetError, type AssetDetail, type AssetImage, type AssetVariant } from '@hua/story-assets'
import type { OpenAssetImageNodeRequest, OpenAssetImageNodeResult, UploadAssetImageRequest } from './types.ts'

export type {
  OpenAssetImageNodeRequest,
  OpenAssetImageNodeResult,
  UploadAssetImageRequest,
} from './types.ts'

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024
const DEFAULT_NODE_WIDTH = 280
const DEFAULT_NODE_HEIGHT = 240
const NODE_COLUMN_STEP = 320
const NODE_ROW_STEP = 280
const NODE_START_X = 80
const NODE_START_Y = 80

function isImageGenerationNode(
  node: CanvasNode,
): node is CanvasNode & { readonly data: Extract<CanvasNode['data'], { readonly nodeType: 'image_generation' }> } {
  return node.data.nodeType === 'image_generation'
}

function collectNodeMediaIds(node: CanvasNode): ReadonlySet<MediaObjectId> {
  const ids = new Set<MediaObjectId>()
  if (!isImageGenerationNode(node)) return ids
  for (const version of node.data.mediaView.versions) {
    for (const mediaId of version.mediaIds) ids.add(mediaId)
  }
  const slots = node.data.mediaSlots.inputImages
  if (slots) {
    for (const item of slots) {
      if (item.source.type === 'media_object') ids.add(item.source.mediaObjectId)
    }
  }
  return ids
}

function promptReferencesKey(prompt: string, refKey: string): boolean {
  const escaped = refKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`@${escaped}(?![a-z0-9-])`, 'i').test(prompt)
}

function findAssociatedImageNode(
  nodes: readonly CanvasNode[],
  detail: AssetDetail,
  variant: AssetVariant,
): NodeId | undefined {
  const imageNodes = nodes.filter(isImageGenerationNode)
  if (imageNodes.length === 0) return undefined

  const variantMediaIds = new Set(
    detail.images.filter(image => image.variantId === variant.id).map(image => image.mediaId),
  )
  const assetMediaIds = new Set(detail.images.map(image => image.mediaId))

  // Priority 1: image node referencing the specific variant @var_* or its bound media.
  for (const node of imageNodes) {
    if (promptReferencesKey(node.data.prompt, variant.refKey)) return node.id
    if (variantMediaIds.size > 0) {
      const nodeMedia = collectNodeMediaIds(node)
      for (const id of variantMediaIds) {
        if (nodeMedia.has(id)) return node.id
      }
    }
  }

  // Priority 2: image node referencing the asset @refKey or any media bound to the asset.
  for (const node of imageNodes) {
    if (promptReferencesKey(node.data.prompt, detail.refKey)) return node.id
    if (assetMediaIds.size > 0) {
      const nodeMedia = collectNodeMediaIds(node)
      for (const id of assetMediaIds) {
        if (nodeMedia.has(id)) return node.id
      }
    }
  }

  return undefined
}

function nextNodePosition(nodes: readonly CanvasNode[]): { readonly x: number; readonly y: number } {
  if (nodes.length === 0) return { x: NODE_START_X, y: NODE_START_Y }
  const index = nodes.length
  const col = index % 3
  const row = Math.floor(index / 3)
  let maxRight = NODE_START_X
  for (const node of nodes) {
    const right = node.frame.position.x + (node.frame.size?.width ?? DEFAULT_NODE_WIDTH)
    if (right > maxRight) maxRight = right
  }
  return {
    x: col === 0 ? maxRight + 60 : NODE_START_X + col * NODE_COLUMN_STEP,
    y: NODE_START_Y + row * NODE_ROW_STEP,
  }
}

function buildInitialPrompt(detail: AssetDetail, variant: AssetVariant): string {
  const refTag = variant.stateKey === 'base' ? `@${detail.refKey}` : `@${variant.refKey}`
  const summary = detail.description?.trim()
  if (summary) return `${refTag} ${summary}`
  return `${refTag} ${detail.name}`
}

function buildNodeTitle(detail: AssetDetail, variant: AssetVariant): string {
  const raw = variant.stateKey === 'base' ? detail.name : `${detail.name} · ${variant.title}`
  const trimmed = raw.trim()
  return trimmed.length <= 120 ? trimmed : trimmed.slice(0, 120)
}

function decodeImageBase64(dataBase64: string): Uint8Array {
  const cleaned = dataBase64.replace(/\s+/g, '')
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new AssetError('HUA_ASSET_MEDIA_INVALID')
  }
  const bytes = Buffer.from(cleaned, 'base64')
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw new AssetError('HUA_ASSET_MEDIA_INVALID')
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/** Host remote service providing local image import/binding and canvas image-node navigation for `@hua/ui-assets`. */
export class AssetActionsRemote extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'storyAssets', 'mediaStore', 'canvas']

  constructor(ctx: Context) {
    super(ctx, 'assetActionsRemote', { namespace: 'assetActions' })
  }

  /**
   * Import a locally uploaded image into `@hua/media-store` and bind it to an asset variant.
   * @param request - Target variant, base64-encoded image bytes, MIME type, and optional caption/primary flags.
   * @returns Persisted asset image binding.
   */
  @Remote('uploadImage')
  async uploadImage(request: UploadAssetImageRequest): Promise<AssetImage> {
    if (!ALLOWED_IMAGE_MIMES.has(request.mimeType)) {
      throw new AssetError('HUA_ASSET_MEDIA_INVALID')
    }
    const bytes = decodeImageBase64(request.dataBase64)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes)
        controller.close()
      },
    })
    const media = await this.ctx.mediaStore.importStream(stream, {
      purpose: 'upload',
      mimeHint: request.mimeType,
    })
    return this.ctx.storyAssets.addImage(request.variantId, media.id, {
      ...(request.caption !== undefined ? { caption: request.caption } : {}),
      ...(request.isPrimary !== undefined ? { isPrimary: request.isPrimary } : {}),
    })
  }

  /**
   * Locate an existing image-generation node associated with an asset/variant on the target canvas,
   * or create a pre-filled image-generation node when none exists yet.
   * @param request - Target canvas, asset, and optional variant.
   * @returns Canvas and node identifiers to focus via `hua/canvas/navigate`.
   */
  @Remote('openImageNode')
  openImageNode(request: OpenAssetImageNodeRequest): OpenAssetImageNodeResult {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    const detail = this.ctx.storyAssets.get(request.assetId)
    const variant = request.variantId
      ? detail.variants.find(item => item.id === request.variantId)
      : detail.variants.find(item => item.id === detail.defaultVariantId) ?? detail.variants[0]
    if (!variant) throw new AssetError('HUA_ASSET_VARIANT_NOT_FOUND')

    const snapshot = this.ctx.canvas.read(canvasId)
    const existingNodeId = findAssociatedImageNode(snapshot.nodes, detail, variant)
    if (existingNodeId) {
      return { canvasId, nodeId: existingNodeId, created: false }
    }

    const tempId = 'asset-image-node'
    const applied = this.ctx.canvas.apply(canvasId, [{
      op: 'add_node',
      tempId,
      node: {
        nodeType: 'image_generation',
        title: buildNodeTitle(detail, variant),
        prompt: buildInitialPrompt(detail, variant),
      },
      frame: {
        position: nextNodePosition(snapshot.nodes),
        size: { width: DEFAULT_NODE_WIDTH, height: DEFAULT_NODE_HEIGHT },
      },
    }], { author: 'person', clientId: 'ui-assets' })

    const nodeId = applied.created[tempId]
    if (!nodeId) throw new CanvasError('Failed to create image generation node', 'HUA_CANVAS_STORAGE_FAILED')
    return { canvasId, nodeId, created: true }
  }
}

/** Register the Host remote actions for `@hua/ui-assets`. */
export function apply(ctx: Context): void {
  ctx.plugin(AssetActionsRemote)
}
