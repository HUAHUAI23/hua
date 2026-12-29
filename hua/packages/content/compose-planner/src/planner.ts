/** 从分镜文档、画布选版与接缝状态生成固定媒体 ID 的 EDL v1。 */
import type { Context } from '@deepseek-ai/cordis'
import { CanvasError, type CanvasService, type CanvasSnapshot } from '@hua/canvas'
import { parseStoryboardDocument, type StoryboardDocumentShot } from '@hua/chains'
import { EditListSchema, timelineDurationMs, type Cut, type EditList } from '@hua/compose'
import {
  NodeIdSchema, ShotIdSchema,
  type CanvasNode, type InsertPlanResult, type ShotId,
} from '@hua/contracts'
import type { HuaDb } from '@hua/db'
import { DocumentError, type DocumentContent, type DocumentId, type DocumentScope, type Documents } from '@hua/documents'
import { effectiveOutput, type Flows } from '@hua/flows'
import type { CanvasId, GenTaskId, MediaObjectId, NodeId } from '@hua/ids'
import { MediaError, type MediaObject } from '@hua/media-store'
import {
  ComposePlannerError,
  type ComposePlan,
  type ComposePlanIssue,
  type ComposePlanner,
  type PlanComposeInput,
  type PlannedSeam,
  type PlannedShot,
  type SeamStatus,
} from './contract.ts'
import { computeJunctionTrims } from './seams.ts'

const MAX_EDL_CLIPS = 120

/** 规划器校验素材与推断画幅所需的最小媒体元数据。 */
export type ComposePlannerMediaInfo = Pick<
  MediaObject,
  'status' | 'mime' | 'durationMs' | 'fps' | 'width' | 'height'
>

/** 成片规划服务依赖的只读 Host 服务集合。 */
export interface ComposePlannerServices {
  readonly documents: Pick<Documents, 'list' | 'read'>
  readonly canvas: Pick<CanvasService, 'list' | 'get' | 'read'>
  readonly flows: Pick<Flows, 'effectiveOutput' | 'nodeState'>
  readonly media: (mediaId: MediaObjectId) => ComposePlannerMediaInfo | undefined
  /** 可选的持久化镜号到画布节点映射读取器（例如读取 canvas_plan_projections）。 */
  readonly shotBindings?: (canvasId: CanvasId, documentId: DocumentId) => ReadonlyMap<ShotId, readonly NodeId[]>
}

/** 注入 Cordis ctx.composePlanner 时的可选定制项。 */
export interface ProvideComposePlannerOptions {
  readonly media?: (mediaId: MediaObjectId) => ComposePlannerMediaInfo | undefined
  readonly shotBindings?: (canvasId: CanvasId, documentId: DocumentId) => ReadonlyMap<ShotId, readonly NodeId[]>
}

type VideoGenerationNode = Omit<CanvasNode, 'data'> & {
  readonly data: Extract<CanvasNode['data'], { readonly nodeType: 'video_generation' }>
}

interface ResolvedShot {
  readonly itemIndex: number
  readonly shot: StoryboardDocumentShot
  readonly shotId: ShotId
  readonly node: VideoGenerationNode
  readonly mediaId: MediaObjectId
  readonly taskId: GenTaskId | undefined
  readonly selected: boolean
  readonly media: ComposePlannerMediaInfo & { readonly durationMs: number }
}

function sameScope(left: DocumentScope, right: DocumentScope): boolean {
  return left.kind === right.kind && left.id === right.id
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function matchesShotIdToken(title: string, shotId: ShotId): boolean {
  return new RegExp(`(?:^|[^\\w])${escapeRegExp(shotId)}(?:$|[^\\w])`).test(title)
}

function isVideoNode(node: CanvasNode | undefined): node is VideoGenerationNode {
  return node?.data.nodeType === 'video_generation'
}

function dedupeIds<T extends string>(ids: readonly T[]): T[] {
  return Array.from(new Set(ids))
}

function inferOutputSize(media: ComposePlannerMediaInfo | undefined): EditList['output']['size'] {
  if (media?.width && media.height && media.height > media.width) return '1080x1920'
  return '1920x1080'
}


/** 画布媒体在导出剪辑素材时的来源节点与可读标题。 */
export interface CanvasComposeMediaLabel {
  readonly title?: string
  readonly nodeId?: NodeId
}

function compareCanvasNodePosition(left: CanvasNode, right: CanvasNode): number {
  return left.frame.position.x - right.frame.position.x
    || left.frame.position.y - right.frame.position.y
    || left.id.localeCompare(right.id)
}

/**
 * 按接续边拓扑顺序排列画布节点；无接续关系或分叉时按画布坐标从左到右、从上到下及节点 ID 稳定排序。
 * @param snapshot - 画布节点与连线快照。
 * @returns 与 Y.Map 存储遍历顺序无关的确定性节点序列。
 */
export function orderCanvasComposeNodes(snapshot: Pick<CanvasSnapshot, 'nodes' | 'edges'>): CanvasNode[] {
  const byPosition = snapshot.nodes.toSorted(compareCanvasNodePosition)
  const nodesById = new Map(byPosition.map(node => [node.id, node]))
  const predecessors = new Map<NodeId, Set<NodeId>>()
  const rawSuccessors = new Map<NodeId, Set<NodeId>>()
  for (const edge of snapshot.edges) {
    if (edge.kind !== 'continuation' || edge.source === edge.target) continue
    if (!nodesById.has(edge.source) || !nodesById.has(edge.target)) continue
    predecessors.set(edge.target, (predecessors.get(edge.target) ?? new Set()).add(edge.source))
    rawSuccessors.set(edge.source, (rawSuccessors.get(edge.source) ?? new Set()).add(edge.target))
  }
  const successors = new Map<NodeId, NodeId[]>()
  for (const [sourceId, targets] of rawSuccessors) {
    successors.set(
      sourceId,
      [...targets].flatMap(id => {
        const found = nodesById.get(id)
        return found ? [found] : []
      }).sort(compareCanvasNodePosition).map(node => node.id),
    )
  }
  const visited = new Set<NodeId>()
  const ordered: CanvasNode[] = []
  const isReady = (id: NodeId) =>
    !visited.has(id) && [...(predecessors.get(id) ?? [])].every(pred => visited.has(pred))
  const visitFrom = (node: CanvasNode) => {
    if (visited.has(node.id)) return
    visited.add(node.id)
    ordered.push(node)
    for (const nextId of successors.get(node.id) ?? []) {
      const next = nodesById.get(nextId)
      if (next && isReady(nextId)) visitFrom(next)
    }
  }
  while (ordered.length < byPosition.length) {
    const start = byPosition.find(node => isReady(node.id))
      ?? byPosition.find(node => !visited.has(node.id))
    if (!start) break
    visitFrom(start)
  }
  return ordered
}

/**
 * 为同名非空镜头标题追加递增序号，单一标题保持原样，避免与已有标题重名。
 * @param titles - 按播放或选片顺序排列的原始标题。
 * @returns 区分同名项后的标题数组；空白标题返回 undefined 以便界面按语言回退。
 */
export function disambiguateShotTitles(titles: readonly (string | undefined)[]): (string | undefined)[] {
  const trimmed = titles.map(title => {
    const clean = title?.trim()
    return clean ? clean : undefined
  })
  const counts = new Map<string, number>()
  for (const title of trimmed) {
    if (title !== undefined) counts.set(title, (counts.get(title) ?? 0) + 1)
  }
  const used = new Set<string>()
  for (const [title, count] of counts) {
    if (count === 1) used.add(title)
  }
  const nextIndex = new Map<string, number>()
  return trimmed.map(title => {
    if (title === undefined || (counts.get(title) ?? 0) <= 1) return title
    let seq = (nextIndex.get(title) ?? 0) + 1
    while (used.has(`${title} ${String(seq)}`)) seq += 1
    nextIndex.set(title, seq)
    const numbered = `${title} ${String(seq)}`
    used.add(numbered)
    return numbered
  })
}

/**
 * 从画布排序后的节点收集视频和音频的可读标题及来源节点，供剪辑素材导出复用。
 * @param ctx - 提供画布服务的 Host 上下文。
 * @param canvasId - 当前成片关联的画布 ID。
 * @returns 画布标题与媒体 ID 到来源标签的映射。
 */
export function resolveCanvasMediaLabels(
  ctx: Pick<Context, 'canvas'>,
  canvasId: CanvasId,
): { readonly canvasTitle: string; readonly labels: Map<MediaObjectId, readonly CanvasComposeMediaLabel[]> } {
  const meta = ctx.canvas.get(canvasId)
  const orderedNodes = orderCanvasComposeNodes(ctx.canvas.read(canvasId))
  const labels = new Map<MediaObjectId, CanvasComposeMediaLabel[]>()
  const seenNodeMedia = new Set<string>()
  const record = (mediaId: MediaObjectId, title: string | undefined, nodeId?: NodeId) => {
    const dedupeKey = `${mediaId}:${nodeId ?? ''}`
    if (seenNodeMedia.has(dedupeKey)) return
    seenNodeMedia.add(dedupeKey)
    const clean = title?.trim()
    const list = labels.get(mediaId) ?? []
    list.push({ ...(clean ? { title: clean } : {}), ...(nodeId ? { nodeId } : {}) })
    labels.set(mediaId, list)
  }
  for (const { id: nodeId, data } of orderedNodes) {
    if (data.nodeType === 'video_generation') {
      for (const mediaId of effectiveOutput(data.mediaView) ?? []) record(mediaId, data.title, nodeId)
    } else if (data.nodeType === 'local_upload' && data.media) {
      record(data.media.mediaObjectId, data.title || data.media.name, nodeId)
    }
  }
  for (const { id: nodeId, data } of orderedNodes) {
    if (data.nodeType === 'video_generation') {
      for (const version of data.mediaView.versions) {
        for (const mediaId of version.mediaIds) record(mediaId, data.title, nodeId)
      }
      const references = data.mediaSlots.referenceAudios ?? []
      for (const { source, order } of references) {
        if (source.type !== 'media_object') continue
        const title = references.length === 1 ? data.title : `${data.title} · ${String(order + 1)}`
        record(source.mediaObjectId, title, nodeId)
      }
    } else if (data.nodeType === 'local_upload') {
      for (const version of data.uploadHistory?.versions ?? []) {
        record(version.mediaObjectId, data.title || version.name, nodeId)
      }
    }
  }
  return { canvasTitle: meta.title, labels }
}

/** planCut 输出的单条镜头来源与选版元数据。 */
export type PlannedCutShot = Pick<PlannedShot, 'itemIndex' | 'shotIndex' | 'nodeId' | 'mediaId' | 'selected'> & {
  readonly title?: string
  readonly shotId?: ShotId
}

/** planCut 输出的剪辑清单与镜头序列。 */
export interface PlannedCutResult {
  readonly edl: EditList
  readonly shots: readonly PlannedCutShot[]
  readonly durationMs: number
}

function labelCut(edl: EditList, rawShots: readonly PlannedCutShot[], durationMs: number): PlannedCutResult {
  const titles = disambiguateShotTitles(rawShots.map(shot => shot.title))
  const shots = rawShots.map(({ title: _original, ...shot }, index) => {
    const title = titles[index]
    return { ...shot, ...(title && { title }) }
  })
  const clips = edl.clips.map((clip, index) => {
    const shot = shots[index]
    if (shot?.mediaId !== clip.mediaId) return clip
    return { ...clip, nodeId: shot.nodeId, ...(shot.title && { title: shot.title }) }
  })
  return { edl: { ...edl, clips }, shots, durationMs }
}

/**
 * @param ctx - Host 画布、媒体库和分镜规划器。
 * @param input - 目标画布与规划选项。指定镜号或接缝要求时必须使用分镜。
 * @returns 固定媒体版本的剪辑清单与来源节点。
 */
export function planCut(ctx: Context, input: PlanComposeInput & { canvasId: CanvasId; fromCanvas?: boolean }): PlannedCutResult {
  const { canvasId, scope, fromCanvas, ...options } = input
  const byShot = options.shotIds || options.requireConfirmedSeams || options.documentId
  if (byShot || (!fromCanvas && scope.kind === 'project')) {
    const planned = ctx.composePlanner.plan({ scope, canvasId, ...options })
    return labelCut(planned.edl, planned.shots, planned.durationMs)
  }
  const meta = ctx.canvas.get(canvasId)
  if (scope.kind === 'project' ? meta.projectId !== scope.id : meta.projectId || canvasId !== scope.id) {
    throw new ComposePlannerError('HUA_COMPOSE_PLANNER_NOT_FOUND')
  }
  const clips: Cut[] = []
  const rawShots: PlannedCutShot[] = []
  let size: EditList['output']['size'] = '1920x1080'
  for (const { id: nodeId, data } of orderCanvasComposeNodes(ctx.canvas.read(canvasId))) {
    const outputs = data.nodeType === 'video_generation' ? effectiveOutput(data.mediaView)
      : data.nodeType === 'local_upload' && data.media?.kind === 'video' ? [data.media.mediaObjectId] : undefined
    for (const mediaId of outputs ?? []) {
      let media: MediaObject | undefined
      try {
        media = ctx.mediaStore.get(mediaId)
      } catch (error) {
        if (error instanceof MediaError) continue
        throw error
      }
      if (media?.status !== 'ready' || !media.mime.startsWith('video/') || !media.durationMs) continue
      const itemIndex = clips.length
      if (itemIndex === 0) size = inferOutputSize(media)
      rawShots.push({ itemIndex, shotIndex: itemIndex + 1, nodeId, mediaId, title: data.title,
        selected: data.nodeType === 'video_generation' && !!data.mediaView.selected })
      clips.push({ mediaId, inMs: 0, outMs: media.durationMs, audio: 'keep', dissolveMs: 0 })
    }
  }
  if (!clips.length) throw new ComposePlannerError('HUA_COMPOSE_PLANNER_MEDIA_UNAVAILABLE')
  const edl: EditList = { version: 1, clips, tracks: [], captions: [], output: { size, fps: 30, format: 'mp4' } }
  return labelCut(edl, rawShots, timelineDurationMs(clips))
}

function resolveOutputSource(
  node: VideoGenerationNode,
  mediaId: MediaObjectId,
): { readonly selected: boolean; readonly taskId: GenTaskId | undefined } {
  const { selected, versions } = node.data.mediaView
  if (selected) {
    const version = versions.find(item => item.taskId === selected.taskId)
    if (version?.mediaIds[selected.index] === mediaId) {
      return { selected: true, taskId: selected.taskId }
    }
  }
  const latest = versions.at(-1)
  if (latest?.mediaIds.includes(mediaId)) {
    return { selected: false, taskId: latest.taskId }
  }
  return { selected: false, taskId: undefined }
}

/**
 * 从 canvas_plan_projections 读取指定画布与分镜文档的镜号到节点映射。
 * 当数据库尚未执行画布投影迁移时返回空映射，不抛出存储错误。
 * @param db - Host SQLite 数据库句柄。
 * @param canvasId - 目标画布 ID。
 * @param documentId - 分镜文档 ID。
 * @returns 按镜号归组的画布节点 ID 映射。
 */
export function readCanvasPlanShotBindings(
  db: HuaDb,
  canvasId: CanvasId,
  documentId: DocumentId,
): Map<ShotId, NodeId[]> {
  return db.read(session => {
    const table = session.get(
      "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'canvas_plan_projections'",
    )
    const bindings = new Map<ShotId, NodeId[]>()
    if (!table) return bindings

    const rows = session.all(
      'SELECT projection_key, node_id FROM canvas_plan_projections WHERE canvas_id = ? AND document_id = ?',
      [canvasId, documentId],
    )
    const prefix = `shot:${documentId}:`
    for (const row of rows) {
      if (typeof row.projection_key !== 'string' || typeof row.node_id !== 'string') continue
      let parsedKey: unknown
      try {
        parsedKey = JSON.parse(row.projection_key)
      } catch (_parseError) {
        // 忽略非标准投影键行，由上层按缺镜或显式绑定处理。
        continue
      }
      if (!Array.isArray(parsedKey) || typeof parsedKey[0] !== 'string' || typeof parsedKey[1] !== 'string') {
        continue
      }
      if (!parsedKey[0].startsWith(prefix)) continue
      const parsedShotId = ShotIdSchema.safeParse(parsedKey[0].slice(prefix.length))
      const parsedNodeId = NodeIdSchema.safeParse(row.node_id)
      if (!parsedShotId.success || !parsedNodeId.success) continue
      const existing = bindings.get(parsedShotId.data) ?? []
      if (!existing.includes(parsedNodeId.data)) existing.push(parsedNodeId.data)
      bindings.set(parsedShotId.data, existing)
    }
    return bindings
  })
}

function resolveDocument(services: ComposePlannerServices, input: PlanComposeInput): DocumentContent {
  let documentId = input.documentId
  if (!documentId) {
    const docs = services.documents.list(input.scope, { kind: 'storyboard' })
    if (docs.length === 0) {
      throw new ComposePlannerError('HUA_COMPOSE_PLANNER_NOT_FOUND', {
        issues: [{ reason: 'missing_node', message: '当前作用域下没有分镜文档。' }],
      })
    }
    if (docs.length > 1) {
      throw new ComposePlannerError('HUA_COMPOSE_PLANNER_AMBIGUOUS', {
        issues: [{
          reason: 'multiple_storyboards',
          candidateDocumentIds: docs.map(doc => doc.id),
          message: '当前作用域下存在多份分镜文档，请明确指定 documentId。',
        }],
      })
    }
    const first = docs[0]
    if (!first) {
      throw new ComposePlannerError('HUA_COMPOSE_PLANNER_NOT_FOUND', {
        issues: [{ reason: 'missing_node', message: '当前作用域下没有分镜文档。' }],
      })
    }
    documentId = first.id
  }

  let content: DocumentContent
  try {
    content = services.documents.read(
      documentId,
      input.documentVersion !== undefined ? { version: input.documentVersion } : undefined,
    )
  } catch (cause) {
    if (cause instanceof DocumentError && (
      cause.code === 'HUA_DOC_NOT_FOUND' || cause.code === 'HUA_DOC_VERSION_NOT_FOUND'
    )) {
      throw new ComposePlannerError('HUA_COMPOSE_PLANNER_NOT_FOUND', { cause })
    }
    throw cause
  }

  if (!sameScope(content.document.scope, input.scope)) {
    throw new ComposePlannerError('HUA_COMPOSE_PLANNER_NOT_FOUND')
  }
  if (content.document.kind !== 'storyboard') {
    throw new ComposePlannerError('HUA_COMPOSE_PLANNER_INVALID_STORYBOARD', {
      issues: [{ reason: 'invalid_edl', message: '目标文档不是分镜文档（kind !== storyboard）。' }],
    })
  }
  return content
}

function resolveCanvas(services: ComposePlannerServices, input: PlanComposeInput): CanvasSnapshot {
  let canvasId: CanvasId
  if (input.scope.kind === 'canvas') {
    if (input.canvasId && input.canvasId !== input.scope.id) {
      throw new ComposePlannerError('HUA_COMPOSE_PLANNER_NOT_FOUND')
    }
    canvasId = input.scope.id
  } else if (input.canvasId) {
    canvasId = input.canvasId
  } else {
    const canvases = services.canvas.list({ projectId: input.scope.id })
    if (canvases.length === 0) {
      throw new ComposePlannerError('HUA_COMPOSE_PLANNER_NOT_FOUND', {
        issues: [{ reason: 'missing_node', message: '当前项目下没有可用画布。' }],
      })
    }
    if (canvases.length > 1) {
      throw new ComposePlannerError('HUA_COMPOSE_PLANNER_AMBIGUOUS', {
        issues: [{
          reason: 'multiple_canvases',
          candidateCanvasIds: canvases.map(item => item.id),
          message: '当前项目下存在多张画布，请明确指定 canvasId。',
        }],
      })
    }
    const firstCanvas = canvases[0]
    if (!firstCanvas) {
      throw new ComposePlannerError('HUA_COMPOSE_PLANNER_NOT_FOUND', {
        issues: [{ reason: 'missing_node', message: '当前项目下没有可用画布。' }],
      })
    }
    canvasId = firstCanvas.id
  }

  try {
    const meta = services.canvas.get(canvasId)
    const allowed = input.scope.kind === 'project'
      ? meta.projectId === input.scope.id
      : meta.projectId === undefined && meta.id === input.scope.id
    if (!allowed) throw new ComposePlannerError('HUA_COMPOSE_PLANNER_NOT_FOUND')
    return services.canvas.read(canvasId)
  } catch (cause) {
    if (cause instanceof ComposePlannerError) throw cause
    if (cause instanceof CanvasError && cause.code === 'HUA_CANVAS_NOT_FOUND') {
      throw new ComposePlannerError('HUA_COMPOSE_PLANNER_NOT_FOUND', { cause })
    }
    throw cause
  }
}

function receiptBindings(
  receipt: InsertPlanResult | undefined,
  canvasId: CanvasId,
  documentId: DocumentId,
  nodesById: ReadonlyMap<NodeId, CanvasNode>,
): Map<ShotId, NodeId[]> {
  const map = new Map<ShotId, NodeId[]>()
  if (!receipt) return map
  if (receipt.canvasId !== canvasId) {
    throw new ComposePlannerError('HUA_COMPOSE_PLANNER_INVALID_INPUT', {
      issues: [{ reason: 'invalid_edl', message: 'planReceipt 指向的画布与目标 canvasId 不一致。' }],
    })
  }
  for (const item of receipt.items) {
    if (item.identity.documentId !== documentId) continue
    const videoIds = dedupeIds(
      item.nodes
        .map(node => node.nodeId)
        .filter(nodeId => isVideoNode(nodesById.get(nodeId))),
    )
    if (videoIds.length > 0) {
      const existing = map.get(item.identity.shotId) ?? []
      map.set(item.identity.shotId, dedupeIds([...existing, ...videoIds]))
    }
  }
  return map
}

function resolveCandidateNodes(
  shotId: ShotId,
  snapshot: CanvasSnapshot,
  nodesById: ReadonlyMap<NodeId, CanvasNode>,
  explicitNodes: PlanComposeInput['shotNodes'],
  fromReceipt: ReadonlyMap<ShotId, readonly NodeId[]>,
  fromStore: ReadonlyMap<ShotId, readonly NodeId[]> | undefined,
): { readonly explicit: boolean; readonly nodeIds: readonly NodeId[] } {
  if (explicitNodes && Object.prototype.hasOwnProperty.call(explicitNodes, shotId)) {
    const raw = explicitNodes[shotId]
    const list = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw]
    return { explicit: true, nodeIds: dedupeIds(list) }
  }
  const receiptIds = fromReceipt.get(shotId)
  if (receiptIds && receiptIds.length > 0) {
    return { explicit: false, nodeIds: receiptIds }
  }
  const storedIds = fromStore?.get(shotId)
  if (storedIds && storedIds.length > 0) {
    const videoIds = dedupeIds(storedIds.filter(nodeId => isVideoNode(nodesById.get(nodeId))))
    if (videoIds.length > 0) return { explicit: false, nodeIds: videoIds }
  }
  const fallbackIds = snapshot.nodes
    .filter(node => isVideoNode(node) && matchesShotIdToken(node.data.title, shotId))
    .map(node => node.id)
  return { explicit: false, nodeIds: dedupeIds(fallbackIds) }
}

function validateAudioTracks(
  services: ComposePlannerServices,
  tracks: EditList['tracks'] | undefined,
): void {
  if (!tracks?.length) return
  const mediaIssues: ComposePlanIssue[] = []
  const rangeIssues: ComposePlanIssue[] = []
  for (const [itemIndex, track] of tracks.entries()) {
    const media = services.media(track.mediaId)
    if (!media) {
      mediaIssues.push({ reason: 'media_missing', itemIndex, mediaId: track.mediaId, message: `音轨 #${itemIndex} 媒体不存在。` })
      continue
    }
    if (media.status !== 'ready') {
      mediaIssues.push({ reason: 'media_not_ready', itemIndex, mediaId: track.mediaId, message: `音轨 #${itemIndex} 媒体未就绪（${media.status}）。` })
      continue
    }
    if (!media.mime.startsWith('audio/')) {
      mediaIssues.push({ reason: 'media_wrong_kind', itemIndex, mediaId: track.mediaId, message: `音轨 #${itemIndex} 不是音频素材（${media.mime}）。` })
      continue
    }
    if (media.durationMs === null || !Number.isSafeInteger(media.durationMs) || media.durationMs <= 0) {
      mediaIssues.push({ reason: 'media_invalid_duration', itemIndex, mediaId: track.mediaId, message: `音轨 #${itemIndex} 缺少有效音频时长。` })
      continue
    }
    if (!Number.isSafeInteger(track.inMs) || !Number.isSafeInteger(track.outMs) || track.inMs < 0 || track.inMs >= track.outMs || track.outMs > media.durationMs) {
      rangeIssues.push({ reason: 'invalid_clip_range', itemIndex, mediaId: track.mediaId, message: `音轨 #${itemIndex} 的裁剪区间超出音频时长。` })
    }
  }
  if (mediaIssues.length > 0) {
    throw new ComposePlannerError('HUA_COMPOSE_PLANNER_MEDIA_UNAVAILABLE', { issues: mediaIssues })
  }
  if (rangeIssues.length > 0) {
    throw new ComposePlannerError('HUA_COMPOSE_PLANNER_INVALID_INPUT', { issues: rangeIssues })
  }
}

/**
 * 创建与具体存储解耦的成片规划服务实例。
 * @param services - 分镜文档、画布、流程选版与媒体只读服务。
 * @returns 可直接调用或注入 ctx.composePlanner 的服务实例。
 */
export function createComposePlanner(services: ComposePlannerServices): ComposePlanner {
  return {
    plan(input: PlanComposeInput): ComposePlan {
      const documentContent = resolveDocument(services, input)
      const parsed = parseStoryboardDocument(documentContent.content)
      if (!parsed.ok || parsed.shots.length === 0) {
        if (
          parsed.shots.length > 0
          && parsed.errors.length > 0
          && parsed.errors.every(error => error.code === 'invalid_predecessor')
        ) {
          throw new ComposePlannerError('HUA_COMPOSE_PLANNER_AMBIGUOUS', {
            issues: parsed.errors.map(error => {
              const matchedShot = error.shotIndex !== undefined ? parsed.shots[error.shotIndex] : undefined
              return {
                reason: 'unread_continuation' as const,
                ...(error.shotIndex !== undefined && { itemIndex: error.shotIndex }),
                ...(matchedShot && { shotIndex: matchedShot.index }),
                ...(error.shotId && { shotId: error.shotId }),
                message: error.message,
              }
            }),
          })
        }
        const issues: ComposePlanIssue[] = parsed.errors.length > 0
          ? parsed.errors.map(error => ({
            reason: error.code === 'missing_shot_id' ? 'missing_shot_id' : 'invalid_edl',
            ...(error.shotIndex !== undefined && { itemIndex: error.shotIndex }),
            ...(error.shotId && { shotId: error.shotId }),
            message: error.message,
          }))
          : [{ reason: 'invalid_edl', message: '分镜文档中不包含可合成的镜头。' }]
        throw new ComposePlannerError('HUA_COMPOSE_PLANNER_INVALID_STORYBOARD', { issues })
      }

      type IdentifiedShot = StoryboardDocumentShot & { readonly shotId: ShotId }
      const identifiedShots: IdentifiedShot[] = []
      const shotsById = new Map<ShotId, IdentifiedShot>()
      for (const [index, shot] of parsed.shots.entries()) {
        if (!shot.shotId) {
          throw new ComposePlannerError('HUA_COMPOSE_PLANNER_INVALID_STORYBOARD', {
            itemIndex: index,
            issues: [{
              reason: 'missing_shot_id',
              itemIndex: index,
              shotIndex: shot.index,
              message: `第 ${shot.index} 镜缺少稳定镜号。`,
            }],
          })
        }
        const identified: IdentifiedShot = { ...shot, shotId: shot.shotId }
        identifiedShots.push(identified)
        shotsById.set(identified.shotId, identified)
      }

      let orderedShots: IdentifiedShot[]
      if (input.shotIds !== undefined) {
        if (input.shotIds.length === 0) {
          throw new ComposePlannerError('HUA_COMPOSE_PLANNER_INVALID_INPUT', {
            issues: [{ reason: 'invalid_edl', message: 'shotIds 不能为空数组。' }],
          })
        }
        const unknownIssues: ComposePlanIssue[] = []
        orderedShots = []
        for (const [itemIndex, shotId] of input.shotIds.entries()) {
          const found = shotsById.get(shotId)
          if (!found) {
            unknownIssues.push({
              reason: 'unknown_shot',
              itemIndex,
              shotId,
              message: `清单位置 #${itemIndex} 指定的镜号 ${shotId} 不在分镜文档中。`,
            })
          } else {
            orderedShots.push(found)
          }
        }
        if (unknownIssues.length > 0) {
          throw new ComposePlannerError('HUA_COMPOSE_PLANNER_MISSING_SHOTS', { issues: unknownIssues })
        }
      } else {
        orderedShots = [...identifiedShots]
      }

      if (orderedShots.length > MAX_EDL_CLIPS) {
        throw new ComposePlannerError('HUA_COMPOSE_PLANNER_INVALID_INPUT', {
          itemIndex: MAX_EDL_CLIPS,
          issues: [{
            reason: 'invalid_edl',
            itemIndex: MAX_EDL_CLIPS,
            message: `EDL v1 最多支持 ${MAX_EDL_CLIPS} 段视频，当前包含 ${orderedShots.length} 段。`,
          }],
        })
      }

      const unreadIssues: ComposePlanIssue[] = []
      for (const [itemIndex, shot] of orderedShots.entries()) {
        if (!shot.unreadContinuation) continue
        unreadIssues.push({
          reason: 'unread_continuation',
          itemIndex,
          shotIndex: shot.index,
          ...(shot.shotId && { shotId: shot.shotId }),
          message: `第 ${shot.index} 镜存在无法确认的接续声明：${shot.unreadContinuation.written}`,
        })
      }
      if (unreadIssues.length > 0) {
        throw new ComposePlannerError('HUA_COMPOSE_PLANNER_AMBIGUOUS', { issues: unreadIssues })
      }

      const snapshot = resolveCanvas(services, input)
      const nodesById = new Map(snapshot.nodes.map(node => [node.id, node]))
      const fromReceipt = receiptBindings(input.planReceipt, snapshot.id, documentContent.document.id, nodesById)
      const fromStore = services.shotBindings?.(snapshot.id, documentContent.document.id)

      const ambiguityIssues: ComposePlanIssue[] = []
      const missingIssues: ComposePlanIssue[] = []
      const mediaIssues: ComposePlanIssue[] = []
      const resolvedShots: ResolvedShot[] = []

      // 为全部文档内镜号缓存单一视频节点映射，便于校验接续边目标是否与分镜一致。
      const storyboardNodeByShot = new Map<ShotId, NodeId>()
      const shotIdsByNode = new Map<NodeId, ShotId[]>()
      for (const shot of identifiedShots) {
        const candidate = resolveCandidateNodes(shot.shotId, snapshot, nodesById, input.shotNodes, fromReceipt, fromStore)
        const onlyNodeId = candidate.nodeIds.length === 1 ? candidate.nodeIds[0] : undefined
        if (onlyNodeId) {
          const node = nodesById.get(onlyNodeId)
          if (isVideoNode(node)) {
            storyboardNodeByShot.set(shot.shotId, node.id)
            const list = shotIdsByNode.get(node.id) ?? []
            list.push(shot.shotId)
            shotIdsByNode.set(node.id, list)
          }
        }
      }

      for (const [itemIndex, shot] of orderedShots.entries()) {
        const { shotId } = shot
        const candidate = resolveCandidateNodes(shotId, snapshot, nodesById, input.shotNodes, fromReceipt, fromStore)
        if (candidate.nodeIds.length === 0) {
          missingIssues.push({
            reason: 'missing_node',
            itemIndex,
            shotIndex: shot.index,
            shotId,
            message: `清单位置 #${itemIndex}（第 ${shot.index} 镜 ${shotId}）在画布上缺少视频节点。`,
          })
          continue
        }
        if (candidate.nodeIds.length > 1) {
          ambiguityIssues.push({
            reason: 'multiple_nodes',
            itemIndex,
            shotIndex: shot.index,
            shotId,
            candidateNodeIds: candidate.nodeIds,
            message: `清单位置 #${itemIndex}（第 ${shot.index} 镜 ${shotId}）匹配到多个视频节点，请明确绑定。`,
          })
          continue
        }

        const [nodeId] = candidate.nodeIds
        if (!nodeId) continue
        const node = nodesById.get(nodeId)
        if (!node) {
          missingIssues.push({
            reason: 'missing_node',
            itemIndex,
            shotIndex: shot.index,
            shotId,
            nodeId,
            message: `清单位置 #${itemIndex}（第 ${shot.index} 镜 ${shotId}）绑定的节点 ${nodeId} 不在画布中。`,
          })
          continue
        }
        if (!isVideoNode(node)) {
          missingIssues.push({
            reason: 'invalid_node_type',
            itemIndex,
            shotIndex: shot.index,
            shotId,
            nodeId,
            message: `清单位置 #${itemIndex}（第 ${shot.index} 镜 ${shotId}）绑定的节点不是视频生成节点。`,
          })
          continue
        }

        const outputs = services.flows.effectiveOutput(snapshot.id, node.id)
        if (!outputs || outputs.length === 0) {
          missingIssues.push({
            reason: 'missing_output',
            itemIndex,
            shotIndex: shot.index,
            shotId,
            nodeId: node.id,
            message: `清单位置 #${itemIndex}（第 ${shot.index} 镜 ${shotId}）尚未产出有效视频版本。`,
          })
          continue
        }
        if (outputs.length > 1) {
          ambiguityIssues.push({
            reason: 'multiple_outputs',
            itemIndex,
            shotIndex: shot.index,
            shotId,
            nodeId: node.id,
            candidateMediaIds: [...outputs],
            message: `清单位置 #${itemIndex}（第 ${shot.index} 镜 ${shotId}）最新成功版本含多个视频且未选版，请先选定版本。`,
          })
          continue
        }

        const [mediaId] = outputs
        if (!mediaId) continue
        const media = services.media(mediaId)
        if (!media) {
          mediaIssues.push({
            reason: 'media_missing',
            itemIndex,
            shotIndex: shot.index,
            shotId,
            nodeId: node.id,
            mediaId,
            message: `清单位置 #${itemIndex}（第 ${shot.index} 镜 ${shotId}）选定的媒体 ${mediaId} 不存在。`,
          })
          continue
        }
        if (media.status !== 'ready') {
          mediaIssues.push({
            reason: 'media_not_ready',
            itemIndex,
            shotIndex: shot.index,
            shotId,
            nodeId: node.id,
            mediaId,
            message: `清单位置 #${itemIndex}（第 ${shot.index} 镜 ${shotId}）选定的媒体未就绪（${media.status}）。`,
          })
          continue
        }
        if (!media.mime.startsWith('video/')) {
          mediaIssues.push({
            reason: 'media_wrong_kind',
            itemIndex,
            shotIndex: shot.index,
            shotId,
            nodeId: node.id,
            mediaId,
            message: `清单位置 #${itemIndex}（第 ${shot.index} 镜 ${shotId}）选定的媒体不是视频（${media.mime}）。`,
          })
          continue
        }
        if (media.durationMs === null || !Number.isSafeInteger(media.durationMs) || media.durationMs <= 0) {
          mediaIssues.push({
            reason: 'media_invalid_duration',
            itemIndex,
            shotIndex: shot.index,
            shotId,
            nodeId: node.id,
            mediaId,
            message: `清单位置 #${itemIndex}（第 ${shot.index} 镜 ${shotId}）选定的视频缺少有效时长。`,
          })
          continue
        }

        const source = resolveOutputSource(node, mediaId)
        resolvedShots.push({
          itemIndex,
          shot,
          shotId,
          node,
          mediaId,
          taskId: source.taskId,
          selected: source.selected,
          media: { ...media, durationMs: media.durationMs },
        })
      }

      if (ambiguityIssues.length > 0) {
        throw new ComposePlannerError('HUA_COMPOSE_PLANNER_AMBIGUOUS', { issues: ambiguityIssues })
      }
      if (missingIssues.length > 0) {
        throw new ComposePlannerError('HUA_COMPOSE_PLANNER_MISSING_SHOTS', { issues: missingIssues })
      }
      if (mediaIssues.length > 0) {
        throw new ComposePlannerError('HUA_COMPOSE_PLANNER_MEDIA_UNAVAILABLE', { issues: mediaIssues })
      }

      const incomingContinuation = new Map<NodeId, NodeId>()
      for (const edge of snapshot.edges) {
        if (edge.kind === 'continuation') incomingContinuation.set(edge.target, edge.source)
      }

      const seamConflictIssues: ComposePlanIssue[] = []
      const unconfirmedSeamIssues: ComposePlanIssue[] = []
      const seamDrafts: Array<{
        readonly itemIndex: number
        readonly shotId: ShotId
        readonly continuesShotId: ShotId
        readonly previousItemIndex?: number
        readonly status: SeamStatus
        readonly opensOnContinuedTail: boolean
        readonly tailOffsetMs?: number
      }> = []
      const seamByIndex = new Map<number, typeof seamDrafts[number]>()

      for (const [itemIndex, current] of resolvedShots.entries()) {
        const declaredShotId = current.shot.continues?.shotId
        const edgeSourceNodeId = incomingContinuation.get(current.node.id)
        if (declaredShotId && edgeSourceNodeId) {
          const expectedNodeId = storyboardNodeByShot.get(declaredShotId)
          if (expectedNodeId && expectedNodeId !== edgeSourceNodeId) {
            seamConflictIssues.push({
              reason: 'seam_conflict',
              itemIndex,
              shotIndex: current.shot.index,
              shotId: current.shotId,
              nodeId: current.node.id,
              candidateNodeIds: [expectedNodeId, edgeSourceNodeId],
              message: `清单位置 #${itemIndex}（${current.shotId}）分镜声明接续 ${declaredShotId}，但画布接续边连自其他节点。`,
            })
            continue
          }
        }

        let continuesShotId = declaredShotId
        if (!continuesShotId && edgeSourceNodeId) {
          const matchedShots = shotIdsByNode.get(edgeSourceNodeId) ?? []
          if (matchedShots.length > 1) {
            seamConflictIssues.push({
              reason: 'seam_conflict',
              itemIndex,
              shotIndex: current.shot.index,
              shotId: current.shotId,
              nodeId: current.node.id,
              message: `清单位置 #${itemIndex}（${current.shotId}）的画布接续前驱节点对应多个镜号，接缝归属存在歧义。`,
            })
            continue
          }
          continuesShotId = matchedShots[0]
        }
        if (!continuesShotId) continue

        const previous = itemIndex > 0 ? resolvedShots[itemIndex - 1] : undefined
        if (!previous || previous.shotId !== continuesShotId) {
          const draft = {
            itemIndex,
            shotId: current.shotId,
            continuesShotId,
            status: 'non_adjacent' as const,
            opensOnContinuedTail: false,
          }
          seamDrafts.push(draft)
          seamByIndex.set(itemIndex, draft)
          continue
        }

        const currentHint = input.seamHints?.[current.shotId]
        const previousHint = input.seamHints?.[previous.shotId]
        let opensOnContinuedTail = false
        let status: SeamStatus = 'unconfirmed'

        if (currentHint?.opensOnContinuedTail !== undefined) {
          opensOnContinuedTail = currentHint.opensOnContinuedTail
          status = opensOnContinuedTail ? 'aligned' : 'unconfirmed'
        } else if (edgeSourceNodeId !== previous.node.id) {
          opensOnContinuedTail = false
          status = 'not_continued_on_canvas'
        } else {
          const state = services.flows.nodeState(snapshot.id, current.node.id)
          if (
            state
            && state.status === 'succeeded'
            && current.taskId !== undefined
            && state.genTaskId === current.taskId
          ) {
            if (state.stale === true) {
              opensOnContinuedTail = false
              status = 'stale_predecessor'
            } else if (state.stale === false) {
              opensOnContinuedTail = true
              status = 'aligned'
            }
          }
        }

        if (input.requireConfirmedSeams && !opensOnContinuedTail) {
          unconfirmedSeamIssues.push({
            reason: status === 'stale_predecessor' ? 'stale_predecessor' : 'unconfirmed_seam',
            itemIndex,
            shotIndex: current.shot.index,
            shotId: current.shotId,
            nodeId: current.node.id,
            message: status === 'stale_predecessor'
              ? `清单位置 #${itemIndex}（${current.shotId}）接续的前驱 ${continuesShotId} 已换版，接缝未重新生成。`
              : `清单位置 #${itemIndex}（${current.shotId}）无法确认其当前版本以 ${continuesShotId} 的当前尾帧开场。`,
          })
          continue
        }

        const draft = {
          itemIndex,
          shotId: current.shotId,
          continuesShotId,
          previousItemIndex: itemIndex - 1,
          status,
          opensOnContinuedTail,
          ...(previousHint?.tailOffsetMs !== undefined && { tailOffsetMs: previousHint.tailOffsetMs }),
        }
        seamDrafts.push(draft)
        seamByIndex.set(itemIndex, draft)
      }

      if (seamConflictIssues.length > 0) {
        throw new ComposePlannerError('HUA_COMPOSE_PLANNER_AMBIGUOUS', { issues: seamConflictIssues })
      }
      if (unconfirmedSeamIssues.length > 0) {
        throw new ComposePlannerError('HUA_COMPOSE_PLANNER_UNCONFIRMED_SEAM', { issues: unconfirmedSeamIssues })
      }

      const junctionTrims = computeJunctionTrims(resolvedShots.map((item, index) => {
        const seam = seamByIndex.get(index)
        const tailOffsetMs = input.seamHints?.[item.shotId]?.tailOffsetMs
        return {
          shotId: item.shotId,
          durationMs: item.media.durationMs,
          fps: item.media.fps,
          ...(seam && { continuesShotId: seam.continuesShotId, opensOnContinuedTail: seam.opensOnContinuedTail }),
          ...(tailOffsetMs !== undefined && { tailOffsetMs }),
        }
      }))

      const defaultAudio = input.defaultAudio ?? 'keep'
      const clips: Cut[] = []
      const rangeIssues: ComposePlanIssue[] = []
      for (const [itemIndex, item] of resolvedShots.entries()) {
        const trim = junctionTrims[itemIndex]
        const override = input.clipOptions?.[item.shotId]
        const inMs = override?.inMs ?? trim?.inMs ?? 0
        const outMs = override?.outMs ?? trim?.outMs ?? item.media.durationMs
        const audio = override?.audio ?? defaultAudio
        const dissolveMs = override?.dissolveMs ?? 0
        if (
          !Number.isSafeInteger(inMs)
          || !Number.isSafeInteger(outMs)
          || inMs < 0
          || inMs >= outMs
          || outMs > item.media.durationMs
        ) {
          rangeIssues.push({
            reason: 'invalid_clip_range',
            itemIndex,
            shotIndex: item.shot.index,
            shotId: item.shotId,
            nodeId: item.node.id,
            mediaId: item.mediaId,
            message: `清单位置 #${itemIndex}（${item.shotId}）的裁剪区间 [${inMs}, ${outMs}) 超出原件时长 ${item.media.durationMs}ms。`,
          })
          continue
        }
        clips.push({ mediaId: item.mediaId, inMs, outMs, audio, dissolveMs })
      }
      if (rangeIssues.length > 0) {
        throw new ComposePlannerError('HUA_COMPOSE_PLANNER_INVALID_INPUT', { issues: rangeIssues })
      }

      validateAudioTracks(services, input.tracks)

      const edlCandidate = {
        version: 1 as const,
        clips: clips.map(clip => ({ ...clip })),
        tracks: (input.tracks ?? []).map(track => ({ ...track })),
        captions: (input.captions ?? []).map(caption => ({ ...caption })),
        output: {
          size: input.outputSize ?? inferOutputSize(resolvedShots[0]?.media),
          fps: 30 as const,
          format: 'mp4' as const,
        },
      }
      const validated = EditListSchema.safeParse(edlCandidate)
      if (!validated.success) {
        const issues: ComposePlanIssue[] = validated.error.issues.map(issue => {
          const itemIndex = typeof issue.path[1] === 'number' ? issue.path[1] : undefined
          return {
            reason: 'invalid_edl',
            ...(itemIndex !== undefined && { itemIndex }),
            message: issue.message,
          }
        })
        throw new ComposePlannerError('HUA_COMPOSE_PLANNER_INVALID_INPUT', {
          issues,
          cause: validated.error,
        })
      }

      const edl = validated.data
      const shots: PlannedShot[] = resolvedShots.map((item, index) => {
        const cut = edl.clips[index]
        if (!cut) throw new RangeError(`Missing validated cut at index ${index}`)
        return {
          itemIndex: index,
          shotIndex: item.shot.index,
          shotId: item.shotId,
          ...(item.shot.title !== undefined && { title: item.shot.title }),
          nodeId: item.node.id,
          mediaId: item.mediaId,
          ...(item.taskId !== undefined && { taskId: item.taskId }),
          selected: item.selected,
          sourceDurationMs: item.media.durationMs,
          sourceFps: item.media.fps,
          cut: { ...cut },
        }
      })

      const seams: PlannedSeam[] = seamDrafts.map(draft => {
        const prevIndex = draft.previousItemIndex
        const prevCut = prevIndex !== undefined ? edl.clips[prevIndex] : undefined
        const currCut = edl.clips[draft.itemIndex]
        const prevTrim = prevIndex !== undefined ? junctionTrims[prevIndex] : undefined
        const currTrim = junctionTrims[draft.itemIndex]
        const expectedPrevOut = prevIndex !== undefined
          ? prevTrim?.outMs ?? resolvedShots[prevIndex]?.media.durationMs
          : undefined
        const expectedCurrIn = currTrim?.inMs ?? 0
        const overridden = draft.status === 'aligned' && (
          (prevCut !== undefined && expectedPrevOut !== undefined && prevCut.outMs !== expectedPrevOut)
          || (prevCut !== undefined && prevCut.dissolveMs > 0)
          || (currCut !== undefined && currCut.inMs !== expectedCurrIn)
        )
        const status: SeamStatus = overridden ? 'overridden' : draft.status
        return {
          itemIndex: draft.itemIndex,
          shotId: draft.shotId,
          continuesShotId: draft.continuesShotId,
          ...(prevIndex !== undefined && { previousItemIndex: prevIndex }),
          status,
          aligned: status === 'aligned',
          ...(prevCut !== undefined && { previousOutMs: prevCut.outMs }),
          ...(currCut !== undefined && { currentInMs: currCut.inMs }),
          ...(draft.tailOffsetMs !== undefined && { tailOffsetMs: draft.tailOffsetMs }),
        }
      })

      return {
        documentId: documentContent.document.id,
        documentVersion: documentContent.version,
        canvasId: snapshot.id,
        canvasSeq: snapshot.seq,
        edl,
        durationMs: timelineDurationMs(edl.clips),
        shots,
        seams,
      }
    },
  }
}

/**
 * 在 Cordis Context 上注册 ctx.composePlanner 服务。
 * @param ctx - 已提供 documents、canvas、flows 与 mediaStore 的 Host Context。
 * @param options - 可选的媒体读取器或镜号映射读取器覆写。
 */
export function provideComposePlanner(ctx: Context, options: ProvideComposePlannerOptions = {}): void {
  const shotBindings = options.shotBindings ?? (
    (canvasId: CanvasId, documentId: DocumentId) => {
      const db = ctx.get('huaDb')
      return db ? readCanvasPlanShotBindings(db, canvasId, documentId) : new Map<ShotId, NodeId[]>()
    }
  )
  const planner = createComposePlanner({
    documents: ctx.documents,
    canvas: ctx.canvas,
    flows: ctx.flows,
    media: options.media ?? (mediaId => ctx.mediaStore.get(mediaId)),
    shotBindings,
  })
  ctx.provide('composePlanner', planner)
}

/** Cordis 插件名称。 */
export const name = 'hua-compose-planner'

/** Cordis 插件声明的必需服务依赖。 */
export const inject = ['documents', 'canvas', 'flows', 'mediaStore']

/**
 * Cordis 插件挂载入口，注册 ctx.composePlanner。
 * @param ctx - Host Context。
 */
export function apply(ctx: Context): void {
  provideComposePlanner(ctx)
}

/** Cordis 插件对象，供 ctx.plugin(composePlannerPlugin) 显式挂载。 */
export const composePlannerPlugin = {
  name,
  inject,
  apply,
} as const
