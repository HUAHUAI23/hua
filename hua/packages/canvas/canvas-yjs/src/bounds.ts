/** Canvas rectangles for placing new content alongside existing nodes. */
import { canvasGroupPadding } from '@hua/canvas'
import type { CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import { nodeSize, type CanvasViewport } from './types.ts'

/**
 * @param nodes - Canvas or selected subtrees in absolute coordinates.
 * @returns Top-level card bounds including expanded groups and manual sizes.
 */
export function rootBounds(nodes: readonly CanvasNode[]) {
  const children = new Map<NodeId, CanvasNode[]>()
  const included = new Set(nodes.map(node => node.id))
  for (const node of nodes) {
    const parent = node.frame.parentId
    if (!parent) continue
    const list = children.get(parent) ?? []
    list.push(node)
    children.set(parent, list)
  }
  function measure(node: CanvasNode): CanvasViewport {
    const members = children.get(node.id)
    if (!members) {
      const { w, h } = nodeSize(node.data)
      return { ...node.frame.position, ...(node.frame.size ?? { width: w, height: h }) }
    }
    const bounds = union(members.map(measure))
    const { x, top } = canvasGroupPadding
    return {
      x: bounds.x - x, y: bounds.y - top,
      width: Math.max(320, bounds.width + 2 * x), height: Math.max(180, bounds.height + top + x),
    }
  }
  return nodes.filter(node => !node.frame.parentId || !included.has(node.frame.parentId)).map(measure)
}

/**
 * @param bounds - Non-empty collection of card rectangles.
 * @returns The smallest rectangle containing every card.
 */
export function union(bounds: CanvasViewport[]): CanvasViewport {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const rect of bounds) {
    x = Math.min(x, rect.x)
    y = Math.min(y, rect.y)
    right = Math.max(right, rect.x + rect.width)
    bottom = Math.max(bottom, rect.y + rect.height)
  }
  return { x, y, width: right - x, height: bottom - y }
}
