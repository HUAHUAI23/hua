import type { CanvasSection, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { createWorkflowCanvasNode, type NodeGroupCanvasNode } from './canvas-node-types'
import { placeInsertedNode } from './node-placement'

export const createSectionGroupNode = (
  section: CanvasSection,
  title: string,
  index: number,
  existingNodes: readonly WorkflowCanvasNode[] = [],
): NodeGroupCanvasNode => {
  const node = createWorkflowCanvasNode('node_group', index) as NodeGroupCanvasNode
  node.position = { x: 120, y: 240 }
  node.data.title = title
  node.data.config = { section }
  return placeInsertedNode(node, existingNodes, { position: node.position }) as NodeGroupCanvasNode
}

const sectionMatches = (
  nodes: readonly WorkflowCanvasNode[],
  section: CanvasSection,
): NodeGroupCanvasNode[] =>
  nodes.filter((node): node is NodeGroupCanvasNode =>
    node.data.nodeType === 'node_group' &&
    node.data.config.section?.kind === section.kind &&
    node.data.config.section?.episodeId === section.episodeId)

/**
 * The section group a stage works in. A canvas is only supposed to hold
 * one group per kind, but a client that resolved the section before its
 * document had synced could plant a second, empty one. The populated
 * group wins so the stage isolates the work rather than the accident;
 * ties fall back to node order, which is stable across clients.
 */
export const findSectionGroup = (
  nodes: readonly WorkflowCanvasNode[],
  section: CanvasSection,
): NodeGroupCanvasNode | undefined => {
  const matches = sectionMatches(nodes, section)
  if (matches.length <= 1) {
    return matches[0]
  }
  if (import.meta.env.DEV) {
    console.warn(`Multiple canvas section groups found for ${section.kind}/${section.episodeId}`)
  }
  return matches.reduce((best, candidate) =>
    collectSectionMemberIds(nodes, candidate.id).length > collectSectionMemberIds(nodes, best.id).length
      ? candidate
      : best)
}

/**
 * The empty duplicates of a section, which carry nothing and only
 * confuse the canvas. Callers delete these when they resolve a section;
 * a duplicate with any content is left alone, since removing a
 * collaborator's nodes is never this code's call.
 */
export const findRedundantSectionGroupIds = (
  nodes: readonly WorkflowCanvasNode[],
  section: CanvasSection,
): string[] => {
  const keep = findSectionGroup(nodes, section)
  if (!keep) {
    return []
  }
  return sectionMatches(nodes, section)
    .filter((candidate) =>
      candidate.id !== keep.id &&
      !nodes.some((node) => node.parentId === candidate.id))
    .map((candidate) => candidate.id)
}

export const collectSectionMemberIds = (
  nodes: readonly WorkflowCanvasNode[],
  sectionNodeId: string,
): string[] => {
  const ids = new Set([sectionNodeId])
  let changed = true
  while (changed) {
    changed = false
    for (const node of nodes) {
      if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) {
        ids.add(node.id)
        changed = true
      }
    }
  }
  return nodes.filter((node) => ids.has(node.id)).map((node) => node.id)
}

export const sectionTitle = (section: CanvasSection, messages: { assets: string; shots: string }): string =>
  section.kind === 'episode_assets' ? messages.assets : messages.shots
