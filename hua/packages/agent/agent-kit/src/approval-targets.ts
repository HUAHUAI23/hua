/** 报价时冻结的画布与节点信息，仅用于显示和定位。 */
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { CanvasService, CanvasSnapshot } from '@hua/canvas'
import type { CanvasNode } from '@hua/contracts'
import type { GenerationTaskDraft, MediaInput } from '@hua/generation'

interface QuotedNode {
  readonly settings?: ReturnType<typeof import('./canvas-generation.ts').generationDetails>
  readonly id: CanvasNode['id']
  readonly draft: GenerationTaskDraft
  readonly continuation?: { readonly videoId: MediaInput['mediaObjectId'] }
  readonly retry?: boolean
}

function output(data: CanvasNode['data']) {
  if (!('mediaView' in data)) return
  const { selected, versions } = data.mediaView
  const mediaId = selected
    ? versions.find(version => version.taskId === selected.taskId)?.mediaIds[selected.index]
    : versions.at(-1)?.mediaIds[0]
  return mediaId && { mediaId, video: data.nodeType === 'video_generation' }
}

function preview(item: QuotedNode, node: CanvasNode) {
  const media = item.draft.media
  const input = media?.find(entry => entry.kind === 'image' && entry.role === 'first_frame')
    ?? media?.find(entry => entry.kind !== 'audio')
  if (input) return { mediaId: input.mediaObjectId, video: input.kind === 'video' }
  // 重试只会重新提交原草稿，节点上的输入和产物可能已经替换。
  if (item.retry) return
  if (item.continuation) return { mediaId: item.continuation.videoId, video: true }
  return output(node.data)
}

/**
 * @param canvas - 画布元数据服务。
 * @param snapshot - 生成输入所用的画布快照。
 * @param items - 按执行顺序排列的报价草稿与续接来源。
 * @param planned - 批准后才创建的资产图节点名称。
 * @returns 报价目标，重名序号按画布顺序确定，媒体只保留引用。
 */
export function approvalTargets(
  canvas: CanvasService, snapshot: CanvasSnapshot, items: readonly QuotedNode[], planned: readonly string[] = [],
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
      ...items.map(item => {
        const nodeId = item.id
        const node = nodes.get(nodeId)
        const label = byId.get(nodeId)
        if (!node || !label) throw new ToolArgsError(['目标节点已删除，请重新选择生成节点。'])
        const thumbnail = preview(item, node)
        return { nodeId, ...label, ...(item.settings && { settings: item.settings }), video: node.data.nodeType === 'video_generation', ...(thumbnail && { thumbnail }) }
      }),
      ...labels.slice(snapshot.nodes.length).map(label => ({ ...label, video: false })),
    ],
  }
}

/** 审批请求与结论保存同一份目标。 */
export type ApprovalTargets = ReturnType<typeof approvalTargets>
