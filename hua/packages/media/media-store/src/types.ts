import type { LibrarySelection } from './library-types.ts'
import type { MediaFilter, MediaPage, MediaTasks } from './library.ts'
import type { ImageRuntime } from '@hua/media-derive'
import type { ReadableStream } from 'node:stream/web'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { CanvasId, MediaObjectId, ProjectId } from '@hua/ids'
import type { SqliteSession } from '@hua/db'
import Schema from '@deepseek-ai/schemastery'
import { z } from 'zod'

/** Import and recovery limits for the Host. */
export const Config = Schema.object({
  maxImportBytes: Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(1024 ** 3),
  remoteFetchMaxBytes: Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(512 * 1024 ** 2),
  remoteCheckpointBytes: Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(4 * 1024 ** 2),
  remoteFetchTimeoutMs: Schema.natural().min(1).max(2147483647).default(120_000),
  maxRedirects: Schema.natural().max(20).default(5),
  deriveConcurrency: Schema.natural().min(1).max(64).default(2),
  deriveTimeoutMs: Schema.natural().min(1).max(2147483647).default(30_000),
  maxCollageImages: Schema.natural().min(2).max(128).default(24),
  maxCollageEdge: Schema.natural().min(1).max(32768).default(16384),
  maxCollagePixels: Schema.natural().min(1).max(128_000_000).default(32_000_000),
  maxFrames: Schema.natural().min(1).max(1024).default(32),
  maxFrameDurationMs: Schema.natural().min(1).max(2147483647).default(600_000),
  maxFrameBytes: Schema.natural().min(1).max(2147483647).default(64 * 1024 ** 2),
  tempFileRetentionMs: Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(86400000),
  unreferencedRetentionMs: Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(7 * 86400000),
  trashRetentionMs: Schema.natural().min(1).max(Number.MAX_SAFE_INTEGER).default(30 * 86400000),
  gcIdleMs: Schema.natural().min(1).max(2147483647).default(60_000),
  gcBatchSize: Schema.natural().min(1).max(10000).default(100),
})
export type Config = ReturnType<typeof Config>

export const extensions = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/wav': 'wav',
  'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'text/plain': 'txt', 'text/markdown': 'md',
  'application/pdf': 'pdf',
} as const

/** SQLite projection, validated before using a stored digest as a path. */
export const objectSchema = z.object({
  id: MediaObjectIdSchema, sha256: z.string().regex(/^[a-f0-9]{64}$/),
  mime: z.enum(extensionsKeys()), bytes: z.int().nonnegative(),
  width: z.int().positive().nullable(), height: z.int().positive().nullable(),
  fps: z.number().positive().nullable(),
  durationMs: z.int().nonnegative().nullable(), hasAudio: z.union([z.literal(0), z.literal(1)]).nullable()
    .transform(value => value === null ? null : value === 1),
  purpose: z.enum(['upload', 'generation_output', 'derived', 'chat_attachment', 'compose_output']),
  sourceKind: z.enum(['file', 'stream', 'url']), status: z.enum(['ready', 'trashed', 'purging', 'purged']),
})
function extensionsKeys() { return Object.keys(extensions) as (keyof typeof extensions)[] }

export type MediaObject = Readonly<z.output<typeof objectSchema>>
/** Import-time measurements. FPS is null for stills, audio and unknown video rates. */
export type MediaMetadata = Pick<MediaObject, 'mime' | 'width' | 'height' | 'durationMs' | 'fps' | 'hasAudio'>
export type MediaPurpose = MediaObject['purpose']
export interface MediaOwnerRef { readonly kind: string; readonly id: string; readonly role: string }
/**
 * Resolves one owner ID and reference role of a registered kind to its project. Undefined means the owner grants no project access,
 * for example after its entity was deleted or when the owner is not project-scoped.
 */
export type MediaOwnerScope = (ownerId: string, role?: string) => ProjectId | undefined
/** Optional canvas and filename of this reference. Listing metadata never grants project access. */
export type MediaOwnerDetails = (ownerId: string, mediaId: MediaObjectId) => {
  readonly canvasId: CanvasId
  readonly title?: string
} | undefined
/** Generation outputs reject plain text, Markdown and PDF before publication. */
export interface ImportOptions {
  purpose: MediaPurpose
  owner?: MediaOwnerRef
  signal?: AbortSignal
  maxDurationMs?: number
  /** Joins the transaction that makes the object ready. A throw rolls the media record back and fails the import. */
  onCommit?: (object: MediaObject, session: SqliteSession) => void
}
export interface ImportUrlOptions extends ImportOptions {
  headers?: Readonly<Record<string, string>>
  /** Overrides the Host redirect limit. Zero keeps the request on the supplied host. */
  maxRedirects?: number
  /** Exact loopback origin approved by the development cloud route for a redirect-free output download. */
  cloudLoopbackOrigin?: string
  /** Promised content. A mismatch fails as HUA_MEDIA_REMOTE_FETCH_FAILED before anything is published. */
  expected?: Readonly<{ sha256?: string; bytes?: number; mime?: string }>
}
/** Inclusive byte offsets. */
export interface ByteRange { start: number; end: number }
export interface OpenedMedia { object: MediaObject; range: ByteRange; stream: ReadableStream<Uint8Array> }
export const THUMB_REV = '1'
export type MediaVariant = 'original' | 'thumb' | 'poster' | 'tail_frame'

/** Host-only media API. Reference mutations can join the caller's transaction. */
export interface MediaStore {
  importFile(path: string, options: ImportOptions & { move?: boolean }): Promise<MediaObject>
  importStream(stream: ReadableStream<Uint8Array>, options: ImportOptions & { mimeHint?: string }): Promise<MediaObject>
  importUrl(url: string, options: ImportUrlOptions): Promise<MediaObject>
  get(id: MediaObjectId): MediaObject | undefined
  open(id: MediaObjectId, range?: ByteRange, signal?: AbortSignal): Promise<OpenedMedia>
  ref(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession): void
  unref(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession): void
  /** Restore retained bytes and add the owner in one transaction. Purging and expired objects reject the request. */
  restore(id: MediaObjectId, owner: MediaOwnerRef, session?: SqliteSession): MediaObject
  urlFor(id: MediaObjectId, variant?: MediaVariant): string
  registerOwnerKind(kind: string, persistence: 'backup' | 'local'): () => void
  /** The domain that owns `kind` maps its owner IDs to projects. A second active resolver for one kind conflicts. */
  registerOwnerScope(kind: string, resolve: MediaOwnerScope, details?: MediaOwnerDetails): () => void
  /**
   * True when at least one active `media_refs` or `media_runtime_refs` owner resolves to `projectId`. Ignores object
   * status; callers read availability through `get`. Throws `HUA_MEDIA_OWNER_SCOPE_MISSING` when an active owner kind
   * has no registered resolver. Errors from invoked resolvers propagate to the caller.
   */
  projectAccess(projectId: ProjectId, mediaId: MediaObjectId): boolean
}
export interface MediaStoreHost extends MediaStore {
  /** List available originals, optionally restricted to active references in one project or canvas. */
  list(filter: MediaFilter, tasks?: MediaTasks): MediaPage
  /**
   * Remove originals from the global library in one transaction, preserving all non-library owners.
   * @param items Unique media IDs and revisions observed before confirmation. Stale selections abort the batch.
   */
  removeFromLibrary(items: readonly LibrarySelection[]): void
  readonly imageRuntime?: ImageRuntime
  pathFor(id: MediaObjectId): string
  /**
   * @param frameId - Imported PNG original.
   * @returns Ready videos whose completed Host tail frame matches the PNG bytes. Callers check access separately.
   */
  tailFrameSources(frameId: MediaObjectId): readonly MediaObjectId[]
}

export type MediaErrorCode = 'HUA_MEDIA_NOT_FOUND' | 'HUA_MEDIA_UNAVAILABLE' | 'HUA_MEDIA_FILE_MISSING'
  | 'HUA_MEDIA_UNSUPPORTED_TYPE' | 'HUA_MEDIA_TOO_LARGE' | 'HUA_MEDIA_IMPORT_FAILED'
  | 'HUA_MEDIA_DURATION_LIMIT' | 'HUA_MEDIA_REFERENCE_CONFLICT' | 'HUA_MEDIA_IN_USE' | 'HUA_MEDIA_REMOTE_URL_BLOCKED'
  | 'HUA_MEDIA_REMOTE_FETCH_FAILED' | 'HUA_MEDIA_DERIVE_FAILED' | 'HUA_MEDIA_OWNER_SCOPE_MISSING'

/** Foreign error messages may contain paths, signed URLs or HTTP headers. */
export class MediaError extends HarnessError {
  constructor(override readonly code: MediaErrorCode, readonly reason?: 'ENOSPC' | 'FFMPEG_UNAVAILABLE' | 'LINK_REJECTED') {
    super(code, code)
    this.name = 'MediaError'
  }
}
