import type { PlanItem } from '../agent/plan-graph.schemas'
export { isAssetVariantNode, repairAssetParents } from './asset-parent-invariant'
export { isShotOwnedNode, repairShotParents, SHOT_SECTION_TITLE } from './shot-parent-invariant'
import { repairAssetParents as repairAssets } from './asset-parent-invariant'
import { repairShotParents as repairShots } from './shot-parent-invariant'
import type { WorkflowCanvasNode } from './canvas.schemas'

/** Both section invariants: shared asset images live in the asset section, shot videos never do. */
export const repairSectionParents = (
  source: readonly WorkflowCanvasNode[],
  fallback?: { episodeId: string; title: string },
): { nodes: WorkflowCanvasNode[]; repairedNodeIds: string[] } => {
  const assets = repairAssets(source, fallback)
  const shots = repairShots(assets.nodes)
  return { nodes: shots.nodes, repairedNodeIds: [...assets.repairedNodeIds, ...shots.repairedNodeIds] }
}

/**
 * Identities of the canvas elements a compiled plan projects to. The web client and the server
 * both place plan items on a canvas; deriving ids from one function is what makes a second
 * projection of the same plan land on the same nodes instead of beside them.
 */
const projectionHash = (value: string): string => {
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ code, 0x85ebca6b)
  }
  return `${(first >>> 0).toString(36)}${(second >>> 0).toString(36)}`
}

export const planProjectionElementId = (
  kind: 'edge' | 'group' | 'item' | 'node' | 'slot',
  projectionId: string,
  ...parts: readonly string[]
): string => `plan_${kind}_${projectionHash([projectionId, ...parts].join('\u001f'))}`

/**
 * A node's role inside its item: stable across plan runs for an item with an identity, where the
 * compiler's own node keys are not.
 */
export const planNodeRoleKeys = (item: Pick<PlanItem, 'nodes'>): Map<string, string> => {
  const counts = new Map<string, number>()
  return new Map(item.nodes.map((node) => {
    const base = node.nodeType === 'video_generation'
      ? 'video'
      : node.nodeType === 'image_generation' && node.assetBinding
        ? `asset-${node.assetBinding.variantId}`
        : node.nodeType
    const ordinal = counts.get(base) ?? 0
    counts.set(base, ordinal + 1)
    return [node.key, `${base}-${ordinal}`] as const
  }))
}
