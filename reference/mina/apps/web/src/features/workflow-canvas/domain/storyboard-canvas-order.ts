import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { documentShotBindings, type ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'

import { getWorkflowNodeSize } from './canvas-node-geometry'
import { layoutSectionRows } from './section-layout'

export interface StoryboardCanvasOrder {
  documentId: string
  shots: readonly { shotId: string; title: string }[]
}

/** Project document ordinals onto bound nodes and groups without changing node identity or task content. */
export const orderStoryboardCanvasNodes = (
  nodes: readonly WorkflowCanvasNode[],
  bindings: ShotBindings,
  input: StoryboardCanvasOrder,
): WorkflowCanvasNode[] => {
  const shots = new Map(input.shots.map((shot, index) => [shot.shotId, { ...shot, index }]))
  const shotIdByNodeId = new Map<string, string>()
  for (const [shotId, binding] of documentShotBindings(bindings, input.documentId)) {
    shotIdByNodeId.set(binding.video, shotId)
    if (binding.group) shotIdByNodeId.set(binding.group, shotId)
  }
  const shotFor = (node: WorkflowCanvasNode) => {
    const shotId = shotIdByNodeId.get(node.id)
    return shotId ? shots.get(shotId) : undefined
  }
  const byId = new Map(nodes.map(node => [node.id, node]))
  const changed = new Map<string, WorkflowCanvasNode>()
  for (const node of nodes) {
    const shot = shotFor(node)
    if (!shot) continue
    const numberedTitle = /^(?:第\s*\d+\s*镜|镜头\s*\d+|Shot\s+\d+)(?:\s*[-:·].*)?$/i.test(node.data.title)
    if ((node.data.nodeType === 'flow_group' || numberedTitle) && node.data.title !== shot.title) {
      changed.set(node.id, { ...node, data: { ...node.data, title: shot.title } } as WorkflowCanvasNode)
    }
  }
  const orderedChildren = new Map<string, WorkflowCanvasNode[]>()
  for (const section of nodes) {
    if (section.data.nodeType !== 'node_group' || section.data.config.section?.kind !== 'episode_shots') continue
    const children = nodes.filter(node => node.parentId === section.id)
    if (!children.some(node => shotFor(node))) continue
    const sorted = children.toSorted((a, b) => (shotFor(a)?.index ?? Infinity) - (shotFor(b)?.index ?? Infinity))
    orderedChildren.set(section.id, sorted)
    const positions = layoutSectionRows(sorted.map(getWorkflowNodeSize))
    sorted.forEach((node, index) => {
      const position = positions[index]!
      if (node.position.x !== position.x || node.position.y !== position.y) {
        changed.set(node.id, { ...(changed.get(node.id) ?? node), position })
      }
    })
  }
  // Keep each subtree together and parents before children when swapping shot groups.
  if (changed.size === 0 && orderedChildren.size === 0) return [...nodes]
  const childrenByParent = new Map<string | undefined, WorkflowCanvasNode[]>()
  for (const node of nodes) {
    const parent = node.parentId && byId.has(node.parentId) ? node.parentId : undefined
    const children = childrenByParent.get(parent) ?? []
    children.push(node)
    childrenByParent.set(parent, children)
  }
  const visited = new Set<string>()
  const ordered: WorkflowCanvasNode[] = []
  const visit = (node: WorkflowCanvasNode) => {
    if (visited.has(node.id)) return
    visited.add(node.id)
    ordered.push(changed.get(node.id) ?? node)
    for (const child of orderedChildren.get(node.id) ?? childrenByParent.get(node.id) ?? []) visit(child)
  }
  for (const root of childrenByParent.get(undefined) ?? []) visit(root)
  for (const node of nodes) visit(node)
  return ordered
}
