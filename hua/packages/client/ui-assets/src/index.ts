/** Host-side remote operations and binary upload route for `@hua/ui-assets`. */
import { ReadableStream as NodeReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CanvasError } from '@hua/canvas'
import type {} from '@hua/canvas'
import { CanvasIdSchema, type CanvasNode } from '@hua/contracts'
import type { MediaObjectId, NodeId } from '@hua/ids'
import type {} from '@hua/media-store'
import {
  AssetError,
  type AssetDetail,
  type AssetVariant,
  type AssetView,
  type VariantId,
} from '@hua/story-assets'
import {
  ASSET_IMAGE_UPLOAD_PATH,
  MAX_ASSET_IMAGE_UPLOAD_BYTES,
  type OpenAssetImageNodeRequest,
  type OpenAssetImageNodeResult,
  type SaveAssetVariantRequest,
} from './types.ts'

export {
  ASSET_IMAGE_UPLOAD_PATH,
  MAX_ASSET_IMAGE_UPLOAD_BYTES,
  type OpenAssetImageNodeRequest,
  type OpenAssetImageNodeResult,
  type SaveAssetVariantRequest,
  type UploadAssetImageRequest,
} from './types.ts'

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const DEFAULT_NODE_WIDTH = 280
const DEFAULT_NODE_HEIGHT = 240
const NODE_COLUMN_STEP = 320
const NODE_ROW_STEP = 280
const NODE_START_X = 80
const NODE_START_Y = 80

class UploadLimitError extends Error {
  constructor(readonly status: 400 | 413, readonly code: 'HUA_ASSET_MEDIA_INVALID', message: string) {
    super(message)
  }
}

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

  const isDefaultVariant = variant.id === detail.defaultVariantId || variant.stateKey === 'base'
  const variantMediaIds = new Set(
    detail.images.filter(image => image.variantId === variant.id).map(image => image.mediaId),
  )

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

  // Only fall back to asset-level @ref / asset-wide media when targeting the default variant.
  // Explicitly selected non-default variants must not jump to a default-state node.
  if (!isDefaultVariant) return undefined

  const assetMediaIds = new Set(detail.images.map(image => image.mediaId))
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

function parseContentType(header: string | null): string {
  if (!header) return ''
  return header.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

function createBoundedBinaryStream(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
  onLimitError: (error: UploadLimitError) => void,
): NodeReadableStream<Uint8Array> {
  const reader = source.getReader()
  let totalBytes = 0

  return new NodeReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) {
        if (totalBytes === 0) {
          const emptyError = new UploadLimitError(400, 'HUA_ASSET_MEDIA_INVALID', 'Image upload body is empty.')
          onLimitError(emptyError)
          controller.error(emptyError)
          return
        }
        controller.close()
        return
      }
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        const limitError = new UploadLimitError(
          413,
          'HUA_ASSET_MEDIA_INVALID',
          `Image upload exceeds the ${maxBytes}-byte limit.`,
        )
        onLimitError(limitError)
        await reader.cancel(limitError).catch((_cancelError: unknown) => {
          // Stream may already be closed by the peer; the limit error is reported to the caller.
        })
        controller.error(limitError)
        return
      }
      controller.enqueue(value)
    },
    async cancel(reason) {
      await reader.cancel(reason).catch((_cancelError: unknown) => {
        // Ignore downstream cancel errors after aborting or exceeding the byte limit.
      })
    },
  })
}

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

/** Host remote service providing variant save, binary image upload route, and canvas image-node jump for `@hua/ui-assets`. */
export class AssetActionsRemote extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'storyAssets', 'mediaStore', 'canvas']

  constructor(ctx: Context) {
    super(ctx, 'assetActionsRemote', { namespace: 'assetActions' })
    ctx.inject(['connection'], scope => {
      scope.effect(
        () => scope.connection.fetch.register({
          path: ASSET_IMAGE_UPLOAD_PATH,
          methods: ['POST'],
          requestBody: 'streaming',
          fetch: request => this.handleUploadHttp(request),
        }),
        'hua-ui-assets: binary image upload route',
      )
    })
  }

  /**
   * Handle an authenticated streaming binary POST upload on {@link ASSET_IMAGE_UPLOAD_PATH}.
   * Validates MIME type and enforces {@link MAX_ASSET_IMAGE_UPLOAD_BYTES} before and during streaming.
   * @param request - Incoming Fetch request with raw image bytes in the body.
   * @returns JSON response with the persisted `AssetImage` binding or structured error payload.
   */
  async handleUploadHttp(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return jsonError(405, 'HUA_ASSET_INVALID_INPUT', 'Only POST is supported for asset image uploads.')
    }

    const url = new URL(request.url)
    const variantIdParam = url.searchParams.get('variantId')?.trim()
    if (!variantIdParam) {
      return jsonError(400, 'HUA_ASSET_INVALID_INPUT', 'Missing required variantId query parameter.')
    }
    const variantId = variantIdParam as VariantId
    const caption = url.searchParams.get('caption') ?? undefined
    const isPrimaryParam = url.searchParams.get('isPrimary')
    const isPrimary = isPrimaryParam === null ? undefined : (isPrimaryParam === 'true' || isPrimaryParam === '1')

    const mimeType = parseContentType(request.headers.get('content-type'))
    if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
      return jsonError(415, 'HUA_ASSET_MEDIA_INVALID', 'Unsupported image MIME type.')
    }

    const contentLengthHeader = request.headers.get('content-length')
    if (contentLengthHeader !== null) {
      const declaredLength = Number(contentLengthHeader)
      if (!Number.isFinite(declaredLength) || declaredLength < 0) {
        return jsonError(400, 'HUA_ASSET_MEDIA_INVALID', 'Invalid Content-Length header.')
      }
      if (declaredLength === 0) {
        return jsonError(400, 'HUA_ASSET_MEDIA_INVALID', 'Image upload body is empty.')
      }
      if (declaredLength > MAX_ASSET_IMAGE_UPLOAD_BYTES) {
        return jsonError(413, 'HUA_ASSET_MEDIA_INVALID', `Image upload exceeds the ${MAX_ASSET_IMAGE_UPLOAD_BYTES}-byte limit.`)
      }
    }

    if (!request.body) {
      return jsonError(400, 'HUA_ASSET_MEDIA_INVALID', 'Image upload body is empty.')
    }

    let limitError: UploadLimitError | undefined
    const boundedStream = createBoundedBinaryStream(
      request.body,
      MAX_ASSET_IMAGE_UPLOAD_BYTES,
      error => { limitError = error },
    )

    try {
      const media = await this.ctx.mediaStore.importStream(boundedStream, {
        purpose: 'upload',
        mimeHint: mimeType,
        signal: request.signal,
      })
      const bound = this.ctx.storyAssets.addImage(variantId, media.id, {
        ...(caption !== undefined ? { caption } : {}),
        ...(isPrimary !== undefined ? { isPrimary } : {}),
      })
      return Response.json(bound, { status: 200 })
    } catch (error) {
      if (limitError) {
        return jsonError(limitError.status, limitError.code, limitError.message)
      }
      if (error instanceof AssetError) {
        const status = error.code === 'HUA_ASSET_VARIANT_NOT_FOUND' || error.code === 'HUA_ASSET_NOT_FOUND'
          ? 404
          : 400
        return jsonError(status, error.code, error.message)
      }
      const message = error instanceof Error ? error.message : 'Failed to upload asset image.'
      return jsonError(400, 'HUA_ASSET_MEDIA_INVALID', message)
    }
  }

  /**
   * Create or update a single variant while reading and preserving the asset's authoritative Host metadata
   * (such as its current name) so stale client detail snapshots never revert concurrent renames.
   * For `mode: 'edit'`, verifies that `variantId` still exists with the same state key so stale forms
   * cannot recreate a deleted variant or overwrite a replaced one.
   * @param request - Target asset ID, create/edit mode, optional original variant ID, and variant input.
   * @returns Updated asset view.
   */
  @Remote('saveVariant')
  saveVariant(request: SaveAssetVariantRequest): AssetView {
    const current = this.ctx.storyAssets.get(request.assetId)
    if (request.mode === 'edit') {
      if (!request.variantId) {
        throw new AssetError('HUA_ASSET_INVALID_INPUT')
      }
      const target = current.variants.find(item => item.id === request.variantId)
      if (!target || target.stateKey !== request.variant.stateKey) {
        throw new AssetError('HUA_ASSET_CONFLICT')
      }
      return this.ctx.storyAssets.upsert(current.scope, {
        id: current.id,
        type: current.type,
        name: current.name,
        variants: [{
          stateKey: target.stateKey,
          title: request.variant.title,
        }],
      }, { author: 'person' })
    }

    const normalizedStateKey = request.variant.stateKey.normalize('NFKC').trim()
    if (current.variants.some(item => item.stateKey === normalizedStateKey)) {
      throw new AssetError('HUA_ASSET_CONFLICT')
    }
    return this.ctx.storyAssets.upsert(current.scope, {
      id: current.id,
      type: current.type,
      name: current.name,
      variants: [request.variant],
    }, { author: 'person' })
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

/** Register the Host remote actions and binary upload route for `@hua/ui-assets`. */
export function apply(ctx: Context): void {
  ctx.plugin(AssetActionsRemote)
}
