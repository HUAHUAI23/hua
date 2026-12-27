/** 将画布指定节点或整张画布选用的媒体按分镜或画布顺序导出到会话工作区文件夹，并生成清单。 */

import { beginTransfer } from '@hua/restart-guard'
import { randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { copyFile, link, lstat, open, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context, Logger } from '@deepseek-ai/cordis'
import { ToolArgsError, type GenericCallView, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText, type HuaToolDefinition } from '@hua/agent-kit'
import { CanvasError, type CanvasMeta, type CanvasService, type CanvasSnapshot } from '@hua/canvas'
import { parseStoryboardDocument } from '@hua/chains'
import { readCanvasPlanShotBindings } from '@hua/compose-planner'
import {
  NodeIdSchema, ShotIdSchema,
  type CanvasNode, type ShotId,
} from '@hua/contracts'
import type {} from '@hua/db'
import type {} from '@hua/documents'
import { effectiveOutput } from '@hua/flows'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import { extensions, MediaError, type MediaObject, type MediaStore } from '@hua/media-store'
import { runMediaTransferJob, type MediaTransferProgress } from './job.ts'
import { CanvasMediaToolError, ensureExportDirectory, resolveSessionSandbox } from './sandbox.ts'

/** 导出工具运行期配置子集。 */
export interface ExportMediaToolConfig {
  /** 单次批量导出的最大文件数量。 */
  readonly maxBatchFiles: number
  /** 流式读写块字节数。 */
  readonly ioChunkBytes: number
}

/** 导出清单与结果中的单条媒体元数据（不含任何媒体库内部存储路径）。 */
export interface ExportedCanvasMediaItem {
  readonly index: number
  readonly fileName: string
  readonly nodeId: NodeId
  readonly nodeType: 'video_generation' | 'image_generation' | 'local_upload'
  readonly title: string
  readonly shotId?: string
  readonly episode?: number
  readonly kind: 'video' | 'image' | 'audio'
  readonly mimeType: string
  readonly bytes: number
  readonly durationMs: number | null
  readonly dimensions: { readonly width: number; readonly height: number } | null
  readonly width: number | null
  readonly height: number | null
  readonly fps: number | null
  readonly hasAudio: boolean | null
  readonly prompt: string | null
}

/** 写入导出目标文件夹的 `manifest.json` 结构。 */
export interface CanvasMediaExportManifest {
  readonly schema: 'hua.canvas-media-export.v1'
  readonly version: 1
  readonly canvasId: CanvasId
  readonly canvasTitle: string
  readonly subtitleFile?: 'subtitles.srt'
  readonly order: 'storyboard' | 'canvas'
  readonly exportedAt: string
  readonly totalItems: number
  readonly items: readonly ExportedCanvasMediaItem[]
}

/** `canvas_export_media` 的规范输出对象。 */
export interface CanvasExportMediaResult {
  readonly canvasId: CanvasId
  readonly directory: string
  readonly manifestFile: 'manifest.json'
  readonly subtitleFile?: 'subtitles.srt'
  readonly order: 'storyboard' | 'canvas'
  readonly totalItems: number
  readonly totalBytes: number
  readonly items: readonly ExportedCanvasMediaItem[]
}

type ExportKind = 'video' | 'image' | 'audio'
type MediaBearingNode = Omit<CanvasNode, 'data'> & {
  readonly data: Extract<CanvasNode['data'], { readonly nodeType: 'video_generation' | 'image_generation' | 'local_upload' }>
}

const MANIFEST_FILE_NAME = 'manifest.json'
const SUBTITLE_FILE_NAME = 'subtitles.srt'
const ROW_BAND_TOLERANCE_PX = 40

const nullableInt = { oneOf: [{ type: 'integer' }, { type: 'null' }], required: true } as const
const nullableNum = { oneOf: [{ type: 'number' }, { type: 'null' }], required: true } as const
const nullableBool = { oneOf: [{ type: 'boolean' }, { type: 'null' }], required: true } as const
const nullableStr = { oneOf: [{ type: 'string' }, { type: 'null' }], required: true } as const

const itemSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    index: { type: 'integer', required: true },
    fileName: { type: 'string', required: true },
    nodeId: { type: 'string', required: true },
    nodeType: { type: 'string', required: true, enum: ['video_generation', 'image_generation', 'local_upload'] },
    title: { type: 'string', required: true },
    shotId: { type: 'string' },
    episode: { type: 'integer' },
    kind: { type: 'string', required: true, enum: ['video', 'image', 'audio'] },
    mimeType: { type: 'string', required: true },
    bytes: { type: 'integer', required: true },
    durationMs: nullableInt,
    dimensions: {
      required: true,
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            width: { type: 'integer', required: true },
            height: { type: 'integer', required: true },
          },
        },
        { type: 'null' },
      ],
    },
    width: nullableInt,
    height: nullableInt,
    fps: nullableNum,
    hasAudio: nullableBool,
    prompt: nullableStr,
  },
} as const

const outputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    canvasId: { type: 'string', required: true },
    directory: { type: 'string', required: true },
    manifestFile: { type: 'string', required: true, const: MANIFEST_FILE_NAME },
    subtitleFile: { type: 'string', const: SUBTITLE_FILE_NAME },
    order: { type: 'string', required: true, enum: ['storyboard', 'canvas'] },
    totalItems: { type: 'integer', required: true },
    totalBytes: { type: 'integer', required: true },
    items: { type: 'array', required: true, items: itemSchema },
  },
} as const

function isMediaBearingNode(node: CanvasNode): node is MediaBearingNode {
  return node.data.nodeType === 'video_generation'
    || node.data.nodeType === 'image_generation'
    || node.data.nodeType === 'local_upload'
}

/** 节点当前选用的媒体：生成节点与下游输入取用的输出一致，上传节点取其绑定媒体。 */
function resolveEffectiveMediaIds(node: MediaBearingNode): readonly MediaObjectId[] {
  if (node.data.nodeType === 'local_upload') return node.data.media ? [node.data.media.mediaObjectId] : []
  return effectiveOutput(node.data.mediaView) ?? []
}

function kindForMime(mime: MediaObject['mime']): ExportKind | undefined {
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('audio/')) return 'audio'
  return undefined
}

interface NodeOrderHint {
  readonly episode?: number
  readonly sectionRank?: number
  readonly shotRank?: number
  readonly shotId?: string
  /** 文件名中的镜号，省略时用 `shotId`。 */
  readonly shotLabel?: string
  /** 接续关系与画布位置合并后的次序，每个节点各不相同。 */
  readonly canvasRank: number
}

function extractTitleShotHint(title: string): { readonly shotId: string; readonly shotNumber: number } | undefined {
  const codeMatch = /(?:^|[^A-Za-z0-9])(S\d{1,4}|shot[-_]?\d{1,4})(?:$|[^A-Za-z0-9])/i.exec(title)
  if (codeMatch?.[1]) {
    const token = codeMatch[1]
    const digits = /\d+/.exec(token)?.[0]
    if (digits) {
      const normalized = /^s\d+$/i.test(token) ? token.toUpperCase() : token
      return { shotId: normalized, shotNumber: Number(digits) }
    }
  }
  const zhMatch = /(?:第\s*(\d{1,4})\s*镜|镜头\s*(\d{1,4}))/u.exec(title)
  const numStr = zhMatch?.[1] ?? zhMatch?.[2]
  if (numStr) {
    const num = Number(numStr)
    return { shotId: `S${String(num).padStart(2, '0')}`, shotNumber: num }
  }
  return undefined
}

const SHOT_TOKEN = /\b(S\d{1,4}|shot[-_]\d{1,4})\b/gi

interface StoryboardShot {
  readonly shotId: ShotId
  readonly label?: string
}

interface StoryboardPlacement extends StoryboardShot {
  readonly rank: number
}

/** 按文档顺序列出镜头。没有结构化镜号的文档按出现顺序取 `S01` 这类镜号。 */
function listStoryboardShots(content: string): readonly StoryboardShot[] {
  const structured = parseStoryboardDocument(content).shots.flatMap(({ shotId, index }) =>
    shotId ? [{ shotId, label: `S${String(index).padStart(2, '0')}` }] : [])
  if (structured.length > 0) return structured
  const shotIds = new Set<ShotId>()
  for (const [token] of content.matchAll(SHOT_TOKEN)) {
    const parsed = ShotIdSchema.safeParse(/^s\d/i.test(token) ? token.toUpperCase() : token)
    if (parsed.success) shotIds.add(parsed.data)
  }
  return [...shotIds].map(shotId => ({ shotId }))
}

/**
 * 按分镜文档顺序给镜头排序。节点归属优先取自画布投影记录，没有记录时按标题中的镜号匹配。
 * 文档中已删除的镜头没有分镜顺序，其节点不在结果中。
 */
function readStoryboardShotOrder(
  ctx: Context,
  canvas: Pick<CanvasMeta, 'id' | 'projectId'>,
  nodes: readonly CanvasNode[],
): Map<NodeId, StoryboardPlacement> {
  const result = new Map<NodeId, StoryboardPlacement>()
  const documents = ctx.get('documents')
  if (!documents) return result
  const db = ctx.get('huaDb')
  const present = new Set(nodes.map(node => node.id))
  const scope = canvas.projectId
    ? { kind: 'project' as const, id: canvas.projectId }
    : { kind: 'canvas' as const, id: canvas.id }
  let rank = 0
  for (const { id: documentId } of documents.list(scope, { kind: 'storyboard' })) {
    const bindings = db ? readCanvasPlanShotBindings(db, canvas.id, documentId) : new Map<ShotId, NodeId[]>()
    for (const shot of listStoryboardShots(documents.read(documentId).content)) {
      rank += 1
      const bound = bindings.get(shot.shotId)
        ?? nodes.filter(node => [...node.data.title.matchAll(SHOT_TOKEN)]
          .some(([token]) => token.toLowerCase() === shot.shotId.toLowerCase())).map(node => node.id)
      for (const nodeId of bound) {
        if (present.has(nodeId) && !result.has(nodeId)) result.set(nodeId, { ...shot, rank })
      }
    }
  }
  return result
}

/** 按阅读顺序排列节点：先自上而下分行，行内从左到右。 */
function readingOrder(nodes: readonly CanvasNode[]): CanvasNode[] {
  const rows: CanvasNode[][] = []
  for (const node of nodes.toSorted((left, right) => left.frame.position.y - right.frame.position.y)) {
    const row = rows.at(-1)
    if (row?.[0] && node.frame.position.y - row[0].frame.position.y <= ROW_BAND_TOLERANCE_PX) row.push(node)
    else rows.push([node])
  }
  return rows.flatMap(row => row.sort((left, right) =>
    left.frame.position.x - right.frame.position.x || left.id.localeCompare(right.id)))
}

/** 给全部节点排出唯一次序：接续关系的上一镜在前，其余按阅读顺序。 */
function computeCanvasRanks(
  snapshot: CanvasSnapshot,
  continuations: readonly CanvasSnapshot['edges'][number][],
): Map<NodeId, number> {
  const pending = readingOrder(snapshot.nodes).map(node => node.id)
  const predecessors = new Map<NodeId, Set<NodeId>>()
  for (const { source, target } of continuations) {
    predecessors.set(target, (predecessors.get(target) ?? new Set()).add(source))
  }
  const ranks = new Map<NodeId, number>()
  while (pending.length > 0) {
    const ready = pending.findIndex(id => [...predecessors.get(id) ?? []].every(source => ranks.has(source)))
    // 接续成环时没有可取的节点，按阅读顺序取第一个。
    for (const id of pending.splice(Math.max(ready, 0), 1)) ranks.set(id, ranks.size)
  }
  return ranks
}

function buildOrderHints(
  ctx: Context,
  snapshot: CanvasSnapshot,
  canvas: Pick<CanvasMeta, 'id' | 'projectId'>,
): { readonly hints: Map<NodeId, NodeOrderHint>; readonly mode: 'storyboard' | 'canvas' } {
  const nodesById = new Map(snapshot.nodes.map(node => [node.id, node]))
  const storyboardOrder = readStoryboardShotOrder(ctx, canvas, snapshot.nodes)
  const continuations = snapshot.edges.filter(edge => edge.kind === 'continuation')
  const continued = new Set(continuations.flatMap(edge => [edge.source, edge.target]))
  const canvasRanks = computeCanvasRanks(snapshot, continuations)
  const hints = new Map<NodeId, NodeOrderHint>()
  let hasStoryboardSignal = false

  for (const node of snapshot.nodes) {
    let episode: number | undefined
    let sectionRank: number | undefined
    let ancestorId = node.frame.parentId
    const visited = new Set<NodeId>()
    while (ancestorId && !visited.has(ancestorId)) {
      visited.add(ancestorId)
      const parent = nodesById.get(ancestorId)
      if (!parent) break
      if (parent.data.nodeType === 'node_group' && parent.data.config?.section) {
        episode = parent.data.config.section.episodeId.episode
        sectionRank = parent.data.config.section.kind === 'episode_shots' ? 0 : 1
        break
      }
      ancestorId = parent.frame.parentId
    }

    const fromDoc = storyboardOrder.get(node.id)
    const fromTitle = fromDoc ? undefined : extractTitleShotHint(node.data.title)
    const shotRank = fromDoc ? fromDoc.rank : fromTitle ? 10_000 + fromTitle.shotNumber : undefined
    const shotId = fromDoc?.shotId ?? fromTitle?.shotId

    if (episode !== undefined || shotRank !== undefined || continued.has(node.id)) {
      hasStoryboardSignal = true
    }

    hints.set(node.id, {
      ...(episode !== undefined ? { episode } : {}),
      ...(sectionRank !== undefined ? { sectionRank } : {}),
      ...(shotRank !== undefined ? { shotRank } : {}),
      ...(shotId !== undefined ? { shotId } : {}),
      ...(fromDoc?.label !== undefined ? { shotLabel: fromDoc.label } : {}),
      canvasRank: canvasRanks.get(node.id) ?? canvasRanks.size,
    })
  }

  return { hints, mode: hasStoryboardSignal ? 'storyboard' : 'canvas' }
}

function compareExportNodes(
  left: MediaBearingNode,
  right: MediaBearingNode,
  hints: ReadonlyMap<NodeId, NodeOrderHint>,
): number {
  const a = hints.get(left.id)
  const b = hints.get(right.id)

  if (a?.episode !== b?.episode) {
    if (a?.episode === undefined) return 1
    if (b?.episode === undefined) return -1
    return a.episode - b.episode
  }
  if (a?.sectionRank !== b?.sectionRank && a?.sectionRank !== undefined && b?.sectionRank !== undefined) {
    return a.sectionRank - b.sectionRank
  }
  if (a?.shotRank !== b?.shotRank) {
    if (a?.shotRank === undefined) return 1
    if (b?.shotRank === undefined) return -1
    return a.shotRank - b.shotRank
  }
  return (a?.canvasRank ?? 0) - (b?.canvasRank ?? 0)
}

function sanitizeFileStem(title: string, hint: NodeOrderHint | undefined, fallbackKind: ExportKind): string {
  // 投影节点的标题可能带有随机的稳定镜号，文件名改用镜头序号。
  const readable = hint?.shotLabel && hint.shotId ? title.replaceAll(hint.shotId, '') : title
  const cleanTitle = Array.from(
    readable
      .normalize('NFC')
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .replace(/-+/g, '-')
      .replace(/^[-._]+|[-._]+$/g, ''),
  ).slice(0, 60).join('') || fallbackKind

  const shot = hint?.shotLabel ?? hint?.shotId
  if (!shot) return cleanTitle
  const cleanShot = shot.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^[-._]+|[-._]+$/g, '')
  if (!cleanShot) return cleanTitle
  if (cleanTitle.toLowerCase().startsWith(cleanShot.toLowerCase())) return cleanTitle
  return `${cleanShot}-${cleanTitle}`
}

const NO_HARD_LINK_CODES = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'])

/** 将写完的临时文件发布到目标文件名，目标已存在时以 `EEXIST` 拒绝。exFAT 等不支持硬链接的磁盘改用独占复制。 */
async function publishCopy(tempPath: string, destPath: string): Promise<void> {
  try {
    await link(tempPath, destPath)
  } catch (error) {
    if (!NO_HARD_LINK_CODES.has((error as NodeJS.ErrnoException).code ?? '')) throw error
    await copyFile(tempPath, destPath, constants.COPYFILE_EXCL)
  }
}

async function assertTargetAbsent(filePath: string, fileName: string): Promise<void> {
  try {
    await lstat(filePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw new CanvasMediaToolError('HUA_MEDIA_EXPORT_FAILED', `无法检查导出目标文件 ${fileName} 的状态。`, { cause: error })
  }
  throw new CanvasMediaToolError(
    'HUA_MEDIA_EXPORT_EXISTS',
    `目标文件夹中已存在 ${fileName}，导出不会覆盖已有文件。请指定新的空文件夹或子目录后重试。`,
  )
}

function srtTime(ms: number): string {
  const clock = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
  return clock.map(part => String(part).padStart(2, '0')).join(':') + ',' + String(ms % 1000).padStart(3, '0')
}

function renderSrt(captions: readonly { startMs: number; endMs: number; text: string }[]): string {
  if (!captions.length) {
    throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '请提供至少一条字幕，或省略 captions。')
  }
  let previousEnd = 0
  return captions.map(({ startMs, endMs, text }, index) => {
    const lines = text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean)
    if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < previousEnd || endMs <= startMs || !lines.length) {
      throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', `第 ${index + 1} 条字幕无效。请提供非空文本和递增、不重叠的非负毫秒区间。`)
    }
    previousEnd = endMs
    return `${index + 1}\r\n${srtTime(startMs)} --> ${srtTime(endMs)}\r\n${lines.join('\r\n')}\r\n\r\n`
  }).join('')
}

function parseNodeIds(rawNodeIds: readonly string[] | undefined): readonly NodeId[] | undefined {
  if (rawNodeIds === undefined) return undefined
  if (rawNodeIds.length === 0) {
    throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '指定 nodeIds 时至少需要传入一个节点 ID；导出整张画布请省略 nodeIds。')
  }
  const parsedIds: NodeId[] = []
  const seen = new Set<string>()
  for (const value of rawNodeIds) {
    const parsed = NodeIdSchema.safeParse(value)
    if (!parsed.success) {
      throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', 'nodeIds 中的每个节点 ID 必须是合法的 UUIDv7，请先用 canvas_read 核对。')
    }
    if (seen.has(parsed.data)) {
      throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', 'nodeIds 中请勿重复传入同一节点 ID。')
    }
    seen.add(parsed.data)
    parsedIds.push(parsed.data)
  }
  return parsedIds
}

function collectGroupDescendants(
  groupId: NodeId,
  childrenByParent: ReadonlyMap<NodeId, readonly CanvasNode[]>,
): MediaBearingNode[] {
  const collected: MediaBearingNode[] = []
  const queue = [...(childrenByParent.get(groupId) ?? [])]
  const visited = new Set<NodeId>([groupId])
  for (let current = queue.shift(); current; current = queue.shift()) {
    if (visited.has(current.id)) continue
    visited.add(current.id)
    if (isMediaBearingNode(current)) {
      collected.push(current)
    } else if (current.data.nodeType === 'flow_group' || current.data.nodeType === 'node_group') {
      queue.push(...(childrenByParent.get(current.id) ?? []))
    }
  }
  return collected
}

function mapExportError(error: unknown, logger: Pick<Logger, 'warn'>): CanvasMediaToolError {
  if (error instanceof CanvasMediaToolError) {
    logger.warn('Canvas media export rejected', { tool: 'canvas_export_media', code: error.code })
    return error
  }
  if (error instanceof MediaError) {
    logger.warn('Media store error during canvas export', { tool: 'canvas_export_media', code: error.code })
    return new CanvasMediaToolError(error.code, '读取画布媒体失败，请确认节点引用的媒体仍在本地可用。', { cause: error })
  }
  if (error instanceof CanvasError) {
    logger.warn('Canvas read failed during media export', { tool: 'canvas_export_media', code: error.code })
    return new CanvasMediaToolError(error.code, '读取当前画布状态失败，请用 list_canvases 核对目标。', { cause: error })
  }
  if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
    return new CanvasMediaToolError('HUA_MEDIA_EXPORT_EXISTS', '目标文件夹中已存在同名文件，导出不会覆盖已有文件。', { cause: error })
  }
  if ((error as NodeJS.ErrnoException).code === 'ENOSPC') {
    return new CanvasMediaToolError('HUA_MEDIA_EXPORT_FAILED', '本地磁盘空间不足，已清理未完成临时文件，请释放空间后重试。', { cause: error })
  }
  logger.warn('Unexpected canvas media export failure', { tool: 'canvas_export_media', cause: error })
  return new CanvasMediaToolError('HUA_MEDIA_EXPORT_FAILED', '导出画布媒体失败，请检查目标文件夹权限后重试。', { cause: error })
}

/**
 * 创建将画布选用媒体复制导出到会话允许目录文件夹的工具。
 * 仅使用 `MediaStore` 公开接口 `get` 与 `open` 流式写出独立副本文件，不暴露媒体库内部路径，不覆盖已有文件，中断或取消后不留半成品。
 * @param ctx - Host 插件上下文。
 * @param services - 公开的媒体库与画布服务。
 * @param config - 经校验的导出限额配置。
 * @param logger - 宿主安全日志器。
 * @param onProgress - 可选测试/宿主进度监听回调。
 * @returns 可直接注册到 `ctx.huaTools` 的工具定义。
 */
export function createCanvasExportMediaTool(
  ctx: Context,
  services: {
    readonly mediaStore: Pick<MediaStore, 'get' | 'open'>
    readonly canvas: CanvasService
  },
  config: ExportMediaToolConfig,
  logger: Pick<Logger, 'warn'>,
  onProgress?: (progress: MediaTransferProgress) => void,
): HuaToolDefinition {
  return defineHuaTool({
    name: 'canvas_export_media',
    description: '将当前画布指定节点或整张画布选用的视频、图片、音频复制到会话允许目录内的指定文件夹。按分镜或画布顺序编号生成可读文件名，并附含节点、标题、时长、尺寸与提示词的 manifest.json 清单。传入 captions 可同时导出 subtitles.srt。仅写出独立副本，不暴露媒体库路径且不覆盖已有文件。',
    hua: {
      sideEffect: 'draft',
      kind: 'instant',
      requires: ['canvas'],
      produces: [],
    },
    parameters: {
      directory: {
        type: 'string',
        required: true,
        description: '当前会话允许目录内的导出目标文件夹路径（不存在时自动创建，已有同名导出文件时拒绝覆盖）。',
      },
      nodeIds: {
        type: 'array',
        items: { type: 'string' },
        description: '可选节点 ID 列表（媒体节点或分组 ID）；省略时导出整张画布当前选用的全部媒体。',
      },
      captions: {
        type: 'array',
        description: '可选字幕，按导出顺序拼接后的时间线给出，单位毫秒，从零计时，按时间排序且互不重叠。',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            startMs: { type: 'integer', required: true },
            endMs: { type: 'integer', required: true },
            text: { type: 'string', required: true },
          },
        },
      },
      kinds: {
        type: 'array',
        items: { type: 'string', enum: ['video', 'image', 'audio'] },
        description: '可选媒体类型过滤，默认导出视频、图片和音频。',
      },
    },
    output: {
      schema: outputSchema,
      render(_args, result) {
        const lines = result.items.map(item => {
          const specs: string[] = [item.mimeType]
          if (item.dimensions) specs.push(`${item.dimensions.width}×${item.dimensions.height}`)
          if (item.durationMs !== null) specs.push(`${item.durationMs} ms`)
          return `${item.fileName} <- ${item.nodeId} (${item.title}, ${specs.join(', ')})`
        })
        return huaToolText(
          `已按${result.order === 'storyboard' ? '分镜' : '画布'}顺序导出 ${result.totalItems} 个媒体副本及 ${result.manifestFile}${result.subtitleFile ? '、' + result.subtitleFile : ''} 到 ${result.directory}：\n${lines.join('\n')}`,
        )
      },
      presentationMeta(_args, result) {
        return {
          schema: 'hua.canvas.media-exported.v1',
          version: 1,
          canvasId: result.canvasId,
          directory: result.directory,
          manifestFile: result.manifestFile,
          order: result.order,
          totalItems: result.totalItems,
          totalBytes: result.totalBytes,
          items: result.items.map(item => ({
            index: item.index,
            fileName: item.fileName,
            nodeId: item.nodeId,
            nodeType: item.nodeType,
            title: item.title,
            ...(item.shotId !== undefined ? { shotId: item.shotId } : {}),
            ...(item.episode !== undefined ? { episode: item.episode } : {}),
            kind: item.kind,
            mimeType: item.mimeType,
            bytes: item.bytes,
            durationMs: item.durationMs,
            dimensions: item.dimensions,
            width: item.width,
            height: item.height,
            fps: item.fps,
            hasAudio: item.hasAudio,
            prompt: item.prompt,
          })),
        }
      },
    },
    presentCall({ directory }): GenericCallView {
      return {
        card: 'generic',
        kind: 'edit',
        title: `导出画布媒体到 ${directory}`,
        locations: [{ path: directory }],
      }
    },
    async execute(args, exec: ToolExecution) {
      try {
        exec.signal.throwIfAborted()
        if (Object.keys(args).some(key => key !== 'directory' && key !== 'nodeIds' && key !== 'kinds' && key !== 'captions')) {
          throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '仅支持 directory、nodeIds、kinds 与 captions 参数。')
        }
        const srt = args.captions === undefined ? undefined : renderSrt(args.captions)
        const requestedNodeIds = parseNodeIds(args.nodeIds)
        if (args.kinds !== undefined && args.kinds.length === 0) {
          throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '指定 kinds 时至少选择一种媒体类型，或省略以导出全部媒体类型。')
        }
        const allowedKinds = new Set<ExportKind>(
          (args.kinds as readonly ExportKind[] | undefined) ?? ['video', 'image', 'audio'],
        )

        const agent = exec.agent
        if (!agent) {
          throw new CanvasMediaToolError('HUA_CANVAS_AGENT_REQUIRED', '请在活跃会话中调用此工具。')
        }
        const canvasId = ctx.canvasSelection.target(services.canvas, agent.session, exec)

        const canvasMeta = services.canvas.get(canvasId)
        const snapshot = services.canvas.read(canvasId)
        const nodesById = new Map(snapshot.nodes.map(node => [node.id, node]))
        const childrenByParent = new Map<NodeId, CanvasNode[]>()
        for (const node of snapshot.nodes) {
          if (!node.frame.parentId) continue
          const list = childrenByParent.get(node.frame.parentId) ?? []
          list.push(node)
          childrenByParent.set(node.frame.parentId, list)
        }

        const candidateNodes: MediaBearingNode[] = []
        const seenNodes = new Set<NodeId>()
        if (requestedNodeIds) {
          for (const requestedId of requestedNodeIds) {
            const found = nodesById.get(requestedId)
            if (!found) {
              throw new CanvasMediaToolError(
                'HUA_CANVAS_NODE_NOT_FOUND',
                `找不到节点 ${requestedId}，请先用 canvas_read 刷新画布节点 ID。`,
              )
            }
            if (found.data.nodeType === 'flow_group' || found.data.nodeType === 'node_group') {
              const members = collectGroupDescendants(found.id, childrenByParent)
              if (members.length === 0) {
                throw new CanvasMediaToolError('HUA_MEDIA_EXPORT_NO_MEDIA', `分组节点 ${found.id} 中没有可导出的媒体节点。`)
              }
              for (const member of members) {
                if (!seenNodes.has(member.id)) {
                  seenNodes.add(member.id)
                  candidateNodes.push(member)
                }
              }
              continue
            }
            if (!isMediaBearingNode(found)) {
              throw new CanvasMediaToolError(
                'HUA_MEDIA_EXPORT_NO_MEDIA',
                `节点 ${found.id}（${found.data.nodeType}）不包含可导出的媒体，请选择视频、图片或上传节点。`,
              )
            }
            if (resolveEffectiveMediaIds(found).length === 0) {
              throw new CanvasMediaToolError(
                'HUA_MEDIA_EXPORT_NO_MEDIA',
                `节点 ${found.id}（${found.data.title}）尚未生成或绑定有效媒体。`,
              )
            }
            if (!seenNodes.has(found.id)) {
              seenNodes.add(found.id)
              candidateNodes.push(found)
            }
          }
        } else {
          for (const node of snapshot.nodes) {
            if (isMediaBearingNode(node) && resolveEffectiveMediaIds(node).length > 0) {
              candidateNodes.push(node)
            }
          }
        }

        const { hints, mode: orderMode } = buildOrderHints(ctx, snapshot, canvasMeta)
        const orderedNodes = candidateNodes.toSorted((left, right) => compareExportNodes(left, right, hints))

        interface PlannedExportEntry {
          readonly node: MediaBearingNode
          readonly media: MediaObject
          readonly kind: ExportKind
          readonly hint: NodeOrderHint | undefined
          readonly variantIndex: number
          readonly variantTotal: number
        }

        const plannedEntries: PlannedExportEntry[] = []
        for (const node of orderedNodes) {
          const mediaIds = resolveEffectiveMediaIds(node)
          const matchingMedia: Array<{ readonly media: MediaObject; readonly kind: ExportKind }> = []
          for (const mediaId of mediaIds) {
            const media = services.mediaStore.get(mediaId)
            if (!media) {
              throw new CanvasMediaToolError('HUA_MEDIA_NOT_FOUND', `节点 ${node.id} 引用的媒体 ${mediaId} 不存在或不可用。`)
            }
            const kind = kindForMime(media.mime)
            if (!kind) {
              throw new CanvasMediaToolError('HUA_MEDIA_UNSUPPORTED_TYPE', `节点 ${node.id} 引用的媒体格式不受导出支持。`)
            }
            if (allowedKinds.has(kind)) {
              matchingMedia.push({ media, kind })
            }
          }
          if (requestedNodeIds && matchingMedia.length === 0 && !requestedNodeIds.some(id => {
            const target = nodesById.get(id)
            return target?.data.nodeType === 'flow_group' || target?.data.nodeType === 'node_group'
          })) {
            throw new CanvasMediaToolError(
              'HUA_MEDIA_EXPORT_NO_MEDIA',
              `节点 ${node.id} 的媒体类型不在所选 kinds 范围内。`,
            )
          }
          for (const [variantIndex, entry] of matchingMedia.entries()) {
            plannedEntries.push({
              node,
              media: entry.media,
              kind: entry.kind,
              hint: hints.get(node.id),
              variantIndex,
              variantTotal: matchingMedia.length,
            })
          }
        }

        if (plannedEntries.length === 0) {
          throw new CanvasMediaToolError('HUA_MEDIA_EXPORT_NO_MEDIA', '当前选择范围内没有可导出的已选用视频、图片或音频。')
        }
        if (plannedEntries.length > config.maxBatchFiles) {
          throw new CanvasMediaToolError(
            'HUA_MEDIA_INVALID_ARGS',
            `单次最多导出 ${config.maxBatchFiles} 个媒体文件（当前匹配 ${plannedEntries.length} 个），请通过 nodeIds 或 kinds 分批导出。`,
          )
        }

        const padWidth = Math.max(2, String(plannedEntries.length).length)
        const exportPlans = plannedEntries.map((entry, idx) => {
          const index = idx + 1
          const prefix = String(index).padStart(padWidth, '0')
          const stem = sanitizeFileStem(entry.node.data.title, entry.hint, entry.kind)
          const suffix = entry.variantTotal > 1 ? `-${entry.variantIndex + 1}` : ''
          const ext = extensions[entry.media.mime]
          const fileName = `${prefix}-${stem}${suffix}.${ext}`
          const dimensions = entry.media.width !== null && entry.media.height !== null
            ? { width: entry.media.width, height: entry.media.height }
            : null
          const prompt = entry.node.data.nodeType === 'local_upload' ? null : entry.node.data.prompt
          const item: ExportedCanvasMediaItem = {
            index,
            fileName,
            nodeId: entry.node.id,
            nodeType: entry.node.data.nodeType,
            title: entry.node.data.title,
            ...(entry.hint?.shotId !== undefined ? { shotId: entry.hint.shotId } : {}),
            ...(entry.hint?.episode !== undefined ? { episode: entry.hint.episode } : {}),
            kind: entry.kind,
            mimeType: entry.media.mime,
            bytes: entry.media.bytes,
            durationMs: entry.media.durationMs,
            dimensions,
            width: entry.media.width,
            height: entry.media.height,
            fps: entry.media.fps,
            hasAudio: entry.media.hasAudio,
            prompt,
          }
          return { media: entry.media, item }
        })

        return await runMediaTransferJob(
          ctx,
          {
            kind: 'hua-media-export',
            label: `导出 ${exportPlans.length} 个画布媒体到 ${args.directory}`,
            exec,
            ...(onProgress ? { onProgress } : {}),
          },
          async ({ signal, report }) => {
            const sandbox = await resolveSessionSandbox(ctx, agent, 'write', signal)
            const exportDir = await ensureExportDirectory(args.directory, sandbox, signal)

            // 预检媒体文件、字幕与清单 不存在，确保绝不覆盖任何已有文件。
            await assertTargetAbsent(join(exportDir.canonicalDir, MANIFEST_FILE_NAME), MANIFEST_FILE_NAME)
            if (srt !== undefined) {
              await assertTargetAbsent(join(exportDir.canonicalDir, SUBTITLE_FILE_NAME), SUBTITLE_FILE_NAME)
            }
            for (const plan of exportPlans) {
              await assertTargetAbsent(join(exportDir.canonicalDir, plan.item.fileName), plan.item.fileName)
            }

            const totalFiles = exportPlans.length
            const totalBytes = exportPlans.reduce((sum, plan) => sum + plan.media.bytes, 0)
            let completedBytes = 0
            report({
              phase: 'preparing',
              completedFiles: 0,
              totalFiles,
              transferredBytes: 0,
              totalBytes,
            })

            await using _transfer = beginTransfer(ctx)
            const batchToken = randomUUID()
            const stagedPairs: Array<{ readonly tempPath: string; readonly destPath: string }> = []
            const publishedPaths: string[] = []

            try {
              for (const [idx, plan] of exportPlans.entries()) {
                signal.throwIfAborted()
                const tempPath = join(exportDir.canonicalDir, `.hua-export-${batchToken}-${idx}.tmp`)
                const destPath = join(exportDir.canonicalDir, plan.item.fileName)
                stagedPairs.push({ tempPath, destPath })

                report({
                  phase: 'exporting',
                  completedFiles: idx,
                  totalFiles,
                  transferredBytes: completedBytes,
                  totalBytes,
                  currentFile: plan.item.fileName,
                })

                const opened = await services.mediaStore.open(plan.media.id, undefined, signal)
                const reader = opened.stream.getReader()
                const cancelReader = () => {
                  void reader.cancel().catch(() => undefined)
                }
                signal.addEventListener('abort', cancelReader, { once: true })

                const outHandle = await open(tempPath, 'wx', 0o600)
                let written = 0
                try {
                  while (true) {
                    signal.throwIfAborted()
                    const chunk = await reader.read()
                    signal.throwIfAborted()
                    if (chunk.done) break
                    const data = chunk.value
                    for (let offset = 0; offset < data.byteLength; offset += config.ioChunkBytes) {
                      signal.throwIfAborted()
                      const slice = data.subarray(offset, Math.min(data.byteLength, offset + config.ioChunkBytes))
                      await outHandle.writeFile(slice, { signal })
                      written += slice.byteLength
                      report({
                        phase: 'exporting',
                        completedFiles: idx,
                        totalFiles,
                        transferredBytes: Math.min(totalBytes, completedBytes + written),
                        totalBytes,
                        currentFile: plan.item.fileName,
                      })
                    }
                  }
                  if (written !== plan.media.bytes) {
                    throw new CanvasMediaToolError('HUA_MEDIA_UNAVAILABLE', `媒体 ${plan.media.id} 字节长度校验不一致，导出已中止。`)
                  }
                  await outHandle.chmod(0o644)
                  await outHandle.sync()
                } finally {
                  signal.removeEventListener('abort', cancelReader)
                  cancelReader()
                  reader.releaseLock()
                  await outHandle.close()
                }

                completedBytes += written
                report({
                  phase: 'exporting',
                  completedFiles: idx + 1,
                  totalFiles,
                  transferredBytes: completedBytes,
                  totalBytes,
                  currentFile: plan.item.fileName,
                })
              }

              signal.throwIfAborted()
              const manifest: CanvasMediaExportManifest = {
                schema: 'hua.canvas-media-export.v1',
                version: 1,
                canvasId,
                canvasTitle: canvasMeta.title,
                ...(srt !== undefined ? { subtitleFile: SUBTITLE_FILE_NAME } : {}),
                order: orderMode,
                exportedAt: new Date().toISOString(),
                totalItems: exportPlans.length,
                items: exportPlans.map(plan => plan.item),
              }
              const sidecars = [{ name: MANIFEST_FILE_NAME, content: `${JSON.stringify(manifest, null, 2)}\n` }]
              if (srt !== undefined) sidecars.unshift({ name: SUBTITLE_FILE_NAME, content: srt })
              for (const { name, content } of sidecars) {
                const tempPath = join(exportDir.canonicalDir, `.hua-export-${batchToken}-${name}.tmp`)
                stagedPairs.push({ tempPath, destPath: join(exportDir.canonicalDir, name) })
                const handle = await open(tempPath, 'wx', 0o600)
                try {
                  await handle.writeFile(content, { encoding: 'utf8', signal })
                  await handle.chmod(0o644)
                  await handle.sync()
                } finally {
                  await handle.close()
                }
              }

              signal.throwIfAborted()
              report({
                phase: 'committing',
                completedFiles: totalFiles,
                totalFiles,
                transferredBytes: totalBytes,
                totalBytes,
              })

              // 全部媒体副本与清单均完整落盘后，发布到目标文件名。
              try {
                for (const pair of stagedPairs) {
                  signal.throwIfAborted()
                  await publishCopy(pair.tempPath, pair.destPath)
                  publishedPaths.push(pair.destPath)
                }
              } catch (publishError) {
                for (const published of publishedPaths) {
                  await rm(published, { force: true }).catch(() => undefined)
                }
                throw publishError
              }

              return {
                canvasId,
                directory: exportDir.displayDir,
                manifestFile: MANIFEST_FILE_NAME,
                ...(srt !== undefined ? { subtitleFile: SUBTITLE_FILE_NAME } : {}),
                order: orderMode,
                totalItems: exportPlans.length,
                totalBytes,
                items: exportPlans.map(plan => plan.item),
              } satisfies CanvasExportMediaResult
            } finally {
              for (const pair of stagedPairs) {
                await rm(pair.tempPath, { force: true }).catch(() => undefined)
              }
            }
          },
        )
      } catch (error) {
        exec.signal.throwIfAborted()
        if (error instanceof DOMException && error.name === 'AbortError') throw error
        if (error instanceof ToolArgsError) throw error
        throw mapExportError(error, logger)
      }
    },
  })
}

/**
 * 将成片写入会话允许的目录，完整复制后独占发布。
 * @param ctx - 提供原始媒体与工作区策略的 Host。
 * @param exec - 调用会话和取消信号。
 * @param directory - 用户指定的目标目录。
 * @param mediaId - 已通过任务归属检查的成片媒体。
 * @param taskId - 用作文件名的合成任务 UUID。
 * @returns 相对目录和文件名。
 */
export async function exportMovieFile(ctx: Context, exec: ToolExecution, directory: string, mediaId: MediaObjectId, taskId: string): Promise<string> {
  const { signal } = exec
  const store = ctx.mediaStore
  const object = store.get(mediaId)
  if (!object) throw new CanvasMediaToolError('HUA_COMPOSE_MEDIA_UNAVAILABLE', '成片媒体不可用，请检查本地文件。')
  if (!/^[a-f0-9-]+$/.test(taskId)) throw new ToolArgsError(['合成任务 ID 无效。'])
  const fileName = `${taskId}.mp4`
  try {
    const sandbox = await resolveSessionSandbox(ctx, exec.agent, 'write', signal)
    const { canonicalDir, displayDir } = await ensureExportDirectory(directory, sandbox, signal)
    const target = join(canonicalDir, fileName)
    await assertTargetAbsent(target, fileName)
    await using _transfer = beginTransfer(ctx)
    const temporary = join(canonicalDir, `.hua-${randomUUID()}.tmp`)
    const file = await open(temporary, 'wx', 0o600)
    try {
      await pipeline(createReadStream(store.pathFor(mediaId)), file.createWriteStream(), { signal })
      if ((await stat(temporary)).size !== object.bytes) {
        throw new CanvasMediaToolError('HUA_COMPOSE_EXPORT_FAILED', '成片复制不完整，请检查源文件。')
      }
      signal.throwIfAborted()
      await publishCopy(temporary, target)
      return join(displayDir, fileName)
    } finally {
      await file.close()
      await rm(temporary, { force: true })
    }
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof CanvasMediaToolError) throw cause
    if (cause instanceof Error && 'code' in cause && cause.code === 'EEXIST') {
      throw new CanvasMediaToolError('HUA_MEDIA_EXPORT_EXISTS', '目标文件已存在，请选择其他目录。', { cause })
    }
    throw new CanvasMediaToolError('HUA_COMPOSE_EXPORT_FAILED', '导出成片失败，请检查文件、目录权限和磁盘空间。', { cause })
  }
}
