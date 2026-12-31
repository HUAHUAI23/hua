/** Read local originals by creation time. Owner services resolve their own project and task records. */
import { CanvasIdSchema, GenTaskIdSchema, MediaObjectIdSchema, ProjectIdSchema } from '@hua/contracts'
import type { SqliteSession } from '@hua/db'
import type { CanvasId, GenTaskId, ProjectId } from '@hua/ids'
import { z } from 'zod'
import type { MediaOwnerDetails, MediaOwnerScope } from './types.ts'

import type { LibraryMedia, MediaFilter, MediaPage } from './library-types.ts'
export type { LibraryMedia, MediaFilter, MediaPage } from './library-types.ts'

/** Narrow read access avoids depending on the generation plugin that consumes this store. */
export interface MediaTasks {
  get(id: GenTaskId): {
    readonly origin: { readonly canvasId?: CanvasId }
    readonly model: string
    readonly draft: { readonly params?: Readonly<Record<string, unknown>> }
  } | undefined
}

const query = z.strictObject({
  kind: z.enum(['image', 'video', 'audio', 'movie']).optional(),
  source: z.enum(['generated', 'upload']).optional(),
  projectId: ProjectIdSchema.optional(),
  canvasId: CanvasIdSchema.optional(),
  search: z.string().max(512).optional(),
  cursor: z.string().regex(/^\d{1,16}:[\da-f-]{36}$/).optional(),
  limit: z.int().min(1).max(100).default(48),
})
const rowSchema = z.object({
  id: MediaObjectIdSchema, createdAt: z.int().nonnegative(), mime: z.string(),
  width: z.int().nullable(), height: z.int().nullable(), durationMs: z.int().nullable(),
  purpose: z.string(), revision: z.int().nonnegative(),
})
const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase()

/** Project authorization and optional canvas metadata registered by one owning domain. */
export interface OwnerResolvers {
  readonly resolve: MediaOwnerScope
  readonly details: MediaOwnerDetails | undefined
}

type Row = z.output<typeof rowSchema>
type Filter = z.output<typeof query>
interface Reference {
  source?: LibraryMedia['source']
  kind: LibraryMedia['kind']
  projectId?: ProjectId
  canvasId?: CanvasId
  title?: string
  model?: string
  prompt?: string
}

function mediaKind(mime: string) {
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  return 'image'
}

export type ReadFailure = (id: string, error: unknown, canvasId?: CanvasId) => void

function reference(row: Row, owner: string, id: string, role: string, scope: OwnerResolvers | undefined,
  filter: Filter, failed: ReadFailure, tasks?: MediaTasks): Reference | undefined {
  if (owner === 'task' && role !== 'result') return
  if (owner === 'compose_job' && role !== 'output') return
  const canvasId = owner === 'canvas_node' ? CanvasIdSchema.safeParse(id.split(':', 1)[0]).data : undefined
  if (owner === 'canvas_node' && !canvasId) return
  if (canvasId && filter.canvasId && canvasId !== filter.canvasId) return
  const kind = owner === 'compose_job' ? 'movie' : mediaKind(row.mime)
  const uploaded = owner === 'library_upload' || owner === 'chat_attachment' || role === 'upload'
  const generated = owner === 'task' || owner === 'compose_job'
  // Keep source attribution for other bindings of these bytes, even when details cannot match.
  const excluded = (filter.kind && filter.kind !== kind)
    || (filter.source === 'generated' && uploaded) || (filter.source === 'upload' && generated)
  function lookup<T>(read: () => T): T | undefined {
    try {
      return read()
    } catch (error) {
      if (!excluded) failed(id, error, canvasId)
      return undefined
    }
  }
  const projectId = lookup(() => scope?.resolve(id, role))
  if (filter.projectId && projectId !== filter.projectId) return
  const ref: Reference = { kind, ...(projectId && { projectId }) }
  if (uploaded) ref.source = 'upload'
  if (generated) ref.source = 'generated'
  if (excluded) return ref
  if (owner === 'task') {
    const parsed = GenTaskIdSchema.safeParse(id)
    const task = parsed.success && lookup(() => tasks?.get(parsed.data))
    if (task) {
      if (task.origin.canvasId) ref.canvasId = task.origin.canvasId
      const prompt = task.draft.params?.prompt
      ref.model = task.model
      if (typeof prompt === 'string' && prompt.trim()) ref.prompt = prompt
      ref.title = ref.prompt?.trim().slice(0, 160) ?? task.model
    }
  } else if (owner === 'compose_job') {
    const details = lookup(() => scope?.details?.(id, row.id))
    if (details) ref.canvasId = details.canvasId
    if (details?.title) ref.title = details.title
  } else if (canvasId) {
    // A missing binding is stale. An unreadable binding still owns the original.
    const details = lookup(() => scope?.details?.(id, row.id) ?? null)
    if (scope?.details && details === null) return
    ref.canvasId = canvasId
    if (details?.title) ref.title = details.title
  } else if (owner === 'library_upload') {
    ref.title = role
  }
  return ref
}

// A binding carries ownership, but only an import or an output establishes a source.
// Never copy titles or other projects' sources onto a binding of the same bytes.
function resolveSources(refs: Reference[], purpose: string) {
  const sources = new Map<ProjectId | CanvasId, LibraryMedia['source']>()
  for (const ref of refs) {
    if (!ref.source) continue
    const id = ref.projectId ?? ref.canvasId
    if (id && (ref.source === 'generated' || !sources.has(id))) sources.set(id, ref.source)
  }
  const original = purpose === 'generation_output' || purpose === 'compose_output' ? 'generated' : 'upload'
  return refs.map(ref => {
    const id = ref.projectId ?? ref.canvasId
    return { ...ref, source: ref.source ?? (id && sources.get(id)) ?? original }
  })
}

function describe(db: SqliteSession, row: Row, filter: Filter,
  scopes: ReadonlyMap<string, OwnerResolvers>, failed: ReadFailure, tasks?: MediaTasks): LibraryMedia | undefined {
  if (filter.kind && filter.kind !== 'movie' && filter.kind !== mediaKind(row.mime)) return
  const refs: Reference[] = []
  const owners = db.all(`SELECT owner_kind,owner_id,role FROM media_refs WHERE media_id=? AND deleted_at IS NULL
    UNION ALL SELECT owner_kind,owner_id,role FROM media_runtime_refs WHERE media_id=? ORDER BY owner_kind,owner_id,role`, [row.id, row.id])
  for (const owner of owners) {
    const kind = String(owner.owner_kind)
    const ref = reference(row, kind, String(owner.owner_id), String(owner.role), scopes.get(kind), filter, failed, tasks)
    if (ref) refs.push(ref)
  }
  // An original can still be available before its first binding or during the GC grace period.
  if (!refs.length && !filter.projectId && !filter.canvasId && row.purpose !== 'derived') {
    const movie = row.purpose === 'compose_output'
    refs.push({ kind: movie ? 'movie' : mediaKind(row.mime) })
  }
  const term = normalize(filter.search ?? '')
  const matchesObject = row.id.includes(term) || row.mime.includes(term)
  const matches = resolveSources(refs, row.purpose).filter(ref => (!filter.canvasId || filter.canvasId === ref.canvasId)
    && (!filter.kind || filter.kind === ref.kind)
    && (!filter.source || filter.source === ref.source)
    && (matchesObject || (ref.title && normalize(ref.title).includes(term))))
  const selected = matches.find(ref => ref.kind === 'movie')
    ?? matches.find(ref => ref.model)
    ?? matches.find(ref => ref.source === 'generated' && ref.title)
    ?? matches.find(ref => ref.source === 'generated')
    ?? matches.find(ref => ref.title) ?? matches[0]
  if (!selected) return
  const projectIds = new Set<ProjectId>()
  const canvasIds = new Set<CanvasId>()
  for (const ref of matches) {
    if (ref.projectId) projectIds.add(ref.projectId)
    if (ref.canvasId) canvasIds.add(ref.canvasId)
  }
  const { purpose: _purpose, ...info } = row
  return {
    ...info, kind: selected.kind, source: selected.source, title: selected.title ?? '',
    ...(selected.canvasId && { sourceCanvasId: selected.canvasId }),
    ...(selected.model && { model: selected.model }),
    ...(selected.prompt && { prompt: selected.prompt }),
    projectIds: [...projectIds], canvasIds: [...canvasIds],
  }
}

/** Keyset pagination counts matches after resolving references, including shared originals only once. */
export function listMedia(db: SqliteSession, input: MediaFilter, scopes: ReadonlyMap<string, OwnerResolvers>, tasks?: MediaTasks, warn?: ReadFailure): MediaPage {
  const unreadable = new Set<CanvasId>()
  let incomplete = false
  const failed: ReadFailure = (id, error, canvasId) => {
    if (canvasId) {
      if (unreadable.has(canvasId)) return
      unreadable.add(canvasId)
    } else incomplete = true
    warn?.(id, error, canvasId)
  }
  const filter = query.parse(input)
  let time = filter.cursor ? z.int().parse(Number(filter.cursor.split(':')[0])) : Number.MAX_SAFE_INTEGER
  let key = filter.cursor ? MediaObjectIdSchema.parse(filter.cursor.split(':')[1]) : ''
  const items: LibraryMedia[] = []
  const page = (): MediaPage => ({
    items, ...(unreadable.size && { unreadableCanvasIds: [...unreadable] }), ...(incomplete && { incomplete }),
  })
  let skipped = 0
  let next = ''
  for (;;) {
    const rows = db.all(`SELECT m.id, m.created_at AS createdAt, m.mime, m.width, m.height, m.duration_ms AS durationMs, m.purpose, s.library_rev AS revision
      FROM media_objects m JOIN media_local_state s ON s.media_id=m.id
      WHERE m.status='ready' AND m.deleted_at IS NULL AND s.availability='available' AND s.library_hidden=0
      AND (m.mime LIKE 'image/%' OR m.mime LIKE 'video/%' OR m.mime LIKE 'audio/%')
      AND (m.created_at,m.id)<(?,?) ORDER BY m.created_at DESC,m.id DESC LIMIT 128 OFFSET ?`, [time, key, skipped])
    for (const raw of rows) {
      const parsed = rowSchema.safeParse(raw)
      if (!parsed.success) {
        failed(String(raw.id), parsed.error)
        // Skip malformed rows after the last valid key, even across a full batch.
        skipped++
        continue
      }
      skipped = 0
      const row = parsed.data
      time = row.createdAt
      key = row.id
      const item = describe(db, row, filter, scopes, failed, tasks)
      if (!item) continue
      if (items.length === filter.limit) return { ...page(), next }
      items.push(item)
      next = String(time) + ':' + key
    }
    if (rows.length < 128) return page()
  }
}
