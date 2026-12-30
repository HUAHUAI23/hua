/** 分组查询、运行成员和分区命令。 */
import { NodeIdSchema, type CanvasEdge, type CanvasNode, type CanvasSection } from '@hua/contracts'
import type { CanvasId, NodeId } from '@hua/ids'
import type { CanvasOrigin, CanvasService } from './index.ts'

/**
 * @param nodes - 画布快照中的节点。
 * @param section - 分区种类和 PLY 分集。
 * @returns 按快照顺序返回匹配的分区。并发创建可能留下多个。
 */
export function findSection(nodes: readonly CanvasNode[], section: CanvasSection): CanvasNode[] {
  return nodes.filter(({ data }) => {
    const stored = data.nodeType === 'node_group' && data.config?.section
    return stored && stored.kind === section.kind && stored.episodeId.scriptId === section.episodeId.scriptId
      && stored.episodeId.episode === section.episodeId.episode
  })
}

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
 * @param groupId - 分组根节点。
 * @returns 按快照顺序返回分组本身和全部后代。分组已消失时返回空数组。
 */
export function collectGroupMemberIds(nodes: readonly CanvasNode[], groupId: NodeId): NodeId[] {
  const children = new Map<NodeId, NodeId[]>()
  for (const { id, frame } of nodes) {
    if (!frame.parentId) continue
    const list = children.get(frame.parentId) ?? []
    list.push(id)
    children.set(frame.parentId, list)
  }
  const ids = new Set([groupId])
  for (const id of ids) {
    for (const child of children.get(id) ?? []) ids.add(child)
  }
  return nodes.filter(node => ids.has(node.id)).map(node => node.id)
}

/**
 * @param nodes - 画布快照中的节点。
 * @param groupId - 分组根节点。
 * @returns 「运行本组」提交的生成节点，含各级子组成员，按快照顺序排列。目标不是组时返回空数组。
 */
export function collectGroupRunIds(nodes: readonly CanvasNode[], groupId: NodeId): NodeId[] {
  const root = nodes.find(node => node.id === groupId)?.data
  if (root?.nodeType !== 'node_group') return []
  const members = new Set(collectGroupMemberIds(nodes, groupId))
  return nodes.filter(({ id, data }) => members.has(id) && 'mediaView' in data).map(node => node.id)
}

/**
 * 提交前检查一次运行会读取、但自身不会生成的上游。引用边和可选输入不影响运行。
 * @param nodes - 画布快照中的节点。
 * @param edges - 同一快照中的连线。
 * @param memberIds - 本次运行的生成节点。
 * @returns 尚无生成结果或素材的上游节点，去重后按快照顺序排列。
 */
export function missingRunInputs(nodes: readonly CanvasNode[], edges: readonly CanvasEdge[], memberIds: readonly NodeId[]): CanvasNode[] {
  const members = new Set(memberIds)
  const byId = new Map(nodes.map(node => [node.id, node.data]))
  const sources = new Set<NodeId>()
  for (const edge of edges) {
    if (edge.kind === 'reference' || !members.has(edge.target) || members.has(edge.source)) continue
    if (edge.kind === 'media') {
      const target = byId.get(edge.target)
      const items = target && 'mediaSlots' in target ? target.mediaSlots[edge.targetSlot] : undefined
      if (items?.find(item => item.id === edge.targetSlotItemId)?.required === false) continue
    }
    sources.add(edge.source)
  }
  return nodes.filter(({ id, data }) => sources.has(id)
    && ('mediaView' in data ? !data.mediaView.versions.length : data.nodeType === 'local_upload' && !data.media))
}
