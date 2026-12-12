import type { WorkflowCanvasNode } from './canvas.schemas'

/** A storyboard shot's video, or the flow group created to frame a shot. */
export const isShotOwnedNode = (node: WorkflowCanvasNode): boolean =>
  (node.data.nodeType === 'video_generation' || node.data.nodeType === 'flow_group') && node.data.config.origin?.kind === 'shot'

/** The section title the storyboard sync gives the shot section. */
export const SHOT_SECTION_TITLE = '分镜视频'

/**
 * Pure, idempotent repair: a shot's video or shot group never sits inside an episode's asset
 * section. That section is "the episode's shared asset images": running it renders what is in it,
 * so a shot video there would be rendered (and paid for) as an asset. It goes to the episode's shot
 * section, created when missing. Any other placement the person chose is left as it is.
 */
export const repairShotParents = (
  source: readonly WorkflowCanvasNode[],
): { nodes: WorkflowCanvasNode[]; repairedNodeIds: string[] } => {
  const byId = new Map(source.map(node => [node.id, node]))
  const shotSections = new Map<string, WorkflowCanvasNode>()
  for (const node of source) if (node.data.nodeType === 'node_group' && node.data.config.section?.kind === 'episode_shots') {
    shotSections.set(node.data.config.section.episodeId, node)
  }
  const replacements = new Map<string, WorkflowCanvasNode>()
  const additions: WorkflowCanvasNode[] = []
  const repairedNodeIds: string[] = []
  const bottoms = new Map<string, number>()
  for (const node of source) if (node.parentId) bottoms.set(node.parentId,
    Math.max(bottoms.get(node.parentId) ?? 64, node.position.y + (node.height ?? 320) + 40))
  for (const node of source) {
    if (!isShotOwnedNode(node)) continue
    const parent = node.parentId ? byId.get(node.parentId) : undefined
    if (parent?.data.nodeType !== 'node_group' || parent.data.config.section?.kind !== 'episode_assets') continue
    const episodeId = parent.data.config.section.episodeId
    let section = shotSections.get(episodeId)
    if (!section) {
      section = { id: `shot_section_${episodeId}`, type: 'node_group', position: { x: 0,
        y: source.reduce((bottom, item) => item.parentId ? bottom : Math.max(bottom, item.position.y + (item.height ?? 320)), 0) + 160 },
        width: 1600, height: 800, data: { nodeType: 'node_group', title: SHOT_SECTION_TITLE,
          config: { section: { kind: 'episode_shots', episodeId } } } }
      shotSections.set(episodeId, section)
      additions.push(section)
    }
    const y = bottoms.get(section.id) ?? 64
    replacements.set(node.id, { ...node, parentId: section.id, extent: 'parent', position: { x: 32, y } })
    bottoms.set(section.id, y + (node.height ?? 320) + 40)
    repairedNodeIds.push(node.id)
    const current = replacements.get(section.id) ?? section
    replacements.set(section.id, { ...current,
      width: Math.max(current.width ?? 0, (node.width ?? 320) + 64),
      height: Math.max(current.height ?? 0, y + (node.height ?? 320) + 32) })
  }
  return { nodes: repairedNodeIds.length ? [...additions, ...source].map(node => replacements.get(node.id) ?? node) : [...source], repairedNodeIds }
}
