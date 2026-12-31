/** Share only public media metadata with the client. */
import type { CanvasId, MediaObjectId, ProjectId } from '@hua/ids'

/** 原件 MIME 对应的文件扩展名。 */
export const extensions = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/wav': 'wav',
  'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'text/plain': 'txt', 'text/markdown': 'md',
  'application/pdf': 'pdf',
} as const

const suffixes = new Map<string, string>(Object.entries(extensions))

/**
 * @param title - 节点、成片或素材名称。
 * @param mime - 已知时用原件格式确定扩展名。
 * @param serial - 首个同名副本从 1 开始编号。
 * @returns 可在 Windows、macOS 和 Linux 间复制的单个文件名。
 */
export function mediaFileName(title: string, mime?: string, serial = 0): string {
  const extension = mime && suffixes.get(mime)
  const clean = title.normalize('NFC').replace(/[\p{Cc}\\/:*?"<>|]+/gu, '-').trim()
  const base = extension ? clean.replace(/\.(?:mp4|mov|m4v|webm|mp3|m4a|aac|wav|ogg|flac|png|jpe?g|webp|gif|txt|md|pdf)$/iu, '') : clean
  let stem = Array.from(base).slice(0, 58).join('').replace(/^[.\s-]+|[.\s-]+$/gu, '')
  if (!stem || /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu.test(stem)) stem = extension === 'mp4' ? '成片' : '素材'
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(stem)) stem = '_' + stem
  return stem + (serial ? ` (${serial})` : '') + (extension ? '.' + extension : '')
}

/**
 * @param used - 本批已使用的名称，按不区分大小写的文件系统处理。
 * @param title - 媒体标题。
 * @param mime - 原件 MIME。
 * @returns 加入已用集合的唯一文件名。
 */
export function reserveMediaName(used: Set<string>, title: string, mime: string): string {
  let serial = 0
  let name = mediaFileName(title, mime)
  while (used.has(name.toLowerCase())) name = mediaFileName(title, mime, ++serial)
  used.add(name.toLowerCase())
  return name
}

export interface MediaFilter {
  readonly kind?: 'image' | 'video' | 'audio' | 'movie'
  readonly source?: 'generated' | 'upload'
  readonly projectId?: ProjectId
  readonly canvasId?: CanvasId
  readonly search?: string
  readonly cursor?: string
  readonly limit?: number
}

/** Version observed when the user selected a local original. */
export interface LibrarySelection {
  readonly id: MediaObjectId
  readonly revision: number
}

export interface LibraryMedia extends LibrarySelection {
  readonly model?: string
  readonly prompt?: string
  readonly sourceCanvasId?: CanvasId
  readonly kind: 'image' | 'video' | 'audio' | 'movie'
  readonly source: 'generated' | 'upload'
  readonly title: string
  readonly mime: string
  readonly createdAt: number
  readonly width: number | null
  readonly height: number | null
  readonly durationMs: number | null
  readonly projectIds: ProjectId[]
  readonly canvasIds: CanvasId[]
}

export interface MediaPage {
  readonly items: LibraryMedia[]
  /** Canvas details unavailable on this page. Originals remain visible. */
  readonly unreadableCanvasIds?: readonly CanvasId[]
  readonly incomplete?: boolean
  readonly next?: string
}
