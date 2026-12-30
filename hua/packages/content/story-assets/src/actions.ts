/** 状态保存与画布节点准备共用 Host 当前数据，写入来源由调用入口提供。 */
import type { Context } from '@deepseek-ai/cordis'
import { CanvasError, type CanvasOrigin } from '@hua/canvas'
import { CanvasIdSchema, ModelKeySchema, type TaskInitiator } from '@hua/contracts'
import { resultPolicySchema } from './image-policy.ts'
import { imageProducers } from './image-nodes.ts'
import {
  AssetError, type AssetDetail, type AssetVariant, type AssetView,
  type OpenAssetImageNodeRequest, type OpenAssetImageNodeResult, type SaveAssetVariantRequest,
} from './contract.ts'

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

    if (request.resultPolicy !== undefined && !resultPolicySchema.safeParse(request.resultPolicy).success) {
      throw new AssetError('HUA_ASSET_INVALID_INPUT')
    }
    const snapshot = this.ctx.canvas.read(canvasId)
    const existingNodeId = imageProducers(snapshot.nodes)(variant.id, detail.imageNodes)
    if (existingNodeId) {
      const binding = detail.imageNodes?.find(item => item.nodeId === existingNodeId)
      if (!binding || (request.resultPolicy && binding.resultPolicy !== request.resultPolicy)) {
        this.ctx.storyAssets.setImageNode(variant.id, existingNodeId, request.resultPolicy ?? 'primary')
      }
      return { canvasId, nodeId: existingNodeId, created: false }
    }

    // An output can identify an ordinary canvas node only while it has no other owner.
    const media = new Set(detail.images.filter(image => image.variantId === variant.id).map(image => image.mediaId))
    for (const { id, data } of snapshot.nodes) {
      if (data.nodeType !== 'image_generation' || data.assetVariantId
        || !data.mediaView.versions.some(version => version.mediaIds.some(item => media.has(item)))) continue
      try {
        this.ctx.storyAssets.setImageNode(variant.id, id, request.resultPolicy ?? 'primary')
      } catch (error) {
        if (error instanceof AssetError && error.code === 'HUA_ASSET_CONFLICT') continue
        throw error
      }
      return { canvasId, nodeId: id, created: false }
    }

    const choice = snapshot.generationDefaults?.image
    const tempId = 'asset-image-node'
    const applied = this.ctx.canvas.apply(canvasId, [{
      op: 'add_node',
      tempId,
      node: {
        nodeType: 'image_generation',
        ...(choice && { model: ModelKeySchema.parse(choice.model), params: choice.params }),
        assetVariantId: variant.id,
        title: buildNodeTitle(detail, variant),
        prompt: buildInitialPrompt(detail, variant),
      },
    }], origin)

    const nodeId = applied.created[tempId]
    if (!nodeId) throw new CanvasError('Failed to create image generation node', 'HUA_CANVAS_STORAGE_FAILED')
    this.ctx.storyAssets.setImageNode(variant.id, nodeId, request.resultPolicy ?? 'primary')
    return { canvasId, nodeId, created: true }
  }
}
