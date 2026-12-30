import type { Edge, NodeChange } from '@xyflow/react'
import { canvasGroupPadding } from '@hua/canvas/types'
import type { NodeId } from '@hua/ids'
import type { Card } from './mirror.ts'

/** Horizontal padding around child nodes inside an expanded group container. */
export const GROUP_PADDING_X = canvasGroupPadding.x

/** Top padding reserving space for the group header bar and action buttons. */
export const GROUP_PADDING_TOP = canvasGroupPadding.top

/** Bottom padding below child nodes inside an expanded group container. */
export const GROUP_PADDING_BOTTOM = 24

/** Minimum dimensions of an expanded group container. */
export const MIN_GROUP_WIDTH = 320
export const MIN_GROUP_HEIGHT = 180

/** Compact dimensions used when a group container is collapsed. */
export const COLLAPSED_GROUP_SIZE = { width: 320, height: 84 } as const

/** Dynamic layout measurements reported by a group card for non-overlapping chrome and collapsed content. */
export interface GroupLayoutMetrics {
  /** Extra top padding in canvas pixels required above children when expanded. */
  readonly topInset?: number
  /** Measured height in canvas pixels when the group card is collapsed. */
  readonly collapsedHeight?: number
}

/** Return true when a canvas node type represents a container group. */
export function isGroupNodeType(nodeType: string): nodeType is 'node_group' {
  return nodeType === 'node_group'
}

/** Collect all direct and nested descendant node IDs belonging to a group. */
export function getGroupDescendantIds(nodes: readonly Card[], groupId: string): NodeId[] {
  const byParent = new Map<string, Card[]>()
  for (const node of nodes) {
    const parentId = node.data.parentId
    if (!parentId) continue
    const list = byParent.get(parentId)
    if (list) list.push(node)
    else byParent.set(parentId, [node])
  }
  const descendants: NodeId[] = []
  const visited = new Set<string>([groupId])
  const queue = [...(byParent.get(groupId) ?? [])]
  while (queue.length > 0) {
    const current = queue.shift()
    if (!current || visited.has(current.id)) continue
    visited.add(current.id)
    descendants.push(current.data.nodeId)
    const nested = byParent.get(current.id)
    if (nested) queue.push(...nested)
  }
  return descendants
}

/**
 * Groups can contain groups at any depth. Episode sections stay at the root of the canvas.
 * @param selected - Currently selected React Flow cards.
 * @returns True when Host `canvas.apply` will accept a `group` op for this selection.
 */
export function canGroupSelection(selected: readonly Card[]): boolean {
  const parent = selected[0]?.data.parentId
  return selected.length > 0 && selected.every(({ data }) => data.parentId === parent && !data.section)
}

/**
 * @param selected - Visible selected cards, including any selected children of the target.
 * @returns The single target and its selected siblings, excluding its current members.
 */
export function groupSelectionTarget(selected: readonly Card[]) {
  const groups = selected.filter(node => isGroupNodeType(node.data.nodeType))
  const group = groups[0]
  if (!group || groups.length !== 1) return
  const members = selected.filter(node => node.id !== group.id && node.data.parentId !== group.id)
  if (!members.length || members.some(node => node.data.parentId !== group.data.parentId)) return
  return { groupId: group.id, nodeIds: members.map(node => node.id) }
}

/**
 * @param node - Single dragged card in absolute canvas coordinates.
 * @param nodes - Projected group bounds.
 * @param collapsed - Locally folded groups.
 * @returns Smallest eligible expanded sibling containing the dragged center.
 */
export function groupDropTarget(node: Card, nodes: readonly Card[], collapsed: ReadonlySet<string>) {
  const x = node.position.x + (node.width ?? 0) / 2
  const y = node.position.y + (node.height ?? 0) / 2
  if (node.data.section) return
  let target: string | undefined
  let area = Infinity
  for (const group of nodes) {
    if (group.id === node.id || group.hidden || collapsed.has(group.id) || !isGroupNodeType(group.data.nodeType)
      || group.data.parentId !== node.data.parentId) continue
    const { position, width, height } = group
    if (width && height && width * height < area && x >= position.x && x <= position.x + width
      && y >= position.y && y <= position.y + height) {
      target = group.id
      area = width * height
    }
  }
  return target
}

/** Count the groups enclosing each group. Members that are not groups have no entry. */
function groupDepths(nodes: readonly Card[]): ReadonlyMap<string, number> {
  const parents = new Map(nodes.flatMap(({ id, data }) => isGroupNodeType(data.nodeType) ? [[id, data.parentId] as const] : []))
  return new Map([...parents.keys()].map(id => {
    const enclosing = new Set<string>()
    for (let parent = parents.get(id); parent && !enclosing.has(parent); parent = parents.get(parent)) enclosing.add(parent)
    return [id, enclosing.size]
  }))
}

/**
 * @param nodes - Cards in the current local projection.
 * @returns Visible frames, including folded groups and expanded groups with measured headers.
 */
export function visibleGroupBounds(nodes: readonly Card[]) {
  return nodes.flatMap(({ data, position, width, height, hidden }) =>
    !hidden && isGroupNodeType(data.nodeType) && width && height ? [{ ...position, width, height }] : [])
}

/**
 * Project absolute-coordinate mirror nodes into layered React Flow group containers:
 * - computes expanded group bounds from children bottom-up (innermost groups first)
 * - shrinks collapsed groups and hides their descendants and incident edges
 * - orders container nodes behind their children, outermost groups at the back
 * @param nodes - Flat React Flow cards in absolute coordinates.
 * @param edges - React Flow edges.
 * @param collapsedGroupIds - Group node IDs currently collapsed in local view state.
 * @param groupMetrics - Optional per-group measured chrome insets and collapsed heights.
 * @returns Projected nodes and edges ready for React Flow rendering.
 */
export function projectGroupedGraph<E extends Edge = Edge>(
  nodes: readonly Card[],
  edges: readonly E[],
  collapsedGroupIds: ReadonlySet<string>,
  groupMetrics?: ReadonlyMap<string, GroupLayoutMetrics>,
): { nodes: Card[]; edges: E[] } {
  const map = new Map<string, Card>()
  const childrenByParent = new Map<string, string[]>()
  const depths = groupDepths(nodes)
  const layers = Math.max(0, ...depths.values()) + 1
  for (const node of nodes) {
    const depth = depths.get(node.id)
    map.set(node.id, { ...node, hidden: false, zIndex: depth === undefined ? node.selected ? 2 : 1 : depth - layers })
    const parentId = node.data.parentId
    if (parentId) {
      const list = childrenByParent.get(parentId)
      if (list) list.push(node.id)
      else childrenByParent.set(parentId, [node.id])
    }
  }

  const hiddenIds = new Set<string>()
  for (const collapsedId of collapsedGroupIds) {
    if (!map.has(collapsedId)) continue
    for (const descendantId of getGroupDescendantIds(nodes, collapsedId)) {
      hiddenIds.add(descendantId)
    }
  }

  const groupIds = [...depths].sort(([, left], [, right]) => right - left).map(([id]) => id)

  for (const groupId of groupIds) {
    const group = map.get(groupId)
    if (!group) continue
    if (collapsedGroupIds.has(groupId)) {
      const compact = COLLAPSED_GROUP_SIZE
      // Moving header actions to the toolbar can make the card shorter than its initial estimate.
      const height = groupMetrics?.get(groupId)?.collapsedHeight ?? compact.height
      map.set(groupId, {
        ...group,
        width: compact.width,
        height,
        style: {
          ...group.style,
          width: compact.width,
          minHeight: height,
          height: 'auto',
        },
      })
      continue
    }
    const childIds = childrenByParent.get(groupId) ?? []
    if (childIds.length === 0) {
      if (group.width !== undefined && group.height !== undefined) {
        map.set(groupId, {
          ...group,
          style: { ...group.style, width: group.width, height: group.height, minHeight: undefined },
        })
      }
      continue
    }
    let minX = Number.POSITIVE_INFINITY
    let minY = Number.POSITIVE_INFINITY
    let maxX = Number.NEGATIVE_INFINITY
    let maxY = Number.NEGATIVE_INFINITY
    for (const childId of childIds) {
      const child = map.get(childId)
      if (!child) continue
      const w = child.width ?? 280
      const h = child.height ?? 160
      minX = Math.min(minX, child.position.x)
      minY = Math.min(minY, child.position.y)
      maxX = Math.max(maxX, child.position.x + w)
      maxY = Math.max(maxY, child.position.y + h)
    }
    if (!Number.isFinite(minX)) continue
    const topPadding = Math.max(GROUP_PADDING_TOP, groupMetrics?.get(groupId)?.topInset ?? 0)
    const x = minX - GROUP_PADDING_X
    const y = minY - topPadding
    const width = Math.max(MIN_GROUP_WIDTH, maxX - minX + GROUP_PADDING_X * 2)
    const height = Math.max(MIN_GROUP_HEIGHT, maxY - minY + topPadding + GROUP_PADDING_BOTTOM)
    map.set(groupId, {
      ...group,
      position: { x, y },
      width,
      height,
      style: { ...group.style, width, height, minHeight: undefined },
    })
  }

  for (const hiddenId of hiddenIds) {
    const target = map.get(hiddenId)
    if (target) {
      map.set(hiddenId, { ...target, hidden: true, selected: false })
    }
  }

  const projectedNodes = Array.from(map.values()).sort(
    (left, right) => (depths.get(left.id) ?? layers) - (depths.get(right.id) ?? layers),
  )

  const projectedEdges = hiddenIds.size > 0
    ? edges.map(edge => (
      hiddenIds.has(edge.source) || hiddenIds.has(edge.target)
        ? { ...edge, hidden: true, selected: false }
        : { ...edge, hidden: false }
    ))
    : edges.map(edge => (edge.hidden ? { ...edge, hidden: false } : edge))

  return { nodes: projectedNodes, edges: projectedEdges }
}

/**
 * Propagate group drag deltas to all descendants so dragging a group moves its contents in lockstep,
 * and collect all final absolute positions on drag end for a single Host `move` edit.
 * @param previousNodes - Cards before applying React Flow `NodeChange` items.
 * @param appliedNodes - Cards after `applyNodeChanges`.
 * @param changes - Incoming React Flow `NodeChange` list.
 * @returns Updated cards and any drag-end positions to persist to Host.
 */
export function applyGroupDragChanges(
  previousNodes: readonly Card[],
  appliedNodes: readonly Card[],
  changes: readonly NodeChange<Card>[],
): { nodes: Card[]; movedPositions: Array<{ id: string; x: number; y: number }> } {
  const prevById = new Map(previousNodes.map(node => [node.id, node]))
  const nextById = new Map(appliedNodes.map(node => [node.id, node]))
  const directlyMovedIds = new Set<string>()
  const positionChanges = changes.filter(
    (change): change is Extract<NodeChange<Card>, { type: 'position' }> => change.type === 'position',
  )

  for (const change of positionChanges) {
    directlyMovedIds.add(change.id)
  }

  const shiftedDescendants = new Set<string>()
  for (const change of positionChanges) {
    if (!change.position) continue
    const prev = prevById.get(change.id)
    if (!prev || !isGroupNodeType(prev.data.nodeType)) continue
    const dx = change.position.x - prev.position.x
    const dy = change.position.y - prev.position.y
    if (dx === 0 && dy === 0) continue
    for (const descendantId of getGroupDescendantIds(previousNodes, prev.id)) {
      if (directlyMovedIds.has(descendantId) || shiftedDescendants.has(descendantId)) continue
      const current = nextById.get(descendantId)
      if (!current) continue
      shiftedDescendants.add(descendantId)
      nextById.set(descendantId, {
        ...current,
        position: { x: current.position.x + dx, y: current.position.y + dy },
      })
    }
  }

  const endedPositionMap = new Map<string, { id: string; x: number; y: number }>()
  for (const change of positionChanges) {
    if (change.dragging !== false) continue
    const node = nextById.get(change.id)
    if (!node) continue
    endedPositionMap.set(node.id, { id: node.id, x: node.position.x, y: node.position.y })
    if (isGroupNodeType(node.data.nodeType)) {
      for (const descendantId of getGroupDescendantIds(previousNodes, node.id)) {
        const descendant = nextById.get(descendantId)
        if (descendant) {
          endedPositionMap.set(descendant.id, {
            id: descendant.id,
            x: descendant.position.x,
            y: descendant.position.y,
          })
        }
      }
    }
  }

  return {
    nodes: appliedNodes.map(node => nextById.get(node.id) ?? node),
    movedPositions: Array.from(endedPositionMap.values()),
  }
}
