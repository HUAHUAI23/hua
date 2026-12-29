/** Pure multi-selection alignment and distribution layout helpers for canvas cards. */

import { getGroupDescendantIds, isGroupNodeType } from './group-layout.ts'
import type { Card } from './mirror.ts'
import { nodeSizes } from './node-size.ts'

/** Supported batch alignment and spacing modes for multi-selected canvas cards. */
export type NodeAlignMode =
  | 'left'
  | 'centerX'
  | 'right'
  | 'top'
  | 'centerY'
  | 'bottom'
  | 'distributeX'
  | 'distributeY'

const DEFAULT_DISTRIBUTE_GAP = 24

function cardDimensions(card: Card): { readonly width: number; readonly height: number } {
  const fallback = nodeSizes[card.data.nodeType]
  const width = card.measured?.width ?? card.width ?? fallback.w
  const height = card.measured?.height ?? card.height ?? fallback.h
  return {
    width: Number.isFinite(width) && width > 0 ? width : fallback.w,
    height: Number.isFinite(height) && height > 0 ? height : fallback.h,
  }
}

function hasSelectedAncestor(
  card: Card,
  selectedIds: ReadonlySet<string>,
  byId: ReadonlyMap<string, Card>,
): boolean {
  let parentId = card.data.parentId
  const visited = new Set<string>()
  while (parentId && !visited.has(parentId)) {
    if (selectedIds.has(parentId)) return true
    visited.add(parentId)
    parentId = byId.get(parentId)?.data.parentId
  }
  return false
}

/**
 * Filter a selection down to its outermost cards so grouped descendants move rigidly with their selected group.
 * @param selected - Currently selected projected canvas cards.
 * @param allNodes - All projected canvas cards.
 * @returns Outermost selected cards in stable input order.
 */
export function resolveAlignableCards(
  selected: readonly Card[],
  allNodes: readonly Card[],
): Card[] {
  if (selected.length < 2) return []
  const selectedIds = new Set(selected.map(card => card.id))
  const byId = new Map(allNodes.map(card => [card.id, card]))
  return selected.filter(card => !hasSelectedAncestor(card, selectedIds, byId))
}

/**
 * Check whether the current selection has at least two independent cards to align.
 * @param selected - Currently selected projected canvas cards.
 * @param allNodes - All projected canvas cards.
 * @returns True when batch alignment actions apply.
 */
export function canAlignSelection(
  selected: readonly Card[],
  allNodes: readonly Card[],
): boolean {
  return resolveAlignableCards(selected, allNodes).length >= 2
}

/**
 * Compute target canvas positions for aligning or evenly spacing selected cards in one undoable move batch.
 * @param selected - Currently selected projected canvas cards.
 * @param allNodes - All projected canvas cards (used to shift descendants of aligned groups).
 * @param mode - Alignment or distribution axis mode.
 * @returns Changed node position entries ready for `canvas.edit({ op: 'move', positions })`.
 */
export function alignSelectionPositions(
  selected: readonly Card[],
  allNodes: readonly Card[],
  mode: NodeAlignMode,
): Array<{ id: string; x: number; y: number }> {
  const roots = resolveAlignableCards(selected, allNodes)
  if (roots.length < 2) return []

  const boxes = roots.map(card => {
    const { width, height } = cardDimensions(card)
    return {
      card,
      x: card.position.x,
      y: card.position.y,
      width,
      height,
    }
  })

  const minLeft = Math.min(...boxes.map(box => box.x))
  const maxRight = Math.max(...boxes.map(box => box.x + box.width))
  const minTop = Math.min(...boxes.map(box => box.y))
  const maxBottom = Math.max(...boxes.map(box => box.y + box.height))
  const midX = (minLeft + maxRight) / 2
  const midY = (minTop + maxBottom) / 2

  const targetByRoot = new Map<string, { x: number; y: number }>()

  if (mode === 'distributeX') {
    const sorted = [...boxes].sort((a, b) => (a.x + a.width / 2) - (b.x + b.width / 2) || a.card.id.localeCompare(b.card.id))
    const totalWidth = sorted.reduce((sum, box) => sum + box.width, 0)
    const span = maxRight - minLeft
    const gap = sorted.length > 1
      ? Math.max(DEFAULT_DISTRIBUTE_GAP, (span - totalWidth) / (sorted.length - 1))
      : DEFAULT_DISTRIBUTE_GAP
    let cursor = sorted[0]?.x ?? minLeft
    for (const box of sorted) {
      targetByRoot.set(box.card.id, { x: Math.round(cursor), y: box.y })
      cursor += box.width + gap
    }
  } else if (mode === 'distributeY') {
    const sorted = [...boxes].sort((a, b) => (a.y + a.height / 2) - (b.y + b.height / 2) || a.card.id.localeCompare(b.card.id))
    const totalHeight = sorted.reduce((sum, box) => sum + box.height, 0)
    const span = maxBottom - minTop
    const gap = sorted.length > 1
      ? Math.max(DEFAULT_DISTRIBUTE_GAP, (span - totalHeight) / (sorted.length - 1))
      : DEFAULT_DISTRIBUTE_GAP
    let cursor = sorted[0]?.y ?? minTop
    for (const box of sorted) {
      targetByRoot.set(box.card.id, { x: box.x, y: Math.round(cursor) })
      cursor += box.height + gap
    }
  } else {
    for (const box of boxes) {
      let nextX = box.x
      let nextY = box.y
      switch (mode) {
        case 'left':
          nextX = Math.round(minLeft)
          break
        case 'centerX':
          nextX = Math.round(midX - box.width / 2)
          break
        case 'right':
          nextX = Math.round(maxRight - box.width)
          break
        case 'top':
          nextY = Math.round(minTop)
          break
        case 'centerY':
          nextY = Math.round(midY - box.height / 2)
          break
        case 'bottom':
          nextY = Math.round(maxBottom - box.height)
          break
      }
      targetByRoot.set(box.card.id, { x: nextX, y: nextY })
    }
  }

  const byId = new Map(allNodes.map(node => [node.id, node]))
  const moved: Array<{ id: string; x: number; y: number }> = []
  for (const box of boxes) {
    const target = targetByRoot.get(box.card.id)
    if (!target) continue
    const dx = target.x - box.x
    const dy = target.y - box.y
    if (dx === 0 && dy === 0) continue
    moved.push({ id: box.card.id, x: target.x, y: target.y })
    if (isGroupNodeType(box.card.data.nodeType)) {
      for (const descendantId of getGroupDescendantIds(allNodes, box.card.id)) {
        const descendant = byId.get(descendantId)
        if (!descendant) continue
        moved.push({
          id: descendant.id,
          x: Math.round(descendant.position.x + dx),
          y: Math.round(descendant.position.y + dy),
        })
      }
    }
  }
  return moved
}
