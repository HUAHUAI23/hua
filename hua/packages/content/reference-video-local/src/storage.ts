/** 绑定和原件引用使用同一写事务。访问权取自本次调用的 Host。 */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SqliteRow, SqliteSession } from '@hua/db'
import { DocumentError, type DocumentId, type DocumentScope } from '@hua/documents'
import { uuidv7, type MediaObjectId } from '@hua/ids'
import { MediaError } from '@hua/media-store'
import {
  ReferenceVideoError, type Reference, type ReferenceChanged, type ReferenceId, type ReferenceVideo, type ShotQuery,
} from '@hua/reference-video'
import { createSampling, type SamplingOptions } from './sampling.ts'
import { readPage } from './page.ts'
import { activeRun } from './migrations.ts'

/** 媒体库按 ID 读原件，Host 另行核对其在当前项目或画布中的可见性。 */
export interface ReferenceAccess {
  readonly current: () => DocumentScope
  readonly canReadMedia: (scope: DocumentScope, id: MediaObjectId) => boolean
}

/** 原件暂缺时仍可读取文档，预览与重新分析需要就绪原件。 */
export interface LocalReference extends Reference {
  readonly previewAvailable: boolean
}

function notFound(): never {
  throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
}

function sameScope(a: DocumentScope, b: DocumentScope): boolean {
  return a.kind === b.kind && a.id === b.id
}

function storage<T>(operation: () => T): T {
  try {
    return operation()
  } catch (cause) {
    if (cause instanceof ReferenceVideoError || cause instanceof DocumentError) throw cause
    throw new ReferenceVideoError('HUA_REF_STORAGE_FAILED', { cause })
  }
}

function owner(id: ReferenceId) {
  return { kind: 'reference_video', id, role: 'source' }
}

/**
 * @param ctx - 已登记 REF 迁移和备份、提供 DOC 与 MED 的 Host。
 * @param access - 从可信调用上下文读取当前作用域和媒体权限。
 * @param options - Host 采样时长与帧数上限。
 * @returns 本地绑定操作、采样与仅供 Host 读取 PNG 的预览方法。
 */
export function createReferenceStorage(ctx: Context, access: ReferenceAccess, options: SamplingOptions = {}) {
  function authorize(scope: DocumentScope): void {
    if (!sameScope(scope, access.current())) notFound()
  }

  function document(scope: DocumentScope, id: DocumentId) {
    try {
      const doc = ctx.documents.read(id)
      if (!sameScope(scope, doc.document.scope)) notFound()
      if (doc.document.kind !== 'storyboard') throw new ReferenceVideoError('HUA_REF_INVALID_SOURCE')
      return doc
    } catch (cause) {
      if (cause instanceof DocumentError && cause.code === 'HUA_DOC_NOT_FOUND') notFound()
      throw cause
    }
  }

  function video(scope: DocumentScope, id: MediaObjectId, restoring: boolean) {
    if (!access.canReadMedia(scope, id)) notFound()
    let media
    try {
      media = ctx.mediaStore.get(id)
    } catch (cause) {
      if (!(cause instanceof MediaError)) throw cause
      if (cause.code === 'HUA_MEDIA_FILE_MISSING' || cause.code === 'HUA_MEDIA_UNAVAILABLE') {
        if (restoring) return
        throw new ReferenceVideoError('HUA_REF_INVALID_SOURCE', { cause })
      }
      if (cause.code === 'HUA_MEDIA_NOT_FOUND') notFound()
      throw cause
    }
    if (!media) {
      if (restoring) return
      notFound()
    }
    const { durationMs, sha256 } = media
    if (!media.mime.startsWith('video/') || !media.width || !media.height
      || !durationMs || durationMs < 0 || !Number.isSafeInteger(durationMs)) {
      throw new ReferenceVideoError('HUA_REF_INVALID_SOURCE')
    }
    return { durationMs, sha256 }
  }

  function binding(scope: DocumentScope, row: SqliteRow): LocalReference {
    const mediaId = row.media_object_id as MediaObjectId
    const source = video(scope, mediaId, true)
    if (source && (source.sha256 !== row.sha256 || source.durationMs !== row.duration_ms)) {
      throw new ReferenceVideoError('HUA_REF_INVALID_SOURCE')
    }
    return {
      referenceId: row.id as ReferenceId, documentId: row.document_id as DocumentId, scope: { ...scope },
      mediaId, sha256: row.sha256 as string, durationMs: row.duration_ms as number, rev: row.rev as number,
      previewAvailable: !!source,
    }
  }

  function publish(operation: ReferenceChanged['operation'], ref: Reference): void {
    const { referenceId, scope, documentId, rev } = ref
    try {
      ctx.emit('hua/reference/changed', { operation, referenceId, scope: { ...scope }, documentId, rev })
    } catch (error) {
      ctx.logger.warn('Reference video listener failed after commit', { error })
    }
  }

  function attach(scope: DocumentScope, documentId: DocumentId, mediaId: MediaObjectId): LocalReference {
    authorize(scope)
    const result = storage(() => ctx.huaDb.transaction(db => {
      document(scope, documentId)
      const row = db.get('SELECT * FROM reference_videos WHERE document_id=? AND deleted_at IS NULL', [documentId])
      if (row) {
        if (row.scope_kind !== scope.kind || row.scope_id !== scope.id) notFound()
        const reference = binding(scope, row)
        if (reference.mediaId !== mediaId) {
          video(scope, mediaId, false)
          throw new ReferenceVideoError('HUA_REF_BUSY')
        }
        if (!reference.previewAvailable) throw new ReferenceVideoError('HUA_REF_INVALID_SOURCE')
        return { reference, created: false }
      }

      const source = video(scope, mediaId, false)
      if (!source) notFound()
      const referenceId = brandString<ReferenceId>(uuidv7())
      db.writeSyncable('reference_videos', {
        id: referenceId, scope_kind: scope.kind, scope_id: scope.id, document_id: documentId,
        media_object_id: mediaId, duration_ms: source.durationMs, sha256: source.sha256,
      })
      ctx.mediaStore.ref(mediaId, owner(referenceId), db)
      return {
        reference: { referenceId, scope: { ...scope }, documentId, mediaId, ...source, rev: 1, previewAvailable: true },
        created: true,
      }
    }))
    if (result.created) publish('attach', result.reference)
    return result.reference
  }

  function list(scope: DocumentScope): LocalReference[] {
    authorize(scope)
    return storage(() => ctx.huaDb.read(db => {
      const docs = new Set(ctx.documents.list(scope, { kind: 'storyboard' }).map(doc => doc.id))
      const rows = db.all(`SELECT * FROM reference_videos WHERE scope_kind=? AND scope_id=?
        AND deleted_at IS NULL ORDER BY updated_at DESC,id DESC`, [scope.kind, scope.id])
      const visible: LocalReference[] = []
      for (const row of rows) {
        if (!docs.has(row.document_id as DocumentId)) continue
        try {
          visible.push(binding(scope, row))
        } catch (error) {
          if (!(error instanceof ReferenceVideoError && error.code === 'HUA_REF_NOT_FOUND')) throw error
        }
      }
      return visible
    }))
  }

  function withReference<T>(id: ReferenceId, use: (db: SqliteSession, ref: LocalReference, doc: ReturnType<typeof document>) => T) {
    const scope = access.current()
    return storage(() => ctx.huaDb.read(db => {
      const row = db.get(`SELECT * FROM reference_videos WHERE id=? AND scope_kind=? AND scope_id=?
        AND deleted_at IS NULL`, [id, scope.kind, scope.id])
      if (!row) notFound()
      const ref = binding(scope, row)
      return use(db, ref, document(scope, ref.documentId))
    }))
  }

  function read(id: ReferenceId, query: ShotQuery) {
    return withReference(id, (db, ref, doc) => readPage(db, ref, doc, query))
  }

  const sampling = createSampling(ctx, id => withReference(id, (_, ref) => ref), options)

  function detach(id: ReferenceId): void {
    const scope = access.current()
    const removed = storage(() => ctx.huaDb.transaction(db => {
      const row = db.get('SELECT * FROM reference_videos WHERE id=? AND scope_kind=? AND scope_id=?', [id, scope.kind, scope.id])
      if (!row) notFound()
      if (row.deleted_at !== null) return
      const ref = binding(scope, row)
      document(scope, ref.documentId)
      if (db.get(`SELECT 1 FROM reference_runs WHERE reference_id=? AND ${activeRun}`, [id])) {
        throw new ReferenceVideoError('HUA_REF_BUSY')
      }
      db.run(`UPDATE reference_runs SET candidate_json=NULL, updated_at=?
        WHERE reference_id=? AND candidate_json IS NOT NULL`, [Date.now(), id])
      db.writeSyncable('reference_videos', { id, deleted: true })
      ctx.mediaStore.unref(ref.mediaId, owner(id), db)
      return { ...ref, rev: ref.rev + 1 }
    }))
    sampling.forget(id)
    if (removed) publish('detach', removed)
  }

  const service = { attach, list, read, detach, sample: sampling.sample } satisfies
    Pick<ReferenceVideo, 'attach' | 'list' | 'read' | 'detach' | 'sample'>
  const verify = (id: ReferenceId): LocalReference => withReference(id, (_, ref) => ref)
  return { ...service, preview: sampling.preview, currentSample: sampling.currentSample, verify }
}
