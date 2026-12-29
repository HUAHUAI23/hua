import type { MediaObjectId } from '@hua/ids'

/** Same-origin prefix served by `@hua/media-store`'s `mediaRoute`. */
export const MEDIA_ROUTE_PREFIX = '/hua/media'

/** Default thumbnail recipe revision matching MED §6. */
export const DEFAULT_THUMB_REV = '1'

/** Minimum image viewer zoom ratio. */
export const MIN_ZOOM = 0.25

/** Maximum image viewer zoom ratio. */
export const MAX_ZOOM = 5

/** Zoom step multiplier for toolbar buttons and keyboard shortcuts. */
export const ZOOM_STEP = 0.25

/** Entry surface that opened the media viewer. */
export type MediaViewerSource = 'canvas' | 'card' | 'gallery'

/** One image or video item displayed in the media viewer or thumbnail strip. */
export interface MediaViewerItem {
  /** Stable media object ID resolved against `/hua/media/:id`. */
  readonly mediaId?: MediaObjectId
  /** Explicit original media URL override (for example, a local preview `blob:` URL). */
  readonly src?: string
  /** Explicit thumbnail URL override (defaults to `/hua/media/:id?v=thumb&rev=1`). */
  readonly thumbSrc?: string
  /** Optional poster image URL for video items. */
  readonly posterSrc?: string
  /** Media modality. */
  readonly kind: 'image' | 'video'
  /** Optional display title and accessible label. */
  readonly title?: string
  /** Optional MIME type metadata. */
  readonly mime?: string
  /** Optional intrinsic width in pixels. */
  readonly width?: number
  /** Optional intrinsic height in pixels. */
  readonly height?: number
  /** Optional file size in bytes. */
  readonly bytes?: number
  /** Optional duration in milliseconds (for video items). */
  readonly durationMs?: number
  /** Canvas image actions. The viewer closes before opening either editor. */
  readonly onAnnotate?: (() => void) | undefined
  readonly onCrop?: (() => void) | undefined
}

/** Payload for opening the frame-wide media viewer overlay. */
export interface MediaViewerOpenRequest {
  /** Ordered list of media items navigable via Left/Right arrows. */
  readonly items: readonly MediaViewerItem[]
  /** Initial active index (clamped into `[0, items.length - 1]`). */
  readonly index?: number
  /** Originating surface (`canvas` thumbnail, `card` in conversation, or `gallery`). */
  readonly source?: MediaViewerSource
}

/** Client service contract exposed as `ctx.huaMedia`. */
export interface MediaViewerService {
  /**
   * Open the frame-wide media viewer with one or more media items.
   * @param request - Items to display and optional starting index/source.
   */
  open(request: MediaViewerOpenRequest): void
  /** Close the media viewer if currently open. */
  close(): void
  /**
   * Report whether the media viewer is currently open.
   * @returns `true` when the viewer overlay is open.
   */
  isOpen(): boolean
}

/**
 * Build the same-origin original media route URL for a persisted media object.
 * @param id - Stable media object ID.
 * @returns Same-origin `/hua/media/<id>` URL.
 */
export function mediaOriginalUrl(id: MediaObjectId): string {
  return `${MEDIA_ROUTE_PREFIX}/${encodeURIComponent(id)}`
}

/**
 * Build the same-origin thumbnail route URL for a persisted media object.
 * @param id - Stable media object ID.
 * @param rev - Thumbnail recipe revision (defaults to `'1'`).
 * @returns Same-origin `/hua/media/<id>?v=thumb&rev=<rev>` URL.
 */
export function mediaThumbUrl(id: MediaObjectId, rev = DEFAULT_THUMB_REV): string {
  return `${MEDIA_ROUTE_PREFIX}/${encodeURIComponent(id)}?v=thumb&rev=${encodeURIComponent(rev)}`
}

/**
 * Resolve the original media URL for on-demand loading in the viewer.
 * @param item - Media viewer item.
 * @returns Original media URL or empty string when neither `src` nor `mediaId` is present.
 */
export function resolveOriginalUrl(item: MediaViewerItem): string {
  if (item.src) return item.src
  if (item.mediaId) return mediaOriginalUrl(item.mediaId)
  return ''
}

/**
 * Resolve the lightweight thumbnail URL for canvas nodes and conversation cards.
 * @param item - Media viewer item.
 * @returns Thumbnail URL or empty string when unavailable.
 */
export function resolveThumbUrl(item: MediaViewerItem): string {
  if (item.thumbSrc) return item.thumbSrc
  if (item.mediaId) return mediaThumbUrl(item.mediaId)
  if (item.posterSrc) return item.posterSrc
  return item.src ?? ''
}

/**
 * Clamp a gallery index into valid bounds.
 * @param index - Requested item index.
 * @param length - Total number of items.
 * @returns Valid zero-based index (or `0` when empty).
 */
export function clampIndex(index: number | undefined, length: number): number {
  if (length <= 0 || index === undefined || !Number.isFinite(index)) return 0
  return Math.min(length - 1, Math.max(0, Math.trunc(index)))
}

/**
 * Clamp a zoom ratio into `[MIN_ZOOM, MAX_ZOOM]` rounded to two decimal places.
 * @param value - Candidate zoom factor.
 * @returns Bounded zoom factor.
 */
export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return 1
  const bounded = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value))
  return Math.round(bounded * 100) / 100
}

/**
 * Format a byte count into a compact human-readable string.
 * @param bytes - Non-negative byte length.
 * @returns Formatted size string (e.g. `1.4 MB`), or `undefined` when invalid.
 */
export function formatBytes(bytes: number | undefined): string | undefined {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return undefined
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * Format playback time in seconds as `m:ss` or `h:mm:ss`.
 * @param seconds - Non-negative time in seconds.
 * @returns Formatted timestamp string.
 */
export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00'
  const total = Math.floor(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const paddedSecs = String(secs).padStart(2, '0')
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${paddedSecs}`
  return `${mins}:${paddedSecs}`
}
