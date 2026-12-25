/** 展开分组的显示位置，由成员坐标算出。Host 工具与画布界面共用。 */
import type { CanvasNode, NodeFrame } from '@hua/contracts'
import type { NodeId } from '@hua/ids'

/** 展开分组的左侧与顶部留白，单位为画布坐标。 */
export const canvasGroupPadding = { x: 24, top: 64 } as const

/**
 * 界面按成员位置绘制展开的分组，保存的分组坐标在成员移动后可能过时。
 * @param nodes - 画布快照中的全部节点。
 * @returns 每个分组在画布上显示的左上角坐标。没有成员的分组返回保存的坐标。
 */
export function groupDisplayPositions(nodes: readonly CanvasNode[]): ReadonlyMap<NodeId, NodeFrame['position']> {
  const children = new Map<NodeId, CanvasNode[]>()
  for (const node of nodes) {
    const { parentId } = node.frame
    if (!parentId) continue
    const list = children.get(parentId) ?? []
    list.push(node)
    children.set(parentId, list)
  }
  const positions = new Map<NodeId, NodeFrame['position']>()
  function locate(node: CanvasNode): NodeFrame['position'] {
    if (node.data.nodeType !== 'flow_group' && node.data.nodeType !== 'node_group') return node.frame.position
    const known = positions.get(node.id)
    if (known) return known
    const members = (children.get(node.id) ?? []).map(locate)
    const position = members.length
      ? {
        x: Math.min(...members.map(({ x }) => x)) - canvasGroupPadding.x,
        y: Math.min(...members.map(({ y }) => y)) - canvasGroupPadding.top,
      }
      : node.frame.position
    positions.set(node.id, position)
    return position
  }
  nodes.forEach(locate)
  return positions
}
