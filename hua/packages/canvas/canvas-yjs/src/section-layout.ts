/** mina 的分区换行布局。hua 的所有层级保存绝对坐标。 */
import type { CanvasNode, NodeFrame } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import { canvasNodeSizes } from './types.ts'

const padding = 32
const header = 64
const gap = 240
const rowMaxWidth = 2600

type Bounds = NodeFrame['position'] & NonNullable<NodeFrame['size']>

function bounds(node: CanvasNode): Bounds {
  const { w, h } = canvasNodeSizes[node.data.nodeType]
  return { ...node.frame.position, ...(node.frame.size ?? { width: w, height: h }) }
}

/**
 * @param nodes - 本批次暂存的节点。
 * @param section - 已确认的托管分区。
 * @param additions - 按调用顺序追加的新成员。
 * @param edit - 写时复制节点，共用当前批次的撤销记录。
 */
export function layoutSectionRows(nodes: ReadonlyMap<NodeId, CanvasNode>, section: CanvasNode, additions: readonly CanvasNode[], edit: (id: NodeId) => CanvasNode): void {
  const children = new Map<NodeId, CanvasNode[]>()
  for (const node of nodes.values()) {
    const parent = node.frame.parentId
    if (!parent) continue
    const list = children.get(parent) ?? []
    list.push(node)
    children.set(parent, list)
  }

  // 嵌套组的显示范围取决于子节点，不能只按默认组宽排布。
  function measure(node: CanvasNode): Bounds {
    const members = children.get(node.id)
    if (!members?.length) return bounds(node)
    let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
    for (const member of members) {
      const rect = measure(member)
      x = Math.min(x, rect.x - padding)
      y = Math.min(y, rect.y - header)
      right = Math.max(right, rect.x + rect.width + padding)
      bottom = Math.max(bottom, rect.y + rect.height + padding)
    }
    return { x, y, width: Math.max(320, right - x), height: Math.max(180, bottom - y) }
  }

  function translate(node: CanvasNode, dx: number, dy: number): void {
    if (!dx && !dy) return
    const { frame } = edit(node.id)
    const { x, y } = frame.position
    frame.position = { x: x + dx, y: y + dy }
    for (const child of children.get(node.id) ?? []) translate(child, dx, dy)
  }

  const origin = section.frame.position
  const left = origin.x + padding
  let x = left
  let y = origin.y + header
  let rowHeight = 0
  let right = left
  // Y.Map 回放顺序可能变化。已排布成员按行读取，新成员按命令给出的次序追加。
  const added = new Set(additions.map(node => node.id))
  const measured = (item: CanvasNode) => ({ item, rect: measure(item) })
  const existing = (children.get(section.id) ?? []).filter(node => !added.has(node.id)).map(measured)
    .sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)
  for (const { item, rect } of [...existing, ...additions.map(measured)]) {
    if (x > left && x + rect.width > left + rowMaxWidth) {
      x = left
      y += rowHeight + gap
      rowHeight = 0
    }
    translate(item, x - rect.x, y - rect.y)
    right = Math.max(right, x + rect.width)
    x += rect.width + gap
    rowHeight = Math.max(rowHeight, rect.height)
  }
  section.frame.size = { width: right - origin.x + padding, height: y + rowHeight - origin.y + padding }

  // 扩大的分区可能覆盖相邻分区。连同后代一起右移，保留各组内的相对位置。
  const sections = [...nodes.values()].filter(node => node.data.nodeType === 'node_group' && node.data.config)
    .sort((a, b) => a.frame.position.x - b.frame.position.x)
  const placed: Bounds[] = []
  for (const group of sections) {
    const rect = bounds(group)
    let next = rect.x
    for (const other of placed) {
      if (rect.y < other.y + other.height && rect.y + rect.height > other.y) {
        next = Math.max(next, other.x + other.width + gap)
      }
    }
    translate(group, next - rect.x, 0)
    placed.push({ ...rect, x: next })
  }
}
