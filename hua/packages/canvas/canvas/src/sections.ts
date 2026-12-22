/** 托管分区的 Host 命令与快照查询。 */
import { NodeIdSchema, type CanvasNode, type CanvasSection } from '@hua/contracts'
import type { CanvasId, NodeId } from '@hua/ids'
import type { CanvasOrigin, CanvasService } from './index.ts'

/**
 * @param canvas - Host 画布服务。
 * @param id - 目标画布。
 * @param section - 分区种类和 PLY 分集。
 * @param title - 仅在新建时使用的本地化标题。
 * @param origin - Host 指定的撤销来源。
 * @returns 已有或新建的分区节点 ID。
 */
export function ensureSection(canvas: Pick<CanvasService, 'apply'>, id: CanvasId, section: CanvasSection, title: string, origin: CanvasOrigin): NodeId {
  return NodeIdSchema.parse(canvas.apply(id, [{ op: 'ensure_section', section, title, tempId: 'section' }], origin).created.section)
}

/**
 * @param nodes - 画布快照中的节点。
 * @param sectionNodeId - 分区根节点。
 * @returns 按快照顺序返回分区本身和全部后代。分区已消失时返回空数组。
 */
export function collectSectionMemberIds(nodes: readonly CanvasNode[], sectionNodeId: NodeId): NodeId[] {
  const children = new Map<NodeId, NodeId[]>()
  for (const { id, frame } of nodes) {
    if (!frame.parentId) continue
    const list = children.get(frame.parentId) ?? []
    list.push(id)
    children.set(frame.parentId, list)
  }
  const ids = new Set([sectionNodeId])
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child)
  }
  return nodes.filter(node => ids.has(node.id)).map(node => node.id)
}
