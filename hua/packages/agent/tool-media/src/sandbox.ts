/** 会话工作区目录边界、符号链接校验与本地媒体文件预检。 */

import type { BigIntStats } from 'node:fs'
import { lstat, mkdir, open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-working-directory'

/** 模型可见的画布媒体工具错误，不携带媒体库内部路径或原始系统异常。 */
export class CanvasMediaToolError extends HarnessError {
  /**
   * @param code - 稳定的工具或领域错误码。
   * @param message - 不含内部路径的修正指引。
   * @param options - 仅供宿主诊断的原始异常链。
   */
  constructor(override readonly code: string, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'CanvasMediaToolError'
  }
}

/** 当前会话被允许读写的规范化根目录与内部受保护目录。 */
export interface SessionAllowedSandbox {
  /** 会话主工作区规范路径。 */
  readonly canonicalCwd: string
  /** 会话主工作区原始拼写路径（用于兼容软链工作区根目录下的绝对路径拼写）。 */
  readonly rawCwd: string
  /** 当前会话允许读写的全部规范化物理目录。 */
  readonly allowedRoots: readonly string[]
  /** 严禁工具直接读写或暴露的媒体库内部存储目录。 */
  readonly protectedRoots: readonly string[]
}

/** 通过边界与签名预检的待导入工作区媒体文件。 */
export interface VerifiedImportSource {
  /** 调用方传入的相对或会话内显示路径。 */
  readonly requestedPath: string
  /** 位于允许目录内的规范化真实文件路径。 */
  readonly canonicalPath: string
  /** 不含目录的源文件基名。 */
  readonly fileName: string
  /** 预检时的文件字节大小。 */
  readonly bytes: number
  /** 预检时的设备号，与 `ino` 一起标识文件。 */
  readonly dev: bigint
  /** 预检时的索引节点号。 */
  readonly ino: bigint
  /** 预检识别出的媒体大类提示。 */
  readonly family: 'image' | 'video_or_audio' | 'audio'
}

/** 通过边界校验的待导出目标目录。 */
export interface VerifiedExportDirectory {
  /** 位于允许目录内的规范化目标文件夹路径。 */
  readonly canonicalDir: string
  /** 相对会话主工作区的安全显示路径（在额外授权目录中时为该授权根下的相对说明）。 */
  readonly displayDir: string
}

const CASE_SENSITIVE = process.platform !== 'win32'

const EXTENSION_FAMILIES: Readonly<Record<string, 'png' | 'jpeg' | 'gif' | 'webp' | 'bmff' | 'webm' | 'wav' | 'mp3' | 'ogg'>> = {
  '.png': 'png',
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.gif': 'gif',
  '.webp': 'webp',
  '.mp4': 'bmff',
  '.m4a': 'bmff',
  '.m4v': 'bmff',
  '.mov': 'bmff',
  '.webm': 'webm',
  '.wav': 'wav',
  '.mp3': 'mp3',
  '.ogg': 'ogg',
  '.oga': 'ogg',
  '.opus': 'ogg',
}

function comparable(path: string): string {
  return CASE_SENSITIVE ? path : path.toLowerCase()
}

function isLexicallyUnder(target: string, root: string): boolean {
  const left = comparable(target)
  const right = comparable(root)
  if (left === right) return true
  const prefix = right.endsWith(sep) ? right : `${right}${sep}`
  return left.startsWith(prefix)
}

async function statBigIntIfPresent(path: string): Promise<BigIntStats | undefined> {
  try {
    return await stat(path, { bigint: true })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
    throw error
  }
}

async function isSameOrUnderRoot(target: string, root: string): Promise<boolean> {
  if (isLexicallyUnder(target, root)) return true
  const rootInfo = await statBigIntIfPresent(root)
  if (!rootInfo) return false
  let current = target
  while (true) {
    const info = await statBigIntIfPresent(current)
    if (info && info.dev === rootInfo.dev && info.ino === rootInfo.ino) return true
    const parent = dirname(current)
    if (parent === current) return false
    current = parent
  }
}

function isProtectedPath(target: string, protectedRoots: readonly string[]): boolean {
  return protectedRoots.some(root => isLexicallyUnder(target, root))
}

async function isAllowedPath(
  target: string,
  allowedRoots: readonly string[],
  protectedRoots: readonly string[],
): Promise<boolean> {
  if (isProtectedPath(target, protectedRoots)) return false
  for (const root of allowedRoots) {
    if (await isSameOrUnderRoot(target, root)) return true
  }
  return false
}

async function resolveProtectedRoots(): Promise<string[]> {
  // 与媒体库解析数据目录的规则一致。
  const home = resolve(process.env.HUA_HOME ?? join(homedir(), '.hua'))
  const homes = await statBigIntIfPresent(home) ? [home, await realpath(home)] : [home]
  return [...new Set(homes.flatMap(base => ['media', 'media-derived', 'tmp'].map(entry => join(base, entry))))]
}

/**
 * 解析当前 Agent 会话允许读写的工作区目录集合，并在写入模式下强制遵守沙箱只读策略。
 * @param ctx - Host 插件上下文。
 * @param agent - 发起工具调用的当前会话 Agent。
 * @param access - 本次文件访问方向：`read`（导入）或 `write`（导出）。
 * @param signal - 调用取消信号。
 * @returns 已校验并规范化的允许根目录列表。
 */
export async function resolveSessionSandbox(
  ctx: Context,
  agent: Agent | undefined,
  access: 'read' | 'write',
  signal: AbortSignal,
): Promise<SessionAllowedSandbox> {
  signal.throwIfAborted()
  if (!agent) {
    throw new CanvasMediaToolError('HUA_CANVAS_AGENT_REQUIRED', '请在绑定画布的活跃会话中调用此工具。')
  }
  const sandboxPolicy = ctx.get('sandboxPolicy')
  const policy = sandboxPolicy?.resolve({ session: agent.session })
  if (access === 'write' && policy?.mode === 'read-only') {
    throw new CanvasMediaToolError(
      'HUA_MEDIA_SANDBOX_DENIED',
      '当前会话处于只读文件权限（read-only），不能向工作区导出文件。请切换为工作区可写权限后重试。',
    )
  }

  const workingDir = await ctx.get('workingDirectory')?.ensure(agent, signal)
  signal.throwIfAborted()
  const rawCwd = workingDir ?? agent.session.header.cwd ?? policy?.workspaceRoot
  if (!rawCwd || !isAbsolute(rawCwd) || rawCwd.includes('\0')) {
    throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '当前会话未配置有效的工作区目录，无法访问本地文件。')
  }

  let canonicalCwd: string
  try {
    canonicalCwd = await realpath(rawCwd)
    const info = await stat(canonicalCwd)
    if (!info.isDirectory()) throw new Error('workspace root is not a directory')
  } catch (error) {
    throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '当前会话工作区目录不存在或不可访问。', { cause: error })
  }

  const allowedRoots: string[] = [canonicalCwd]
  for (const extra of policy?.additionalWritableRoots ?? []) {
    if (!isAbsolute(extra) || extra.includes('\0')) {
      throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '会话额外授权目录配置无效。')
    }
    let canonicalExtra: string
    try {
      canonicalExtra = await realpath(extra)
      const info = await stat(canonicalExtra)
      if (!info.isDirectory()) throw new Error('additional root is not a directory')
    } catch (error) {
      throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '会话额外授权目录不存在或不可访问。', { cause: error })
    }
    if (relative(resolve(extra), canonicalExtra) !== '') {
      throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '会话额外授权目录不能使用符号链接路径。')
    }
    if (!allowedRoots.includes(canonicalExtra)) allowedRoots.push(canonicalExtra)
  }

  const protectedRoots = await resolveProtectedRoots()
  return {
    canonicalCwd,
    rawCwd: resolve(rawCwd),
    allowedRoots,
    protectedRoots,
  }
}

function normalizeCandidatePath(rawPath: string, sandbox: SessionAllowedSandbox): string {
  const trimmed = rawPath.trim()
  if (!trimmed || rawPath.includes('\0')) {
    throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '请提供非空且合法的会话内文件路径。')
  }
  if (!isAbsolute(trimmed)) {
    return resolve(sandbox.canonicalCwd, trimmed)
  }
  const resolved = resolve(trimmed)
  if (isLexicallyUnder(resolved, sandbox.rawCwd)) {
    const suffix = relative(sandbox.rawCwd, resolved)
    return suffix ? resolve(sandbox.canonicalCwd, suffix) : sandbox.canonicalCwd
  }
  return resolved
}

function findLexicalRoot(candidate: string, allowedRoots: readonly string[]): string | undefined {
  let matched: string | undefined
  for (const root of allowedRoots) {
    if (isLexicallyUnder(candidate, root)) {
      if (!matched || root.length > matched.length) matched = root
    }
  }
  return matched
}

/**
 * 自允许根目录逐段执行 `lstat`，拒绝任何悬空符号链接或指向允许目录之外/媒体库内部的符号链接。
 */
async function walkContainedSegments(
  matchedRoot: string,
  candidate: string,
  sandbox: SessionAllowedSandbox,
  mode: 'import-file' | 'export-dir',
  signal: AbortSignal,
): Promise<string> {
  if (isProtectedPath(candidate, sandbox.protectedRoots)) {
    throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '不允许直接访问媒体库内部存储目录。')
  }
  const rel = relative(matchedRoot, candidate)
  const parts = rel ? rel.split(sep).filter(Boolean) : []
  let current = matchedRoot

  for (const [index, part] of parts.entries()) {
    signal.throwIfAborted()
    const next = join(current, part)
    let entry
    try {
      entry = await lstat(next)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        if (mode === 'import-file') {
          throw new CanvasMediaToolError('HUA_MEDIA_FILE_NOT_FOUND', '找不到指定的媒体文件，请确认文件位于当前会话工作区内。', { cause: error })
        }
        return join(current, ...parts.slice(index))
      }
      if (code === 'ENOTDIR') {
        throw new CanvasMediaToolError(
          mode === 'import-file' ? 'HUA_MEDIA_FILE_NOT_FOUND' : 'HUA_MEDIA_INVALID_ARGS',
          mode === 'import-file' ? '指定的媒体文件路径无效。' : '导出路径的上级包含非文件夹条目，请更换目标文件夹。',
          { cause: error },
        )
      }
      throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '无法校验目标路径的访问权限。', { cause: error })
    }

    if (entry.isSymbolicLink()) {
      let resolvedTarget: string
      try {
        resolvedTarget = await realpath(next)
      } catch (error) {
        throw new CanvasMediaToolError(
          'HUA_MEDIA_SANDBOX_DENIED',
          '拒绝访问悬空或指向会话允许目录之外的符号链接。',
          { cause: error },
        )
      }
      if (!(await isAllowedPath(resolvedTarget, sandbox.allowedRoots, sandbox.protectedRoots))) {
        throw new CanvasMediaToolError(
          'HUA_MEDIA_SANDBOX_DENIED',
          '拒绝访问指向会话允许目录之外的符号链接。',
        )
      }
      const targetInfo = await stat(resolvedTarget)
      if (index < parts.length - 1 && !targetInfo.isDirectory()) {
        throw new CanvasMediaToolError(
          mode === 'import-file' ? 'HUA_MEDIA_FILE_NOT_FOUND' : 'HUA_MEDIA_INVALID_ARGS',
          '路径中的符号链接不指向文件夹。',
        )
      }
      if (mode === 'export-dir' && index === parts.length - 1 && !targetInfo.isDirectory()) {
        throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '导出目标路径必须是一个文件夹。')
      }
      current = resolvedTarget
      continue
    }

    const isLast = index === parts.length - 1
    if (!isLast && !entry.isDirectory()) {
      throw new CanvasMediaToolError(
        mode === 'import-file' ? 'HUA_MEDIA_FILE_NOT_FOUND' : 'HUA_MEDIA_INVALID_ARGS',
        mode === 'import-file' ? '指定的媒体文件路径无效。' : '导出路径的上级不是文件夹，请更换目标文件夹。',
      )
    }
    if (isLast && mode === 'export-dir' && !entry.isDirectory()) {
      throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '导出目标已存在且不是文件夹，请指定新的文件夹路径。')
    }
    current = next
  }

  return current
}

function detectHeaderFamily(header: Uint8Array): {
  readonly signature: 'png' | 'jpeg' | 'gif' | 'webp' | 'bmff' | 'webm' | 'wav' | 'mp3' | 'ogg'
  readonly family: VerifiedImportSource['family']
} | undefined {
  if (header.byteLength < 4) return undefined
  const tag = Buffer.from(header.subarray(0, 16)).toString('latin1')
  if (tag.startsWith('\x89PNG')) return { signature: 'png', family: 'image' }
  if (tag.startsWith('\xff\xd8\xff')) return { signature: 'jpeg', family: 'image' }
  if (tag.startsWith('GIF8')) return { signature: 'gif', family: 'image' }
  if (tag.startsWith('RIFF') && tag.slice(8, 12) === 'WEBP') return { signature: 'webp', family: 'image' }
  if (tag.slice(4, 8) === 'ftyp') return { signature: 'bmff', family: 'video_or_audio' }
  if (tag.startsWith('\x1a\x45\xdf\xa3')) return { signature: 'webm', family: 'video_or_audio' }
  if (tag.startsWith('RIFF') && tag.slice(8, 12) === 'WAVE') return { signature: 'wav', family: 'audio' }
  if (tag.startsWith('OggS')) return { signature: 'ogg', family: 'audio' }
  if (tag.startsWith('ID3') || (header[0] === 0xff && ((header[1] ?? 0) & 0xe0) === 0xe0)) {
    return { signature: 'mp3', family: 'audio' }
  }
  return undefined
}

/**
 * 校验待导入文件位于当前会话允许目录内、不含外部符号链接、未超限，且文件头与扩展名均为受支持的图片、视频或音频。
 * @param rawPath - 模型传入的文件路径。
 * @param sandbox - 当前会话允许读写的目录边界。
 * @param maxImportFileBytes - 单文件最大允许字节数。
 * @param signal - 调用取消信号。
 * @returns 已校验的导入源信息。
 */
export async function verifyImportFile(
  rawPath: string,
  sandbox: SessionAllowedSandbox,
  maxImportFileBytes: number,
  signal: AbortSignal,
): Promise<VerifiedImportSource> {
  signal.throwIfAborted()
  const candidate = normalizeCandidatePath(rawPath, sandbox)
  const matchedRoot = findLexicalRoot(candidate, sandbox.allowedRoots)
  if (!matchedRoot) {
    throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '只能导入当前会话允许目录内的文件，拒绝访问越界路径。')
  }

  const walked = await walkContainedSegments(matchedRoot, candidate, sandbox, 'import-file', signal)
  let canonicalPath: string
  try {
    canonicalPath = await realpath(walked)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new CanvasMediaToolError('HUA_MEDIA_FILE_NOT_FOUND', '找不到指定的媒体文件，请确认路径无误。', { cause: error })
    }
    throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '无法解析目标媒体文件。', { cause: error })
  }

  if (!(await isAllowedPath(canonicalPath, sandbox.allowedRoots, sandbox.protectedRoots))) {
    throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '拒绝导入会话允许目录之外或媒体库内部的文件。')
  }

  const fileStat = await stat(canonicalPath, { bigint: true })
  const bytes = Number(fileStat.size)
  if (!fileStat.isFile()) {
    throw new CanvasMediaToolError('HUA_MEDIA_UNSUPPORTED_TYPE', '只能导入普通图片、视频或音频文件，不支持目录或特殊文件。')
  }
  if (bytes === 0) {
    throw new CanvasMediaToolError('HUA_MEDIA_UNSUPPORTED_TYPE', '媒体文件为空，请先确认脚本已完整写入文件。')
  }
  if (bytes > maxImportFileBytes) {
    throw new CanvasMediaToolError(
      'HUA_MEDIA_TOO_LARGE',
      `文件大小超出单次导入上限（最大 ${maxImportFileBytes} 字节），请压缩或裁剪后重试。`,
    )
  }

  const ext = extname(canonicalPath).toLowerCase()
  const expectedSignature = ext ? EXTENSION_FAMILIES[ext] : undefined
  if (ext && !expectedSignature) {
    throw new CanvasMediaToolError(
      'HUA_MEDIA_UNSUPPORTED_TYPE',
      '仅支持导入 PNG、JPEG、WebP、GIF 图片，MP4、WebM 视频，或 MP3、WAV、M4A、OGG 音频文件。',
    )
  }

  const handle = await open(canonicalPath, 'r')
  const header = Buffer.alloc(16)
  let bytesRead = 0
  try {
    const readResult = await handle.read(header, 0, 16, 0)
    bytesRead = readResult.bytesRead
  } finally {
    await handle.close()
  }
  signal.throwIfAborted()

  const detected = detectHeaderFamily(header.subarray(0, bytesRead))
  if (!detected || (expectedSignature !== undefined && detected.signature !== expectedSignature)) {
    throw new CanvasMediaToolError(
      'HUA_MEDIA_UNSUPPORTED_TYPE',
      '文件内容与支持的媒体格式不符，请确认文件是有效的图片、视频或音频。',
    )
  }

  return {
    requestedPath: rawPath.trim(),
    canonicalPath,
    fileName: basename(candidate),
    bytes,
    dev: fileStat.dev,
    ino: fileStat.ino,
    family: detected.family,
  }
}

/**
 * 校验并准备位于当前会话允许目录内的导出目标文件夹，拒绝越界路径和外部符号链接。
 * @param rawDirectory - 模型传入的导出文件夹路径。
 * @param sandbox - 当前会话允许读写的目录边界。
 * @param signal - 调用取消信号。
 * @returns 已创建并二次校验的规范化导出目录与安全显示路径。
 */
export async function ensureExportDirectory(
  rawDirectory: string,
  sandbox: SessionAllowedSandbox,
  signal: AbortSignal,
): Promise<VerifiedExportDirectory> {
  signal.throwIfAborted()
  const candidate = normalizeCandidatePath(rawDirectory, sandbox)
  const matchedRoot = findLexicalRoot(candidate, sandbox.allowedRoots)
  if (!matchedRoot) {
    throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '只能导出到当前会话允许目录内的文件夹，拒绝访问越界路径。')
  }

  const walked = await walkContainedSegments(matchedRoot, candidate, sandbox, 'export-dir', signal)
  signal.throwIfAborted()
  await mkdir(walked, { recursive: true })
  const canonicalDir = await realpath(walked)
  if (!(await isAllowedPath(canonicalDir, sandbox.allowedRoots, sandbox.protectedRoots))) {
    throw new CanvasMediaToolError('HUA_MEDIA_SANDBOX_DENIED', '拒绝导出到会话允许目录之外或媒体库内部目录。')
  }
  const dirStat = await stat(canonicalDir)
  if (!dirStat.isDirectory()) {
    throw new CanvasMediaToolError('HUA_MEDIA_INVALID_ARGS', '导出目标路径必须是一个文件夹。')
  }

  const relToCwd = relative(sandbox.canonicalCwd, canonicalDir)
  const underCwd = relToCwd === '' || (!relToCwd.startsWith('..') && !isAbsolute(relToCwd))
  const displayDir = underCwd ? (relToCwd || '.') : basename(canonicalDir)

  return { canonicalDir, displayDir }
}
