/** 仅 Host 接触本机目标路径，供工作台与助手工具共用成片与剪辑素材包导出。 */
import type { Context } from '@deepseek-ai/cordis'
import { localTaskOwner, type LocalTaskScope } from '@hua/gen-tasks'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import { mediaFileName, reserveMediaName } from '@hua/media-store/library-types'
import { extensions, type MediaObject } from '@hua/media-store'
import { beginTransfer } from '@hua/restart-guard'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { chmod, copyFile, link, lstat, mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { ComposeError, type ComposeTaskId } from './contract.ts'
import type { ComposeSaveResult } from './types.ts'
import type { EditList } from './edl.ts'

const run = promisify(execFile)

/** 剪映素材包清单固定文件名。 */
export const COMPOSE_MANIFEST_FILE_NAME = 'manifest.json' as const
/** 剪映素材包字幕固定文件名。 */
export const COMPOSE_SUBTITLE_FILE_NAME = 'subtitles.srt' as const
/** 使用手册中剪映 MCP 扩展接入步骤的章节路径。 */
export const JIANYING_EXTENSION_GUIDE_PATH = 'hua/docs/guide/09-plugins-and-skills.md' as const
/** 未接入剪映扩展时面向用户与模型的交付说明。 */
export const JIANYING_MATERIALS_NOTICE =
  '未接入剪映扩展，当前交付的是按顺序编号的视频、配乐、字幕与清单素材包（不含剪映草稿）。正式版不内置剪映扩展；如需接入剪映 MCP 生成带轨道的新草稿，请按使用手册「插件与技能 → 技能与 MCP」（设置 → 技能与 MCP）配置。' as const

const NO_HARD_LINK_CODES = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'])
const MEDIA_EXT_SUFFIX = /\.(?:mp4|mov|m4v|webm|mkv|wav|mp3|m4a|ogg|oga|opus|aac|flac)$/iu

/** 画布或资产为单个媒体提供的可读标题与来源节点。 */
export interface ComposeMaterialLabel {
  readonly title?: string
  readonly nodeId?: NodeId
}

/** 剪辑素材包清单中的单条视频或配乐文件记录（不含媒体库内部路径）。 */
export interface ExportedComposeMaterialItem {
  readonly index: number
  readonly fileName: string
  readonly kind: 'video' | 'audio'
  readonly role: 'clip' | 'track'
  readonly itemIndex: number
  readonly nodeId?: NodeId
  readonly title: string
  readonly mimeType: string
  readonly bytes: number
  readonly durationMs: number | null
  readonly dimensions: { readonly width: number; readonly height: number } | null
  readonly width: number | null
  readonly height: number | null
  readonly fps: number | null
  readonly inMs: number
  readonly outMs: number
  readonly audio?: 'keep' | 'mute'
  readonly dissolveMs?: number
  readonly atMs?: number
  readonly gain?: number
}

/** 写入导出目录的剪辑素材包 `manifest.json` 结构。 */
export interface ComposeMaterialsManifest {
  readonly schema: 'hua.compose-materials-export.v1'
  readonly version: 1
  readonly canvasId?: CanvasId
  readonly canvasTitle?: string
  readonly taskId?: ComposeTaskId
  readonly output: EditList['output']
  readonly durationMs: number
  readonly subtitleFile?: typeof COMPOSE_SUBTITLE_FILE_NAME
  readonly jianyingExtensionConnected: boolean
  readonly deliveryKind: 'materials_bundle'
  readonly manualGuide: typeof JIANYING_EXTENSION_GUIDE_PATH
  readonly exportedAt: string
  readonly totalItems: number
  readonly items: readonly ExportedComposeMaterialItem[]
  readonly captions: EditList['captions']
}

/** 导出剪辑素材包的服务请求参数。 */
export interface ExportComposeMaterialsRequest {
  readonly projectId: LocalTaskScope
  readonly edl: EditList
  readonly targetDir: string
  readonly signal: AbortSignal
  readonly taskId?: ComposeTaskId
  readonly canvasId?: CanvasId
  readonly canvasTitle?: string
  readonly labels?: ReadonlyMap<MediaObjectId, readonly ComposeMaterialLabel[]>
}

/** 导出剪辑素材包的服务返回结果。 */
export interface ComposeMaterialsExportResult {
  readonly targetDir: string
  readonly manifestFile: typeof COMPOSE_MANIFEST_FILE_NAME
  readonly subtitleFile?: typeof COMPOSE_SUBTITLE_FILE_NAME
  readonly durationMs: number
  readonly totalItems: number
  readonly totalBytes: number
  readonly jianyingExtensionConnected: boolean
  readonly deliveryKind: 'materials_bundle'
  readonly manualGuide: typeof JIANYING_EXTENSION_GUIDE_PATH
  readonly notice?: string
  readonly items: readonly ExportedComposeMaterialItem[]
}

/**
 * @param scope - 任务归属的项目或独立画布。
 * @param edl - 任务提交时固定的清单。
 * @returns 独立画布 ID 或项目任务记录的来源画布，未记录时省略。
 */
export function composeTaskCanvas(scope: LocalTaskScope, edl: EditList): CanvasId | undefined {
  const owner = localTaskOwner(scope)
  return owner.kind === 'canvas' ? owner.id : edl.canvasId
}

/**
 * @param ctx - 画布所在的 Host。
 * @param scope - 已核验的任务归属。
 * @param canvasId - 任务记录的来源画布。
 * @returns 仍属于该任务范围的画布标题。
 */
export function movieCanvasTitle(ctx: Context, scope: LocalTaskScope, canvasId: CanvasId): string | undefined {
  try {
    const canvas = ctx.get('canvas')?.get(canvasId)
    const owner = localTaskOwner(scope)
    if (canvas && canvas.projectId === (owner.kind === 'project' ? owner.id : undefined)) return canvas.title.trim()
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'HUA_CANVAS_NOT_FOUND')) throw error
  }
  return undefined
}

/**
 * @param ctx - 合成任务和画布所在的 Host。
 * @param scope - 已核验的任务归属。
 * @param taskId - 已完成的成片任务。
 * @returns 以任务来源画布命名的 MP4，画布已删除时使用片段标题或通用名称。
 */
export function movieFileName(ctx: Context, scope: LocalTaskScope, taskId: ComposeTaskId): string {
  const edl = ctx.compose.edl(scope, taskId)
  const canvasId = composeTaskCanvas(scope, edl)
  const title = canvasId && movieCanvasTitle(ctx, scope, canvasId)
  return mediaFileName(title || edl.clips[0]?.title || '成片', 'video/mp4')
}

interface McpManagerLike {
  list(): readonly { readonly name: string; readonly status: { readonly state: string } }[]
}

interface ToolRegistryLike {
  getAll(): readonly { readonly name: string }[]
}

interface ServiceLookup {
  get(name: string): object | undefined
}

function isMcpManager(value: object | undefined): value is McpManagerLike {
  return !!value && 'list' in value && typeof value.list === 'function'
}

function isToolRegistry(value: object | undefined): value is ToolRegistryLike {
  return !!value && 'getAll' in value && typeof value.getAll === 'function'
}

/**
 * 检查当前 Host 是否已连接剪映或 CapCut 相关的 MCP 扩展服务。
 * @param ctx - 可选的 Host 插件上下文。
 * @returns 剪映服务或提供剪映工具的别名服务处于连接状态时为 true。
 */
export function hasJianyingExtension(ctx?: Context): boolean {
  if (!ctx) return false
  const lookup = ctx as ServiceLookup
  const manager = lookup.get('mcpManager')
  if (!isMcpManager(manager)) return false
  const servers = manager.list()
  const related = /(?:jianying|capcut|剪映)/iu
  if (servers.some(server => server.status.state === 'connected' && related.test(server.name))) return true
  const tools = lookup.get('tools')
  if (!isToolRegistry(tools)) return false
  return tools.getAll().some(tool => {
    if (!related.test(tool.name)) return false
    // 服务名本身可含双下划线，优先匹配完整的最长命名空间。
    let owner
    for (const server of servers) {
      if (tool.name.startsWith(`mcp__${server.name}__`) && (!owner || server.name.length > owner.name.length)) owner = server
    }
    return owner?.status.state === 'connected'
  })
}

function srtTimestamp(ms: number): string {
  const clock = [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1_000) % 60]
  return `${clock.map(part => String(part).padStart(2, '0')).join(':')},${String(ms % 1_000).padStart(3, '0')}`
}

/**
 * 将已校验的 EDL 字幕轨渲染为 UTF-8 SRT 文本；无字幕时返回 undefined。
 * @param captions - EDL 字幕条目列表。
 * @returns 标准 CRLF 换行的 SRT 文本，无字幕时为 undefined。
 */
export function renderComposeSrt(captions: EditList['captions']): string | undefined {
  if (!captions.length) return undefined
  return captions.map(({ startMs, endMs, text }, index) => {
    const lines = text.split(/\r\n?|\n/u).map(line => line.trim()).filter(Boolean)
    if (!lines.length || endMs <= startMs || startMs < 0) {
      throw new ComposeError('HUA_COMPOSE_INVALID_EDL')
    }
    return `${String(index + 1)}\r\n${srtTimestamp(startMs)} --> ${srtTimestamp(endMs)}\r\n${lines.join('\r\n')}\r\n\r\n`
  }).join('')
}

function disambiguateMaterialTitles(rawTitles: readonly (string | undefined)[], fallbackPrefix: string): string[] {
  const base = rawTitles.map((title, index) => title?.trim() || `${fallbackPrefix} ${String(index + 1)}`)
  const totals = new Map<string, number>()
  for (const title of base) totals.set(title, (totals.get(title) ?? 0) + 1)
  const used = new Set<string>()
  for (const [title, total] of totals) {
    if (total === 1) used.add(title)
  }
  const nextIndex = new Map<string, number>()
  return base.map(title => {
    if ((totals.get(title) ?? 0) <= 1) return title
    let seq = (nextIndex.get(title) ?? 0) + 1
    while (used.has(`${title} ${String(seq)}`)) seq += 1
    nextIndex.set(title, seq)
    const numbered = `${title} ${String(seq)}`
    used.add(numbered)
    return numbered
  })
}

function sanitizeMaterialStem(title: string, fallback: string): string {
  const stripped = title.replace(MEDIA_EXT_SUFFIX, '')
  return Array.from(
    stripped
      .normalize('NFC')
      .replace(/[^\p{L}\p{N}_-]+/gu, '-')
      .replace(/-+/gu, '-')
      .replace(/^[-._]+|[-._]+$/gu, ''),
  ).slice(0, 60).join('') || fallback
}

function cleanFolderStem(title: string | undefined): string {
  const cleaned = (title ?? '')
    .normalize('NFC')
    .replace(/[/\\:*?"<>|\u0000-\u001f]+/gu, '-')
    .trim()
    .replace(/^\.+|\.+$/gu, '')
    .slice(0, 48)
  return cleaned || '成片'
}

async function publishCopy(tempPath: string, destPath: string): Promise<void> {
  try {
    await link(tempPath, destPath)
  } catch (error) {
    if (!NO_HARD_LINK_CODES.has((error as NodeJS.ErrnoException).code ?? '')) throw error
    await copyFile(tempPath, destPath, constants.COPYFILE_EXCL)
  }
}

/**
 * @param temporary - 已写完并验证长度的同目录临时副本。
 * @param target - 保存对话框或会话授权目录内的目标路径。
 * @param signal - 中止后不再申请下一个名称。
 * @returns 独占写入的实际文件名，已有同名文件时追加序号。
 */
export async function publishMovie(temporary: string, target: string, signal: AbortSignal): Promise<string> {
  const extension = extname(target)
  const stem = basename(target, extension)
  for (let serial = 0; ; serial++) {
    signal.throwIfAborted()
    const name = serial ? `${stem} (${serial})${extension}` : basename(target)
    try {
      await publishCopy(temporary, join(dirname(target), name))
      return name
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
    }
  }
}

async function assertAbsent(filePath: string): Promise<void> {
  try {
    await lstat(filePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED', { cause: error })
  }
  const exists = Object.assign(new Error(`Target file already exists: ${filePath}`), { code: 'EEXIST' })
  throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED', { cause: exists })
}

async function writeMediaCopy(
  ctx: Context,
  media: MediaObject,
  tempPath: string,
  signal: AbortSignal,
): Promise<void> {
  const store = ctx.mediaStore as {
    open?: (id: MediaObject['id'], range: undefined, signal: AbortSignal) => Promise<{ stream: ReadableStream<Uint8Array> }>
    pathFor: (id: MediaObject['id']) => string
  }
  const outHandle = await open(tempPath, 'wx', 0o600)
  let closedByStream = false
  try {
    let written = 0
    if (typeof store.open === 'function') {
      const opened = await store.open(media.id, undefined, signal)
      const reader = opened.stream.getReader()
      const cancelReader = () => {
        void reader.cancel().catch(() => undefined)
      }
      signal.addEventListener('abort', cancelReader, { once: true })
      try {
        while (true) {
          signal.throwIfAborted()
          const chunk = await reader.read()
          signal.throwIfAborted()
          if (chunk.done) break
          await outHandle.writeFile(chunk.value, { signal })
          written += chunk.value.byteLength
        }
      } finally {
        signal.removeEventListener('abort', cancelReader)
        cancelReader()
        reader.releaseLock()
      }
      if (written !== media.bytes) throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED')
      await outHandle.chmod(0o644)
      await outHandle.sync()
    } else {
      closedByStream = true
      await pipeline(createReadStream(store.pathFor(media.id)), outHandle.createWriteStream(), { signal })
      if ((await stat(tempPath)).size !== media.bytes) throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED')
      await chmod(tempPath, 0o644)
    }
  } finally {
    if (!closedByStream) await outHandle.close()
    else await outHandle.close().catch(() => undefined)
  }
}

async function chooseTarget(signal: AbortSignal, name: string) {
  const options = { signal, windowsHide: true }
  if (process.platform === 'win32') {
    return (await run('powershell.exe', ['-NoProfile', '-STA', '-Command', `
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      Add-Type -AssemblyName System.Windows.Forms
      $dialog = New-Object System.Windows.Forms.SaveFileDialog
      $dialog.FileName = $env:HUA_MOVIE_NAME
      $dialog.Filter = 'MP4|*.mp4'
      $dialog.OverwritePrompt = $false
      if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.FileName) }
    `], { ...options, env: { ...process.env, HUA_MOVIE_NAME: name } })).stdout
  }
  if (process.platform === 'darwin') {
    return (await run('/usr/bin/osascript', ['-e', `on run argv
      try
        return POSIX path of (choose file name default name (item 1 of argv))
      on error number -128
        return ""
      end try
    end run`, name], options)).stdout.replace(/\n$/, '')
  }
  try {
    return (await run('zenity', ['--file-selection', '--save', '--filename=' + name], options)).stdout.replace(/\n$/, '')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 1) return ''
    throw error
  }
}

async function chooseTargetDirectory(signal: AbortSignal): Promise<string> {
  const options = { signal, windowsHide: true }
  if (process.platform === 'win32') {
    return (await run('powershell.exe', ['-NoProfile', '-STA', '-Command', `
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      Add-Type -AssemblyName System.Windows.Forms
      $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
      $dialog.ShowNewFolderButton = $true
      if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.SelectedPath) }
    `], options)).stdout
  }
  if (process.platform === 'darwin') {
    return (await run('/usr/bin/osascript', ['-e', `try
      return POSIX path of (choose folder)
    on error number -128
      return ""
    end try`], options)).stdout.replace(/\n$/, '')
  }
  try {
    return (await run('zenity', ['--file-selection', '--directory'], options)).stdout.replace(/\n$/, '')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 1) return ''
    throw error
  }
}

async function resolveManualMaterialsDir(pickedDir: string, canvasTitle: string | undefined): Promise<string> {
  if (!isAbsolute(pickedDir)) throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED')
  try {
    const entries = await readdir(pickedDir)
    if (entries.length === 0) return pickedDir
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return pickedDir
    throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED', { cause: error })
  }
  const baseName = `${cleanFolderStem(canvasTitle)}-剪辑素材`
  for (let suffix = 1; suffix <= 1_000; suffix += 1) {
    const candidate = join(pickedDir, suffix === 1 ? baseName : `${baseName} (${String(suffix)})`)
    try {
      await lstat(candidate)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return candidate
      throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED', { cause: error })
    }
  }
  throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED')
}

/**
 * 将经过校验的成片清单导出为按顺序编号的视频、配乐、字幕与清单素材包，供工作台与助手工具共用。
 * @param ctx - 提供成片预检、媒体库与重启保护的 Host 上下文。
 * @param request - 项目作用域、固定 EDL、目标文件夹及可选画布标签。
 * @returns 已落盘的素材包摘要与扩展接入状态。
 */
export async function exportComposeMaterials(
  ctx: Context,
  request: ExportComposeMaterialsRequest,
): Promise<ComposeMaterialsExportResult> {
  const { projectId, edl, targetDir, signal, taskId, canvasId, canvasTitle, labels } = request
  signal.throwIfAborted()
  if (!isAbsolute(targetDir)) throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED')
  const { durationMs } = await ctx.compose.validate(projectId, edl)
  signal.throwIfAborted()

  const pickLabel = (mediaId: MediaObjectId, nodeId?: NodeId): ComposeMaterialLabel | undefined => {
    const entries = labels?.get(mediaId)
    if (nodeId) return entries?.find(entry => entry.nodeId === nodeId) ?? { nodeId }
    return entries?.length === 1 ? entries[0] : undefined
  }

  const clipSources = edl.clips.map(clip => {
    const media = ctx.mediaStore.get(clip.mediaId)
    if (!media || media.status !== 'ready' || !media.mime.startsWith('video/')) {
      throw new ComposeError('HUA_COMPOSE_MEDIA_UNAVAILABLE')
    }
    return { clip, media, label: pickLabel(clip.mediaId, clip.nodeId) }
  })
  const trackSources = edl.tracks.map(track => {
    const media = ctx.mediaStore.get(track.mediaId)
    if (!media || media.status !== 'ready' || !media.mime.startsWith('audio/')) {
      throw new ComposeError('HUA_COMPOSE_MEDIA_UNAVAILABLE')
    }
    return { track, media, label: pickLabel(track.mediaId) }
  })

  const clipTitles = disambiguateMaterialTitles(clipSources.map(entry => entry.clip.title ?? entry.label?.title), '片段')
  const trackTitles = disambiguateMaterialTitles(trackSources.map(entry => entry.label?.title), '配乐')
  const totalCount = clipSources.length + trackSources.length
  const padWidth = Math.max(2, String(totalCount).length)

  const plans: Array<{ readonly media: MediaObject; item: ExportedComposeMaterialItem }> = []
  for (const [itemIndex, entry] of clipSources.entries()) {
    const index = plans.length + 1
    const title = entry.clip.title ?? clipTitles[itemIndex] ?? `片段 ${String(itemIndex + 1)}`
    const ext = extensions[entry.media.mime]
    const fileName = `${String(index).padStart(padWidth, '0')}-${sanitizeMaterialStem(title, 'clip')}.${ext}`
    const width = entry.media.width ?? null
    const height = entry.media.height ?? null
    plans.push({
      media: entry.media,
      item: {
        index,
        fileName,
        kind: 'video',
        role: 'clip',
        itemIndex,
        ...(entry.label?.nodeId !== undefined && { nodeId: entry.label.nodeId }),
        title,
        mimeType: entry.media.mime,
        bytes: entry.media.bytes,
        durationMs: entry.media.durationMs ?? null,
        dimensions: width !== null && height !== null ? { width, height } : null,
        width,
        height,
        fps: entry.media.fps ?? null,
        inMs: entry.clip.inMs,
        outMs: entry.clip.outMs,
        audio: entry.clip.audio,
        dissolveMs: entry.clip.dissolveMs,
      },
    })
  }
  for (const [itemIndex, entry] of trackSources.entries()) {
    const index = plans.length + 1
    const title = trackTitles[itemIndex] ?? `配乐 ${String(itemIndex + 1)}`
    const ext = extensions[entry.media.mime]
    const fileName = `${String(index).padStart(padWidth, '0')}-${sanitizeMaterialStem(title, 'track')}.${ext}`
    plans.push({
      media: entry.media,
      item: {
        index,
        fileName,
        kind: 'audio',
        role: 'track',
        itemIndex,
        ...(entry.label?.nodeId !== undefined && { nodeId: entry.label.nodeId }),
        title,
        mimeType: entry.media.mime,
        bytes: entry.media.bytes,
        durationMs: entry.media.durationMs ?? null,
        dimensions: null,
        width: null,
        height: null,
        fps: null,
        inMs: entry.track.inMs,
        outMs: entry.track.outMs,
        atMs: entry.track.atMs,
        gain: entry.track.gain,
      },
    })
  }

  const srt = renderComposeSrt(edl.captions)
  const jianyingExtensionConnected = hasJianyingExtension(ctx)

  try {
    await mkdir(targetDir, { recursive: true })
    await assertAbsent(join(targetDir, COMPOSE_MANIFEST_FILE_NAME))
    if (srt !== undefined) await assertAbsent(join(targetDir, COMPOSE_SUBTITLE_FILE_NAME))
    const names = new Set((await readdir(targetDir)).map(name => name.normalize('NFC').toLowerCase()))
    for (const plan of plans) {
      const fileName = reserveMediaName(names, plan.item.fileName, plan.media.mime)
      plan.item = { ...plan.item, fileName }
    }

    await using _transfer = beginTransfer(ctx)
    const batchToken = randomUUID()
    const stagedPairs: Array<{ readonly tempPath: string; readonly destPath: string }> = []
    const publishedPaths: string[] = []

    try {
      for (const [idx, plan] of plans.entries()) {
        signal.throwIfAborted()
        const tempPath = join(targetDir, `.hua-compose-${batchToken}-${String(idx)}.tmp`)
        stagedPairs.push({ tempPath, destPath: join(targetDir, plan.item.fileName) })
        await writeMediaCopy(ctx, plan.media, tempPath, signal)
      }

      const manifest: ComposeMaterialsManifest = {
        schema: 'hua.compose-materials-export.v1',
        version: 1,
        ...(canvasId !== undefined && { canvasId }),
        ...(canvasTitle !== undefined && { canvasTitle }),
        ...(taskId !== undefined && { taskId }),
        output: structuredClone(edl.output),
        durationMs,
        ...(srt !== undefined && { subtitleFile: COMPOSE_SUBTITLE_FILE_NAME }),
        jianyingExtensionConnected,
        deliveryKind: 'materials_bundle',
        manualGuide: JIANYING_EXTENSION_GUIDE_PATH,
        exportedAt: new Date().toISOString(),
        totalItems: plans.length,
        items: plans.map(plan => plan.item),
        captions: structuredClone(edl.captions),
      }
      const sidecars: Array<{ readonly name: string; readonly content: string }> = [
        { name: COMPOSE_MANIFEST_FILE_NAME, content: `${JSON.stringify(manifest, null, 2)}\n` },
      ]
      if (srt !== undefined) sidecars.unshift({ name: COMPOSE_SUBTITLE_FILE_NAME, content: srt })
      for (const { name, content } of sidecars) {
        signal.throwIfAborted()
        const tempPath = join(targetDir, `.hua-compose-${batchToken}-${name}.tmp`)
        stagedPairs.push({ tempPath, destPath: join(targetDir, name) })
        const handle = await open(tempPath, 'wx', 0o600)
        try {
          await handle.writeFile(content, { encoding: 'utf8', signal })
          await handle.chmod(0o644)
          await handle.sync()
        } finally {
          await handle.close()
        }
      }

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

      const totalBytes = plans.reduce((sum, plan) => sum + plan.media.bytes, 0)
      return {
        targetDir,
        manifestFile: COMPOSE_MANIFEST_FILE_NAME,
        ...(srt !== undefined && { subtitleFile: COMPOSE_SUBTITLE_FILE_NAME }),
        durationMs,
        totalItems: plans.length,
        totalBytes,
        jianyingExtensionConnected,
        deliveryKind: 'materials_bundle',
        manualGuide: JIANYING_EXTENSION_GUIDE_PATH,
        ...(!jianyingExtensionConnected && { notice: JIANYING_MATERIALS_NOTICE }),
        items: plans.map(plan => plan.item),
      }
    } finally {
      for (const pair of stagedPairs) {
        await rm(pair.tempPath, { force: true }).catch(() => undefined)
      }
    }
  } catch (cause) {
    if (cause instanceof ComposeError) throw cause
    throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED', { cause })
  }
}

/**
 * 先预检清单再打开系统目录选择器导出剪辑素材包；目标文件夹非空时自动创建不冲突的素材包子目录。
 * @param ctx - 提供成片预检、媒体库与重启保护的 Host 上下文。
 * @param request - 不含目标路径的剪辑素材包导出请求。
 * @param choose - 系统文件夹选择器，取消时返回空串。
 * @returns 用户取消或素材包落盘摘要。
 */
export async function exportComposeMaterialsWithDialog(
  ctx: Context,
  request: Omit<ExportComposeMaterialsRequest, 'targetDir'>,
  choose: (signal: AbortSignal) => Promise<string> = chooseTargetDirectory,
): Promise<{ kind: 'cancelled' } | { kind: 'saved'; result: ComposeMaterialsExportResult }> {
  await ctx.compose.validate(request.projectId, request.edl)
  let picked: string
  try {
    picked = await choose(request.signal)
  } catch (cause) {
    throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED', { cause })
  }
  if (!picked) return { kind: 'cancelled' }
  const targetDir = await resolveManualMaterialsDir(picked, request.canvasTitle)
  const result = await exportComposeMaterials(ctx, { ...request, targetDir })
  return { kind: 'saved', result }
}

/**
 * @param source - MED 原件路径。
 * @param bytes - MED 登记的完整长度。
 * @param signal - 客户端断开时中断复制。
 * @param choose - 返回用户确认的路径，取消时返回空串。
 * @param ctx - 复制成片期间注册重启检查的 Host 上下文。
 * @param name - 对话框中建议的文件名。
 * @returns 对话框取消或独占写入后的实际文件名，不含目录。
 */
export async function exportMovie(source: string, bytes: number, signal: AbortSignal, choose = chooseTarget, ctx?: Context, name = '成片.mp4'): Promise<ComposeSaveResult> {
  try {
    const target = await choose(signal, name)
    if (!target) return { kind: 'cancelled' }
    if (!isAbsolute(target)) throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED')
    await using _transfer = ctx && beginTransfer(ctx)
    const temporary = join(dirname(target), `.hua-${randomUUID()}.tmp`)
    const file = await open(temporary, 'wx', 0o600)
    try {
      await pipeline(createReadStream(source), file.createWriteStream(), { signal })
      if ((await stat(temporary)).size !== bytes) throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED')
      signal.throwIfAborted()
      return { kind: 'saved', fileName: await publishMovie(temporary, target, signal) }
    } finally {
      await file.close()
      await rm(temporary, { force: true })
    }
  } catch (cause) {
    throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED', { cause })
  }
}
