/** 将会话允许目录内的图片、视频、音频文件导入为当前操作画布上的上传节点。 */

import { extname } from 'node:path'
import type { Context, Logger } from '@deepseek-ai/cordis'
import { ToolArgsError, type GenericCallView, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText, type HuaToolDefinition } from '@hua/agent-kit'
import { CanvasError, episodeSectionTitle, type CanvasOp, type CanvasService } from '@hua/canvas'
import {
  CanvasSectionSchema, NodeTitleSchema,
  type CanvasSection, type LocalUploadMedia, type NodeCreator,
} from '@hua/contracts'
import type { CanvasId, NodeId } from '@hua/ids'
import { MediaError, type MediaObject, type MediaStore } from '@hua/media-store'
import { openProgressReadStream, runMediaTransferJob, type MediaTransferProgress } from './job.ts'
import { CanvasMediaToolError, resolveSessionSandbox, verifyImportFile } from './sandbox.ts'

/** 导入工具运行期配置子集。 */
export interface ImportMediaToolConfig {
  /** 单文件最大导入字节数。 */
  readonly maxImportFileBytes: number
  /** 单次批量导入的最大文件数量。 */
  readonly maxBatchFiles: number
  /** 流式读取块字节数。 */
  readonly ioChunkBytes: number
}

/** 单个成功导入并写入画布的上传节点结果。 */
export interface ImportedCanvasMediaNode {
  readonly nodeId: NodeId
  readonly title: string
  readonly createdBy: NodeCreator
  readonly mediaId: string
  readonly kind: 'image' | 'video' | 'audio'
  readonly mimeType: string
  readonly fileName: string
  readonly bytes: number
  readonly width?: number
  readonly height?: number
  readonly durationMs?: number
  readonly hasAudio?: boolean
  readonly recommendedVideoSlot: 'referenceImages' | 'referenceVideos' | 'referenceAudios'
}

/** `canvas_import_media` 的规范输出对象。 */
export interface CanvasImportMediaResult {
  readonly canvasId: CanvasId
  readonly seq: number
  readonly sectionNodeId?: NodeId
  readonly nodes: readonly ImportedCanvasMediaNode[]
}

interface RawFileInput {
  readonly path?: string
  readonly nodeId?: string
  readonly version?: number
  readonly title?: string
}

interface RawSectionInput {
  readonly kind: string
  readonly scriptId: string
  readonly episode: number
}

const outputSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    canvasId: { type: 'string', required: true },
    seq: { type: 'integer', required: true },
    sectionNodeId: { type: 'string' },
    nodes: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          nodeId: { type: 'string', required: true },
          title: { type: 'string', required: true },
          createdBy: { type: 'string', required: true, enum: ['person', 'agent', 'plan'] },
          mediaId: { type: 'string', required: true },
          kind: { type: 'string', required: true, enum: ['image', 'video', 'audio'] },
          mimeType: { type: 'string', required: true },
          fileName: { type: 'string', required: true },
          bytes: { type: 'integer', required: true },
          width: { type: 'integer' },
          height: { type: 'integer' },
          durationMs: { type: 'integer' },
          hasAudio: { type: 'boolean' },
          recommendedVideoSlot: {
            type: 'string',
            required: true,
            enum: ['referenceImages', 'referenceVideos', 'referenceAudios'],
          },
        },
      },
    },
  },
} as const

function deriveTitle(explicitTitle: string | undefined, fileName: string, index: number): string {
  const raw = explicitTitle !== undefined
    ? explicitTitle.trim()
    : (fileName.slice(0, fileName.length - extname(fileName).length).trim() || fileName.trim())
  const clipped = Array.from(raw).slice(0, 200).join('')
  const parsed = NodeTitleSchema.safeParse(clipped)
  if (!parsed.success) {
    throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', `第 ${index + 1} 个文件的节点标题无效，请提供非空标题。`)
  }
  return parsed.data
}

function parseSection(raw: RawSectionInput | undefined): CanvasSection | undefined {
  if (!raw) return undefined
  const parsed = CanvasSectionSchema.safeParse({
    kind: raw.kind,
    episodeId: { scriptId: raw.scriptId, episode: raw.episode },
  })
  if (!parsed.success) {
    throw new CanvasMediaToolError(
      'HUA_MEDIA_INVALID_ARGS',
      '请传入有效的分集分区（kind、playbook_handoff 返回的 episodeId.scriptId 与 episodeId.episode）。',
    )
  }
  return parsed.data
}

function classifyMediaKind(mime: string): {
  readonly kind: 'image' | 'video' | 'audio'
  readonly recommendedVideoSlot: ImportedCanvasMediaNode['recommendedVideoSlot']
} {
  if (mime.startsWith('image/')) return { kind: 'image', recommendedVideoSlot: 'referenceImages' }
  if (mime.startsWith('video/')) return { kind: 'video', recommendedVideoSlot: 'referenceVideos' }
  if (mime.startsWith('audio/')) return { kind: 'audio', recommendedVideoSlot: 'referenceAudios' }
  throw new CanvasMediaToolError('HUA_MEDIA_UNSUPPORTED_TYPE', '仅支持导入图片、视频或音频文件。')
}

function mapImportError(error: unknown, logger: Pick<Logger, 'warn'>): CanvasMediaToolError {
  if (error instanceof CanvasMediaToolError) {
    logger.warn('Canvas media import rejected', { tool: 'canvas_import_media', code: error.code })
    return error
  }
  if (error instanceof MediaError) {
    logger.warn('Media store rejected import', { tool: 'canvas_import_media', code: error.code, reason: error.reason })
    if (error.code === 'HUA_MEDIA_TOO_LARGE') {
      return new CanvasMediaToolError(error.code, '媒体文件超出存储大小上限，请压缩或裁剪后重试。', { cause: error })
    }
    if (error.code === 'HUA_MEDIA_UNSUPPORTED_TYPE' || error.code === 'HUA_MEDIA_DERIVE_FAILED') {
      return new CanvasMediaToolError('HUA_MEDIA_UNSUPPORTED_TYPE', '无法解析该媒体文件格式或编码，请确认文件完整且为受支持的图片、视频或音频。', { cause: error })
    }
    if (error.reason === 'ENOSPC') {
      return new CanvasMediaToolError(error.code, '本地磁盘空间不足，请清理空间后重试。', { cause: error })
    }
    return new CanvasMediaToolError(error.code, '媒体导入未完成，请检查本地存储状态后重试。', { cause: error })
  }
  if (error instanceof CanvasError) {
    logger.warn('Canvas rejected imported upload nodes', { tool: 'canvas_import_media', code: error.code })
    const message = error.code === 'HUA_CANVAS_NOT_FOUND'
      ? '画布已删除，请用 list_canvases 选择其他画布或 create_canvas 新建。'
      : '画布拒绝写入上传节点，请先用 canvas_read 检查画布状态。'
    return new CanvasMediaToolError(error.code, message, { cause: error })
  }
  logger.warn('Unexpected canvas media import failure', { tool: 'canvas_import_media', cause: error })
  return new CanvasMediaToolError('HUA_MEDIA_IMPORT_FAILED', '导入媒体失败，请确认文件可读且画布可用后重试。', { cause: error })
}

function formatNodeLine(node: Omit<ImportedCanvasMediaNode, 'nodeId'> & { readonly nodeId: string }): string {
  const details: string[] = [node.mimeType]
  if (node.width !== undefined && node.height !== undefined) details.push(`${node.width}×${node.height}`)
  if (node.durationMs !== undefined) details.push(`${node.durationMs} ms`)
  return `${node.nodeId} [local_upload/${node.kind}] ${node.title} -> mediaId ${node.mediaId} (${details.join(', ')})；可用 canvas_connect 以 kind=media、targetSlot=${node.recommendedVideoSlot} 连到生视频节点`
}

/**
 * 创建将会话工作区媒体文件导入为画布 `local_upload` 节点的工具。
 * 使用媒体库和画布服务，整批归入同一 Agent 撤销单元。
 * @param ctx - Host 插件上下文。
 * @param services - 公开的媒体库与画布服务。
 * @param config - 经校验的导入限额配置。
 * @param logger - 宿主安全日志器。
 * @param onProgress - 可选测试/宿主进度监听回调。
 * @returns 可直接注册到 `ctx.huaTools` 的工具定义。
 */
export function createCanvasImportMediaTool(
  ctx: Context,
  services: {
    readonly mediaStore: Pick<MediaStore, 'importStream' | 'get'>
    readonly canvas: CanvasService
  },
  config: ImportMediaToolConfig,
  logger: Pick<Logger, 'warn'>,
  onProgress?: (progress: MediaTransferProgress) => void,
): HuaToolDefinition {
  return defineHuaTool({
    name: 'canvas_import_media',
    description: '将当前会话允许目录内的图片、视频或音频文件导入为画布上传节点。用于把脚本生成或工作区已有的媒体放入当前画布。返回上传节点 ID、媒体信息及可连往生视频节点的槽位，支持整批撤销。',
    hua: {
      sideEffect: 'draft',
      kind: 'instant',
      requires: ['canvas'],
      produces: ['canvas-node', 'canvas-change', 'media'],
    },
    parameters: {
      files: {
        type: 'array',
        required: true,
        description: '待导入的工作区媒体文件列表（图片、视频或音频），默认逐个新建节点。仅当用户明确要求更新时指定 nodeId，不能按文件名猜测。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', description: '导入时必填，当前会话允许目录内的相对路径或绝对路径。' },
            nodeId: { type: 'string', description: '明确要更新的当前画布上传节点 ID，保留连线，追加同类素材并选用。' },
            version: { type: 'integer', description: '仅切换已有版本时传 nodeId 和版本号（从 1 开始），此时不传 path。' },
            title: { type: 'string', description: '可选节点标题，省略时保留原节点标题，新建时使用文件名（不含扩展名）。' },
          },
        },
      },
      section: {
        type: 'object',
        additionalProperties: false,
        description: '可选分集分区；传入时将所有新建上传节点放入该集分区。',
        properties: {
          kind: { type: 'string', required: true, enum: ['episode_assets', 'episode_shots'], description: '资产分区或分镜分区。' },
          scriptId: { type: 'string', required: true, description: 'playbook_handoff 返回的剧本 ID。' },
          episode: { type: 'integer', required: true, description: '原样传入 playbook_handoff 返回的 episodeId.episode（永久集键）。' },
        },
      },
    },
    output: {
      schema: outputSchema,
      render(_args, result) {
        const target = result.sectionNodeId ? `画布分区 ${result.sectionNodeId}（seq ${result.seq}）` : `画布（seq ${result.seq}）`
        const lines = result.nodes.map(formatNodeLine)
        return huaToolText(`已导入 ${result.nodes.length} 个媒体文件到${target}：\n${lines.join('\n')}`)
      },
      presentationMeta(_args, result) {
        return {
          schema: 'hua.canvas.media-imported.v1',
          version: 1,
          canvasId: result.canvasId,
          seq: result.seq,
          ...(result.sectionNodeId ? { sectionNodeId: result.sectionNodeId } : {}),
          nodes: result.nodes.map(node => ({
            nodeId: node.nodeId,
            title: node.title,
            createdBy: node.createdBy,
            mediaId: node.mediaId,
            kind: node.kind,
            mimeType: node.mimeType,
            fileName: node.fileName,
            bytes: node.bytes,
            ...(node.width !== undefined ? { width: node.width } : {}),
            ...(node.height !== undefined ? { height: node.height } : {}),
            ...(node.durationMs !== undefined ? { durationMs: node.durationMs } : {}),
            ...(node.hasAudio !== undefined ? { hasAudio: node.hasAudio } : {}),
            recommendedVideoSlot: node.recommendedVideoSlot,
          })),
        }
      },
    },
    presentCall({ files }): GenericCallView {
      return {
        card: 'generic',
        kind: 'edit',
        title: `导入 ${files.length} 个媒体文件到画布`,
        locations: files.flatMap(({ path }) => path === undefined ? [] : [{ path }]),
      }
    },
    async execute(args, exec: ToolExecution) {
      try {
        exec.signal.throwIfAborted()
        if (Object.keys(args).some(key => key !== 'files' && key !== 'section')) {
          throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '仅支持传入 files 与可选的 section。')
        }
        if (args.files.length === 0) {
          throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '请至少提供一个待导入的媒体文件。')
        }
        if (args.files.length > config.maxBatchFiles) {
          throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', `单次最多导入 ${config.maxBatchFiles} 个媒体文件，请分批导入。`)
        }
        const targets = new Set<string>()
        for (const [index, entry] of args.files.entries()) {
          if (Object.keys(entry).some(key => key !== 'path' && key !== 'title' && key !== 'nodeId' && key !== 'version')) {
            throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', `第 ${index + 1} 个文件包含不支持的字段。`)
          }
          if (entry.version === undefined ? !entry.path : entry.path !== undefined || !entry.nodeId || entry.version < 1) {
            throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '请提供文件 path，或用 nodeId 和正整数 version 切换版本。')
          }
          if (entry.nodeId !== undefined) {
            if (targets.has(entry.nodeId)) throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '每批只能更新同一上传节点一次。')
            targets.add(entry.nodeId)
          }
          if (entry.title !== undefined) deriveTitle(entry.title, 'placeholder', index)
        }
        const section = parseSection(args.section)

        if (section && targets.size === args.files.length) {
          throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '只更新已有节点时请省略 section，原节点所在分组不变。')
        }

        const agent = exec.agent
        if (!agent) {
          throw new CanvasMediaToolError('HUA_CANVAS_AGENT_REQUIRED', '请在活跃会话中调用此工具。')
        }
        const canvasId = ctx.canvasSelection.target(services.canvas, agent.session, exec)

        return await runMediaTransferJob(
          ctx,
          {
            kind: 'hua-media-import',
            label: `导入 ${args.files.length} 个媒体文件到画布`,
            exec,
            ...(onProgress ? { onProgress } : {}),
          },
          async ({ signal, report }) => {
            const sandbox = await resolveSessionSandbox(ctx, agent, 'read', signal)
            // 先对整批文件完成路径边界、符号链接、大小与文件头预检，任一失败时零入库、零建节点。
            const verified = []
            for (const [index, item] of (args.files as readonly RawFileInput[]).entries()) {
              if (item.path !== undefined) {
                const source = await verifyImportFile(item.path, sandbox, config.maxImportFileBytes, signal)
                verified.push({ ...source, title: deriveTitle(item.title, source.fileName, index) })
              } else {
                verified.push({ bytes: 0 })
              }
            }

            const totalFiles = verified.length
            const totalBytes = verified.reduce((sum, item) => sum + item.bytes, 0)
            let completedBytes = 0
            report({
              phase: 'preparing',
              completedFiles: 0,
              totalFiles,
              transferredBytes: 0,
              totalBytes,
            })

            const stagedNodes = new Map<number, {
              readonly title: string
              readonly fileName: string
              readonly media: MediaObject
              readonly kind: 'image' | 'video' | 'audio'
              readonly recommendedVideoSlot: ImportedCanvasMediaNode['recommendedVideoSlot']
              readonly uploadMedia: LocalUploadMedia
            }>()

            for (const [index, item] of verified.entries()) {
              signal.throwIfAborted()
              if (!('canonicalPath' in item)) continue
              let currentFileBytes = 0
              report({
                phase: 'importing',
                completedFiles: index,
                totalFiles,
                transferredBytes: completedBytes,
                totalBytes,
                currentFile: item.fileName,
              })

              let changed: CanvasMediaToolError | undefined
              const stream = openProgressReadStream(item, config.ioChunkBytes, signal, delta => {
                currentFileBytes += delta
                report({
                  phase: 'importing',
                  completedFiles: index,
                  totalFiles,
                  transferredBytes: Math.min(totalBytes, completedBytes + currentFileBytes),
                  totalBytes,
                  currentFile: item.fileName,
                })
              }, error => { changed = error })

              const media = await services.mediaStore.importStream(stream, { purpose: 'upload', signal })
                .catch((error: unknown) => { throw changed ?? error })
              signal.throwIfAborted()
              const { kind, recommendedVideoSlot } = classifyMediaKind(media.mime)
              const safeName = Array.from(item.fileName.trim()).slice(0, 500).join('')
              const uploadMedia: LocalUploadMedia = {
                uploaded: true,
                mediaObjectId: media.id,
                kind,
                mimeType: media.mime,
                ...(safeName ? { name: safeName } : {}),
                ...(media.width !== null ? { width: media.width } : {}),
                ...(media.height !== null ? { height: media.height } : {}),
                ...(media.durationMs !== null ? { durationMs: media.durationMs } : {}),
              }
              stagedNodes.set(index, {
                title: item.title,
                fileName: safeName || item.title,
                media,
                kind,
                recommendedVideoSlot,
                uploadMedia,
              })
              completedBytes += item.bytes
              report({
                phase: 'importing',
                completedFiles: index + 1,
                totalFiles,
                transferredBytes: completedBytes,
                totalBytes,
                currentFile: item.fileName,
              })
            }

            signal.throwIfAborted()
            report({
              phase: 'committing',
              completedFiles: totalFiles,
              totalFiles,
              transferredBytes: totalBytes,
              totalBytes,
            })

            const existing = targets.size ? services.canvas.read(canvasId).nodes : []
            const additions: string[] = []
            const ops: CanvasOp[] = []
            const entries = args.files.map((file, index) => {
              const target = existing.find(node => node.id === file.nodeId)
              if (file.nodeId !== undefined && target?.data.nodeType !== 'local_upload') {
                throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', 'nodeId 必须指向当前画布的上传节点，请用 canvas_read 核对。')
              }
              if (file.version !== undefined) {
                const selectedUpload = file.version - 1
                const upload = target?.data.nodeType === 'local_upload' ? target.data.uploadHistory?.versions[selectedUpload] : undefined
                const media = upload && services.mediaStore.get(upload.mediaObjectId)
                if (!target || !upload || !media) throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '找不到该上传版本，请用 canvas_read 核对。')
                const title = file.title === undefined ? target.data.title : deriveTitle(file.title, '', index)
                ops.push({ op: 'update_node', nodeId: target.id, patch: { nodeType: 'local_upload', selectedUpload, title } })
                return { target, title, media, fileName: upload.name ?? title, ...classifyMediaKind(media.mime) }
              }
              const entry = stagedNodes.get(index)
              if (!entry) throw new CanvasMediaToolError('HUA_MEDIA_IMPORT_FAILED', '文件尚未入库，画布未更改。')
              const title = file.title === undefined && target ? target.data.title : entry.title
              if (target?.data.nodeType === 'local_upload') {
                if (target.data.media && target.data.media.kind !== entry.kind) {
                  throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '替换素材必须与原节点的媒体类型一致。')
                }
                ops.push({ op: 'update_node', nodeId: target.id, patch: { nodeType: 'local_upload', media: entry.uploadMedia, title } })
              } else {
                additions.push(String(index))
                ops.push({ op: 'add_node', tempId: String(index), node: { nodeType: 'local_upload', title, media: entry.uploadMedia } })
              }
              return { ...entry, title, target }
            })
            if (section) {
              ops.unshift({ op: 'ensure_section', section, title: episodeSectionTitle(section, 'zh-Hans'), tempId: 'section' })
              ops.push({ op: 'insert_section_nodes', sectionTempId: 'section', nodeIds: [], memberTempIds: additions })
            }

            const applied = services.canvas.apply(canvasId, ops, {
              author: 'agent',
              sessionId: agent.session.id,
              callId: exec.rootCallId,
            })

            const nodes: ImportedCanvasMediaNode[] = entries.map((entry, index) => {
              const nodeId = entry.target?.id ?? applied.created[String(index)]
              if (!nodeId) {
                throw new CanvasMediaToolError(
                  'HUA_CANVAS_RESULT_INCOMPLETE',
                  '画布已提交上传节点但未返回完整节点 ID，请先用 canvas_read 核对，勿重复导入。',
                )
              }
              return {
                nodeId,
                title: entry.title,
                createdBy: entry.target?.createdBy ?? 'agent',
                mediaId: entry.media.id,
                kind: entry.kind,
                mimeType: entry.media.mime,
                fileName: entry.fileName,
                bytes: entry.media.bytes,
                ...(entry.media.width !== null ? { width: entry.media.width } : {}),
                ...(entry.media.height !== null ? { height: entry.media.height } : {}),
                ...(entry.media.durationMs !== null ? { durationMs: entry.media.durationMs } : {}),
                ...(entry.media.hasAudio !== null ? { hasAudio: entry.media.hasAudio } : {}),
                recommendedVideoSlot: entry.recommendedVideoSlot,
              }
            })

            return {
              canvasId,
              seq: applied.seq,
              ...(applied.created.section ? { sectionNodeId: applied.created.section } : {}),
              nodes,
            } satisfies CanvasImportMediaResult
          },
        )
      } catch (error) {
        exec.signal.throwIfAborted()
        if (error instanceof DOMException && error.name === 'AbortError') throw error
        if (error instanceof ToolArgsError) throw error
        throw mapImportError(error, logger)
      }
    },
  })
}
