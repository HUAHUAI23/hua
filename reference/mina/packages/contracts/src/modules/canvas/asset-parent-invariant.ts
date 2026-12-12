import type { WorkflowCanvasNode } from './canvas.schemas'
import { isShotFlowGroup } from './shot-bindings'

/** Standalone asset references are shared inputs, never shot-group members. */
export const isAssetVariantNode = (node: WorkflowCanvasNode): boolean =>
  node.data.nodeType === 'image_generation' &&
  Boolean(node.data.config.planItemRef?.identityKey.startsWith('asset_variant:'))

/**
 * Whether a node already sits in an asset section: directly, or inside the asset flow groups the section
 * holds (one group per identity, its states wired in order). A shot group or the shot section on the way
 * up is not the asset section.
 */
const inAssetSection = (node: WorkflowCanvasNode, byId: ReadonlyMap<string, WorkflowCanvasNode>): boolean => {
  const seen = new Set<string>()
  let parent = node.parentId ? byId.get(node.parentId) : undefined
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id)
    if (parent.data.nodeType === 'node_group' && parent.data.config.section) return parent.data.config.section.kind === 'episode_assets'
    if (isShotFlowGroup(parent) || parent.data.nodeType !== 'flow_group') return false
    parent = parent.parentId ? byId.get(parent.parentId) : undefined
  }
  return false
}

/** Pure, idempotent repair. Shot-specific auxiliary images retain their parents. */
export const repairAssetParents = (
  source: readonly WorkflowCanvasNode[],
  fallback?: { episodeId: string; title: string },
): { nodes: WorkflowCanvasNode[]; repairedNodeIds: string[] } => {
  const byId = new Map(source.map(node => [node.id, node]))
  const sections = new Map<string, WorkflowCanvasNode>()
  for (const node of source) if (node.data.nodeType === 'node_group' && node.data.config.section?.kind === 'episode_assets') {
    sections.set(node.data.config.section.episodeId, node)
  }
  const repairedNodeIds: string[] = []
  const replacements = new Map<string, WorkflowCanvasNode>()
  const additions: WorkflowCanvasNode[] = []
  const bottoms = new Map<string, number>()
  for (const node of source) if (node.parentId) bottoms.set(node.parentId,
    Math.max(bottoms.get(node.parentId) ?? 64, node.position.y + (node.height ?? 320) + 40))
  for (const node of source) {
    if (!isAssetVariantNode(node)) continue
    if (inAssetSection(node, byId)) continue
    const parent = node.parentId ? byId.get(node.parentId) : undefined
    let ancestor = parent
    let episodeId: string | undefined
    const seen = new Set<string>()
    while (ancestor && !seen.has(ancestor.id)) {
      seen.add(ancestor.id)
      if (ancestor.data.nodeType === 'node_group' && ancestor.data.config.section) {
        episodeId = ancestor.data.config.section.episodeId
        break
      }
      ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined
    }
    episodeId ??= fallback?.episodeId ?? (sections.size === 1 ? sections.keys().next().value : undefined)
    if (!episodeId) continue
    let section = sections.get(episodeId)
    if (!section) {
      section = { id: `asset_section_${episodeId}`, type: 'node_group', position: { x: 0,
        y: source.reduce((bottom, item) => item.parentId ? bottom : Math.max(bottom, item.position.y + (item.height ?? 320)), 0) + 160 },
        width: 1600, height: 480, data: { nodeType: 'node_group', title: fallback?.title ?? 'Assets',
          config: { section: { kind: 'episode_assets', episodeId } } } }
      sections.set(episodeId, section)
      additions.push(section)
    }
    const y = bottoms.get(section.id) ?? 64
    const next = { ...node, parentId: section.id, extent: 'parent' as const, position: { x: 32, y } }
    replacements.set(node.id, next)
    bottoms.set(section.id, y + (node.height ?? 320) + 40)
    repairedNodeIds.push(node.id)
    replacements.set(section.id, { ...replacements.get(section.id) ?? section,
      width: Math.max(section.width ?? 0, (node.width ?? 320) + 64),
      height: Math.max(replacements.get(section.id)?.height ?? section.height ?? 0, y + (node.height ?? 320) + 32) })
  }
  return { nodes: repairedNodeIds.length ? [...source, ...additions].map(node => replacements.get(node.id) ?? node) : [...source], repairedNodeIds }
}
