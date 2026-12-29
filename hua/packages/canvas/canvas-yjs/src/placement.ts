/** 新建节点按展开后的画布坐标避让卡片及左右连接点。 */
import type { CanvasViewport as Bounds } from './types.ts'

type Point = { x: number; y: number }

// Each side has a connection handle and a larger pointer target.
const gapX = 112
const gapY = 48

/**
 * @param desired - Requested top-left corner and actual node size.
 * @param viewport - Visible rectangle in flow coordinates.
 * @param nodes - Projected cards including expanded group bounds.
 * @returns Closest free position in the viewport, or beside existing cards when it is full.
 */
export function placeNode(desired: Bounds, viewport: Bounds | undefined, nodes: readonly {
  position: Point; width?: number | undefined; height?: number | undefined; hidden?: boolean | undefined
}[]): Point {
  // A new top-left point may not lie inside any of these expanded rectangles.
  const blocked = nodes.filter(node => !node.hidden).map(({ position, width, height }) => ({
    left: position.x - desired.width - gapX, right: position.x + (width ?? 0) + gapX,
    top: position.y - desired.height - gapY, bottom: position.y + (height ?? 0) + gapY,
  })).sort((a, b) => a.top - b.top)
  const { x, y } = desired
  const visible = !viewport || (x < viewport.x + viewport.width && x + desired.width > viewport.x
    && y < viewport.y + viewport.height && y + desired.height > viewport.y)
  if (visible && !blocked.some(rect => x > rect.left && x < rect.right && y > rect.top && y < rect.bottom)) return { x, y }

  function search(left: number, top: number, right: number, bottom: number) {
    if (left > right || top > bottom) return
    const columns = new Set([Math.max(left, Math.min(right, x))])
    for (const rect of blocked) {
      if (rect.right >= left && rect.right <= right) columns.add(rect.right)
      if (rect.left >= left && rect.left <= right) columns.add(rect.left)
    }
    let best: Point | undefined
    let distance = Infinity
    for (const column of columns) {
      const dx = (column - x) ** 2
      if (dx >= distance) continue
      let start = top
      function consider(end: number) {
        if (start > end) return
        const row = Math.max(start, Math.min(y, end))
        const score = dx + (row - y) ** 2
        if (score < distance) {
          best = { x: column, y: row }
          distance = score
        }
      }
      for (const rect of blocked) {
        if (column <= rect.left || column >= rect.right || rect.bottom <= start) continue
        if (rect.top >= bottom) break
        consider(rect.top)
        start = rect.bottom
        if (start > bottom) break
      }
      consider(bottom)
    }
    return best
  }
  const point = (viewport && search(viewport.x, viewport.y, viewport.x + viewport.width - desired.width, viewport.y + viewport.height - desired.height))
    ?? search(-Infinity, -Infinity, Infinity, Infinity)
  if (!point) throw new RangeError('Canvas position exceeds coordinate precision')
  return point
}
