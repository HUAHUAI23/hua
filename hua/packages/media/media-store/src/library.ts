/** Read local originals by creation time. Owner services resolve their own project and task records. */
import { CanvasIdSchema, GenTaskIdSchema, MediaObjectIdSchema, ProjectIdSchema } from '@hua/contracts'
import type { SqliteSession } from '@hua/db'
import type { CanvasId, GenTaskId, MediaObjectId, ProjectId } from '@hua/ids'
import { z } from 'zod'
import type { MediaOwnerScope } from './types.ts'

export interface MediaFilter {
  readonly kind?: 'image' | 'video' | 'audio' | 'movie'
  readonly source?: 'generated' | 'upload'
  readonly projectId?: ProjectId
  readonly canvasId?: CanvasId
  readonly search?: string
  readonly cursor?: string
  readonly limit?: number
}

export interface LibraryMedia {
  readonly id: MediaObjectId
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
  readonly next?: string
}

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
  purpose: z.string(),
})
const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase()

function describe(db: SqliteSession, row: z.output<typeof rowSchema>, filter: z.output<typeof query>,
  scopes: ReadonlyMap<string, MediaOwnerScope>, tasks?: MediaTasks): LibraryMedia | undefined {
  const projectIds = new Set<ProjectId>()
  const canvasIds = new Set<CanvasId>()
  let movie = row.purpose === 'compose_output'
  let generated = row.purpose === 'generation_output'
  const names = new Set<string>()
  const owners = db.all(`SELECT owner_kind,owner_id,role FROM media_refs WHERE media_id=? AND deleted_at IS NULL
    UNION ALL SELECT owner_kind,owner_id,role FROM media_runtime_refs WHERE media_id=? ORDER BY owner_kind,owner_id,role`, [row.id, row.id])
  for (const owner of owners) {
    const kind = String(owner.owner_kind)
    const id = String(owner.owner_id)
    const role = String(owner.role)
    if (role === 'input') continue
    const project = scopes.get(kind)?.(id, role)
    if (filter.projectId && project !== filter.projectId) continue
    if (project) projectIds.add(project)
    if (kind === 'library_upload') names.add(role)
    if (kind === 'compose_job' && role === 'output') movie = true
    if (kind === 'canvas_node') {
      const parsed = CanvasIdSchema.safeParse(id.split(':', 1)[0])
      if (parsed.success) canvasIds.add(parsed.data)
    }
    if (kind === 'task' && role === 'result') {
      generated = true
      const parsed = GenTaskIdSchema.safeParse(id)
      const task = parsed.success && tasks?.get(parsed.data)
      if (task) {
        if (task.origin.canvasId) canvasIds.add(task.origin.canvasId)
        const prompt = task.draft.params?.prompt
        names.add(typeof prompt === 'string' && prompt.trim() ? prompt.trim().slice(0, 160) : task.model)
      }
    }
  }
  if ((filter.projectId && !projectIds.size) || (filter.canvasId && !canvasIds.has(filter.canvasId))) return
  const kind = movie ? 'movie' : row.mime.startsWith('video/') ? 'video' : row.mime.startsWith('audio/') ? 'audio' : 'image'
  const source = generated || movie ? 'generated' : 'upload'
  if ((filter.kind && filter.kind !== kind) || (filter.source && filter.source !== source)) return
  const term = normalize(filter.search ?? '')
  const title = [...names].find(name => normalize(name).includes(term))
  if (term && !title && !row.id.includes(term) && !row.mime.includes(term)) return
  const { purpose: _purpose, ...info } = row
  return { ...info, kind, source, title: title ?? [...names][0] ?? '', projectIds: [...projectIds], canvasIds: [...canvasIds] }
}

/** Keyset pagination counts matches after resolving references, including shared originals only once. */
export function listMedia(db: SqliteSession, input: MediaFilter, scopes: ReadonlyMap<string, MediaOwnerScope>, tasks?: MediaTasks): MediaPage {
  const filter = query.parse(input)
  let time = filter.cursor ? z.int().parse(Number(filter.cursor.split(':')[0])) : Number.MAX_SAFE_INTEGER
  let key = filter.cursor ? MediaObjectIdSchema.parse(filter.cursor.split(':')[1]) : ''
  const items: LibraryMedia[] = []
  let next = ''
  for (;;) {
    const rows = db.all(`SELECT m.id, m.created_at AS createdAt, m.mime, m.width, m.height, m.duration_ms AS durationMs, m.purpose
      FROM media_objects m JOIN media_local_state s ON s.media_id=m.id
      WHERE m.status='ready' AND m.deleted_at IS NULL AND s.availability='available' AND m.purpose!='derived'
      AND (m.mime LIKE 'image/%' OR m.mime LIKE 'video/%' OR m.mime LIKE 'audio/%')
      AND (m.created_at,m.id)<(?,?) ORDER BY m.created_at DESC,m.id DESC LIMIT 128`, [time, key])
    for (const raw of rows) {
      const row = rowSchema.parse(raw)
      time = row.createdAt
      key = row.id
      const item = describe(db, row, filter, scopes, tasks)
      if (!item) continue
      if (items.length === filter.limit) return { items, next }
      items.push(item)
      next = String(time) + ':' + key
    }
    if (rows.length < 128) return { items }
  }
}
