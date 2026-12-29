/** 报价时冻结的画布与节点信息，仅用于显示和定位。 */
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { CanvasService, CanvasSnapshot } from '@hua/canvas'
import type { CanvasNode } from '@hua/contracts'

function output(data: CanvasNode['data']) {
  if (data.nodeType === 'local_upload') {
    if (!data.media || data.media.kind === 'audio') return
    return { mediaId: data.media.mediaObjectId, video: data.media.kind === 'video' }
  }
  if (!('mediaView' in data)) return
  const { selected, versions } = data.mediaView
  const mediaId = selected
    ? versions.find(version => version.taskId === selected.taskId)?.mediaIds[selected.index]
    : versions.at(-1)?.mediaIds[0]
  return mediaId && { mediaId, video: data.nodeType === 'video_generation' }
}

function preview(data: CanvasNode['data'], nodes: ReadonlyMap<CanvasNode['id'], CanvasNode>) {
  const own = output(data)
  if (own || !('mediaSlots' in data)) return own
  for (const key of ['firstFrame', 'inputImages', 'referenceImages', 'lastFrame', 'referenceVideos'] as const) {
    for (const { source } of data.mediaSlots[key] ?? []) {
      if (source.type === 'media_object') return { mediaId: source.mediaObjectId, video: key === 'referenceVideos' }
      const upstream = nodes.get(source.nodeId)
      const media = upstream && output(upstream.data)
      if (media) return media
    }
  }
}

/**
 * @param canvas - 画布元数据服务。
 * @param snapshot - 生成输入所用的画布快照。
 * @param ids - 按执行顺序排列的目标节点。
 * @param planned - 批准后才创建的资产图节点名称。
 * @returns 报价目标，重名序号按画布顺序确定，媒体只保留引用。
 */
export function approvalTargets(
  canvas: CanvasService, snapshot: CanvasSnapshot, ids: readonly CanvasNode['id'][], planned: readonly string[] = [],
) {
  const meta = canvas.get(snapshot.id)
  const title = meta.title.trim()
  const peers = canvas.list(meta.projectId ? { projectId: meta.projectId } : {}).filter(item => item.projectId === meta.projectId && item.title.trim() === title)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  const index = peers.findIndex(item => item.id === snapshot.id)
  const nodes = new Map(snapshot.nodes.map(node => [node.id, node]))
  const titles = [...snapshot.nodes.map(node => node.data.title.trim()), ...planned.map(name => name.trim())]
  const counts = new Map<string, number>()
  const labels = titles.map(name => {
    const ordinal = (counts.get(name) ?? 0) + 1
    counts.set(name, ordinal)
    return { name, ordinal }
  }).map(({ name, ordinal }) => ({ name, ...((counts.get(name) ?? 0) > 1 && { ordinal }) }))
  const byId = new Map(snapshot.nodes.map((node, i) => [node.id, labels[i]]))
  return {
    canvasId: snapshot.id, title, ...(peers.length > 1 && index >= 0 && { ordinal: index + 1 }),
    nodes: [
      ...ids.map(nodeId => {
        const node = nodes.get(nodeId)
        const label = byId.get(nodeId)
        if (!node || !label) throw new ToolArgsError(['目标节点已删除，请重新选择生成节点。'])
        const thumbnail = preview(node.data, nodes)
        return { nodeId, ...label, video: node.data.nodeType === 'video_generation', ...(thumbnail && { thumbnail }) }
      }),
      ...labels.slice(snapshot.nodes.length).map(label => ({ ...label, video: false })),
    ],
  }
}

/** 审批请求与结论保存同一份目标。 */
export type ApprovalTargets = ReturnType<typeof approvalTargets>
