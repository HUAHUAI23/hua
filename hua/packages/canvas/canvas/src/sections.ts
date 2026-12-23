/** 托管分区的 Host 命令与快照查询。 */
import { NodeIdSchema, type CanvasNode, type CanvasSection } from '@hua/contracts'
import type { CanvasId, NodeId } from '@hua/ids'
import type { CanvasOrigin, CanvasService } from './index.ts'

const titles = {
  'zh-Hans': { episode_assets: '本集资产', episode_shots: '本集分镜视频' },
  en: { episode_assets: 'Episode assets', episode_shots: 'Episode shots' },
} as const

/**
 * 一张画布可容纳多集，标题带集号以便区分。界面新建分区时改用自己的字典。
 * @param section - 分区种类和 PLY 分集。
 * @param locale - 请求使用的语言。
 * @returns Host 新建分区时使用的标题。
 */
export function episodeSectionTitle({ kind, episodeId: { episode } }: CanvasSection, locale: keyof typeof titles): string {
  return locale === 'en' ? `Ep. ${episode} · ${titles.en[kind]}` : `第 ${episode} 集 · ${titles['zh-Hans'][kind]}`
}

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

/**
 * 资产分区只生成图片，误放进来的视频不参与运行，也不计费。
 * @param nodes - 画布快照中的节点。
 * @param sectionNodeId - 分区根节点。
 * @returns 「运行本组」提交的生成节点，含子组成员，按快照顺序排列。目标不是托管分区时返回空数组。
 */
export function collectSectionRunIds(nodes: readonly CanvasNode[], sectionNodeId: NodeId): NodeId[] {
  const root = nodes.find(node => node.id === sectionNodeId)?.data
  const section = root?.nodeType === 'node_group' ? root.config?.section : undefined
  if (!section) return []
  const members = new Set(collectSectionMemberIds(nodes, sectionNodeId))
  return nodes.filter(({ id, data }) => members.has(id) && (data.nodeType === 'image_generation'
    || (data.nodeType === 'video_generation' && section.kind !== 'episode_assets'))).map(node => node.id)
}
