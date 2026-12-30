import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { NodeMediaSlots } from '@mina/contracts/modules/media'
import type { StoryAsset, StoryAssetImageProfile, StoryAssetProductionRecipe } from '@mina/contracts/modules/story-assets'
import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'
import { findFreeNodePosition, placementObstacles } from '../../workflow-canvas/domain/node-placement'
import { mediaNodeAspectFromTask } from '../../workflow-canvas/domain/media-node-aspect'
import { SECTION_HEADER_Y, SECTION_PADDING_X } from '../../workflow-canvas/domain/section-layout'

const NODE_WIDTH = 390

export interface AssetRemakeNodeInput {
  asset: Pick<StoryAsset, 'id' | 'name' | 'refKey'>
  createId(prefix: string): string
  /** Where to drop the node; callers pass the free space they found. */
  position: { x: number; y: number }
  parentId?: string | undefined
  recipe: StoryAssetProductionRecipe
  variantId: string
  profile?: StoryAssetImageProfile
  /** The person asked for this remake: its result becomes the main image even over their own (the old one stays). */
  replacePrimary?: boolean
  previousImage?: string | null
}

/**
 * The canvas node that remakes an asset's imagery. Remaking goes
 * through the canvas — not a standalone task — so every generation
 * lives in one place, collaborators see it, and the existing
 * `assetBinding` completion path binds the output back to the asset
 * without a second mechanism.
 */
export const assetRemakeNode = (input: AssetRemakeNodeInput): WorkflowCanvasNode => {
  const mediaSlots: NodeMediaSlots = {}
  const references = input.recipe.referenceMediaObjectIds ?? []
  if (references.length > 0) {
    // `inputImages` is the only slot an image_generation node accepts
    // (see mediaSlotsForNodeType); every image model rejects
    // `referenceImages` outright, so a continuity base placed there is
    // dropped by slot normalization or fails the node at run time —
    // either way the image-to-image base never reaches the model.
    mediaSlots.inputImages = references.map((mediaObjectId, order) => ({
      id: input.createId('slot_item'),
      order,
      required: true,
      slot: 'inputImages' as const,
      source: { mediaObjectId, type: 'media_object' as const },
    }))
  }
  return {
    data: {
      config: {
        assetBinding: {
          refKey: input.asset.refKey,
          storyAssetId: input.asset.id,
          variantId: input.variantId,
          ...(input.profile ? { profile: input.profile } : {}),
          request: { operation: input.replacePrimary ? 'regenerate' : 'create', resultPolicy: 'primary',
            ...(input.previousImage !== undefined ? { previousImage: input.previousImage } : {}) },
          ...(input.replacePrimary ? { replacePrimary: true } : {}),
        },
        task: input.recipe.taskDraft as TaskDraftConfig,
      },
      mediaSlots,
      nodeType: 'image_generation',
      title: input.asset.name,
    },
    id: input.createId('node'),
    position: input.position,
    type: 'image_generation',
    width: NODE_WIDTH,
    ...(input.parentId ? { extent: 'parent' as const, parentId: input.parentId } : {}),
  }
}

/**
 * 按素材实际尺寸寻找空位，连续重制在区块内换行。
 */
export const nextRemakePosition = (
  nodes: readonly WorkflowCanvasNode[],
  parentId?: string,
  task?: TaskDraftConfig,
): { x: number; y: number } => {
  const siblings = nodes.filter((node) => node.parentId === parentId)
  return findFreeNodePosition(mediaNodeAspectFromTask(task), placementObstacles(siblings),
    parentId ? { x: SECTION_PADDING_X, y: SECTION_HEADER_Y } : { x: 120, y: 120 })
}

/** Only the first list is persisted. An inherited or current base is resolved afresh for each run. */
export function remakeInputs(fixed: readonly string[], base?: string) {
  const references = [...new Set(fixed)]
  return { references, inputs: base ? [base, ...references.filter(id => id !== base)] : references }
}
