/** 状态保存与画布节点准备共用 Host 当前数据，写入来源由调用入口提供。 */
import type { Context } from '@deepseek-ai/cordis'
import { CanvasError, type CanvasOrigin } from '@hua/canvas'
import { CanvasIdSchema, type CanvasNode, type TaskInitiator } from '@hua/contracts'
import type { MediaObjectId, NodeId } from '@hua/ids'
import {
  AssetError, type AssetDetail, type AssetVariant, type AssetView,
  type OpenAssetImageNodeRequest, type OpenAssetImageNodeResult, type SaveAssetVariantRequest,
} from './contract.ts'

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

/** 供资产面板与助手共用的 Host 操作。 */
export class AssetActions {
  constructor(private readonly ctx: Pick<Context, 'canvas' | 'storyAssets'>) {}

  /**
   * Create or update a single variant while reading and preserving the asset's authoritative Host metadata
   * (such as its current name) so stale client detail snapshots never revert concurrent renames.
   * For `mode: 'edit'`, verifies that `variantId` still exists with the same state key so stale forms
   * cannot recreate a deleted variant or overwrite a replaced one.
   * @param request - Target asset ID, create/edit mode, optional original variant ID, and variant input.
   * @param origin - Host caller identity.
   * @returns Updated asset view.
   */
  saveVariant(request: SaveAssetVariantRequest, origin: TaskInitiator): AssetView {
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
      }, origin)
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
    }, origin)
  }

  /**
   * Locate an existing image-generation node associated with an asset/variant on the target canvas,
   * or create a pre-filled image-generation node when none exists yet.
   * @param request - Target canvas, asset, and optional variant.
   * @param origin - Host caller identity.
   * @returns Canvas and node identifiers to focus via `hua/canvas/navigate`.
   */
  openImageNode(request: OpenAssetImageNodeRequest, origin: CanvasOrigin): OpenAssetImageNodeResult {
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
    }], origin)

    const nodeId = applied.created[tempId]
    if (!nodeId) throw new CanvasError('Failed to create image generation node', 'HUA_CANVAS_STORAGE_FAILED')
    return { canvasId, nodeId, created: true }
  }
}
