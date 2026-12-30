import { createHash } from 'node:crypto'
import { EditSchema, diffEdit, editDurationMs, mergeEdit, type Edit, type EditAuthor, type EditVersion, type SaveEdit } from '@mina/contracts/modules/production/edit-protocol'
import type { StoryDocument, StoryDocumentVersion } from '@mina/contracts/modules/series/story-document'
import { HttpError } from '../../lib/http/http-error'
import type { EditingCommit, EditingRepository, EditingScope } from './editing.repository'
const mediaIds = (edit: Edit) => [...edit.clips.map(c => c.take.mediaObjectId), ...edit.audioRegions?.map(r => r.mediaObjectId) ?? []]
const empty: Edit = { mode: 'storyboard', clips: [] }
const failure = (message: string, status: 422 | 409 | 404 = 422) => new HttpError(status, 'PRODUCTION_EDIT_INVALID', { fallbackMessage: message })
interface Envelope { edit: Edit; state: 'draft' | 'review' | 'finalized'; finalizedBy?: EditAuthor }
const envelope = (doc: { content: string }): Envelope => {
  const parsed = JSON.parse(doc.content) as Envelope | Edit
  return 'edit' in parsed ? { ...parsed, edit: EditSchema.parse(parsed.edit) } : { edit: EditSchema.parse(parsed), state: 'draft' }
}
export const editIdentity = (doc: { content: string }) => {
  const { edit } = envelope(doc)
  return { hash: createHash('sha256').update(JSON.stringify(edit)).digest('hex'), media: edit.clips.map(clip => clip.take.mediaObjectId), audio: edit.audioRegions ?? [] }
}
const versionOf = (doc: StoryDocument | StoryDocumentVersion): EditVersion => {
  const body = envelope(doc)
  return { documentId: 'documentId' in doc ? doc.documentId : doc.id, version: doc.version, baseVersion: doc.baseVersion ?? Math.max(0, doc.version - 1), edit: body.edit,
    state: body.state, ...(body.finalizedBy ? { finalizedBy: body.finalizedBy } : {}), by: doc.actorType === 'human' ? 'person' : doc.actorType === 'ai' ? 'agent' : 'system',
    at: doc.authoredAt ?? ('updatedAt' in doc ? doc.updatedAt : new Date().toISOString()), hash: createHash('sha256').update(JSON.stringify(body.edit)).digest('hex') }
}
export class EditingService {
  constructor(private readonly repository: EditingRepository, private readonly options: {
    duration?: (scope: EditingScope, mediaObjectId: string) => Promise<number>
    changed?: (scope: EditingScope, change: { version: number; by: EditAuthor; changes: ReturnType<typeof diffEdit> }) => Promise<void>
  } = {}) {}
  async get(scope: EditingScope) { const doc = await this.repository.current(scope); return { current: doc ? versionOf(doc) : null } }
  async save(scope: EditingScope, raw: SaveEdit, by: EditAuthor, userId?: string, requestId?: string,
    guard?: { commit: EditingCommit | undefined; version: number; hash?: string }) {
    const incoming = EditSchema.parse(raw.edit)
    const ids = incoming.clips.map(clip => clip.id)
    if (new Set(ids).size !== ids.length) throw failure('Each clip needs a unique, stable ID.')
    const media = new Map((await this.repository.media(scope, [...new Set(mediaIds(incoming))])).map(item => [item.id, item]))
    for (const region of incoming.audioRegions ?? []) {
      const source = media.get(region.mediaObjectId)
      if (!source || !['audio','video'].includes(source.kind)) throw failure('Unavailable audio source.')
      const duration = source.durationSeconds ? Math.round(Number(source.durationSeconds) * 1000) : await this.options.duration?.(scope, source.id)
      if (!duration || region.sourceOutMs > duration) throw failure('Audio exceeds the source duration.')
      if (region.linkedClipId && !ids.includes(region.linkedClipId)) throw failure('Linked clip is missing.')
    }
    const corrections: string[] = []
    for (const [index, clip] of incoming.clips.entries()) {
      const source = media.get(clip.take.mediaObjectId)
      if (!source || source.kind !== 'video') throw failure(`Clip ${index + 1}: material ${clip.take.mediaObjectId} is missing or deleted.`)
      const duration = source.durationSeconds ? Math.round(Number(source.durationSeconds) * 1000) : await this.options.duration?.(scope, source.id)
      if (!duration || !Number.isFinite(duration)) throw failure(`Clip ${index + 1}: this material's duration could not be measured.`)
      const oldIn = clip.in, oldOut = clip.out
      clip.in = Math.max(0, Math.min(clip.in, duration)); clip.out = Math.min(clip.out, duration)
      if (oldIn !== clip.in || oldOut !== clip.out) corrections.push(`Clip ${index + 1}: ${oldIn}–${oldOut} ms was adjusted to ${clip.in}–${clip.out} ms within the ${duration} ms material.`)
      if (clip.in >= clip.out) throw failure(`Clip ${index + 1}: the out point must follow the in point.`)
    }
    const saved = await this.repository.locked(scope, async (repo, protect) => {
      const current = await repo.findDocument(scope.accountId, { type: 'project', id: scope.projectId }, 'edit', scope.episodeId)
      if (requestId && current?.sourceMessageId === requestId) return { current: versionOf(current), corrections, merged: false, changes: [] }
      if (guard && ((current?.version ?? 0) !== guard.version || current && versionOf(current).hash !== guard.hash)) {
        throw failure('The edit changed after it was reviewed. Read the current draft before asking again.', 409)
      }
      if (!current && raw.baseVersion !== 0) throw failure('The base edit version no longer exists.', 409)
      if (current && raw.baseVersion > current.version) throw failure('The requested base version is newer than the current edit.', 409)
      const previous = current ? envelope(current).edit : empty
      const base = current && raw.baseVersion !== current.version ? raw.baseVersion > 0 ? await repo.findVersion(scope.accountId, current.id, raw.baseVersion) : undefined : current
      if (current && raw.baseVersion !== current.version && !base && raw.baseVersion !== 0) throw failure('The base edit version is unavailable.', 409)
      // Earlier clients do not know about audio. Explicit [] removes all regions.
      if (!incoming.audioRegions && previous.audioRegions) incoming.audioRegions = previous.audioRegions
      const merged = mergeEdit(base ? envelope(base).edit : empty, previous, incoming, by)
      if (merged.conflicts.length) return { conflict: true as const, current: versionOf(current!), conflicts: merged.conflicts, incoming }
      EditSchema.parse(merged.edit)
      if (merged.edit.audioRegions?.some(region => region.linkedClipId && !merged.edit.clips.some(clip => clip.id === region.linkedClipId))) {
        throw failure('A linked clip changed. Detach its audio or restore the clip.', 409)
      }
      const changes = diffEdit(previous, merged.edit)
      const state = !changes.length && current && (raw.state === undefined || envelope(current).state === 'finalized')
        ? envelope(current).state : raw.state ?? 'draft'
      if (current && !changes.length && envelope(current).state === state) return { current: versionOf(current), corrections, merged: raw.baseVersion !== current.version, changes }
      const content = JSON.stringify({ edit: merged.edit, state } satisfies Envelope)
      const timestamp = new Date().toISOString()
      const document = current ? await repo.replaceContent({ accountId: scope.accountId, documentId: current.id, expectedVersion: current.version, content, actorType: by === 'person' ? 'human' : 'ai', ...(userId ? { authoredByUserId: userId } : {}), ...(raw.baseVersion > 0 ? { baseVersion: raw.baseVersion } : {}), revisionId: `docrev_${crypto.randomUUID()}`, timestamp, ...(requestId ? { sourceMessageId: requestId } : {}), changeKind: raw.baseVersion !== current.version ? 'merge' : by === 'person' ? 'manual' : 'ai' })
        : { outcome: 'replaced' as const, document: await repo.createDocument({ accountId: scope.accountId, scope: { type: 'project', id: scope.projectId }, episodeId: scope.episodeId, docType: 'edit', format: 'json', title: 'Edit', id: `doc_${crypto.randomUUID()}`, content, timestamp, actorType: by === 'person' ? 'human' : 'ai', ...(userId ? { createdByUserId: userId } : {}), ...(requestId ? { sourceMessageId: requestId } : {}) }) }
      if (document.outcome !== 'replaced' && document.outcome !== 'unchanged') throw failure('The edit changed while it was being saved.', 409)
      await protect(mediaIds(merged.edit))
      return { current: versionOf(document.document), corrections, merged: Boolean(current && raw.baseVersion !== current.version), changes }
    }, guard?.commit)
    if (!('conflict' in saved)) await this.options.changed?.(scope, { version: saved.current.version, by, changes: saved.changes })
    return saved
  }
  async finalize(scope: EditingScope, version: number, by: EditAuthor, userId?: string, expectedHash?: string, commit?: EditingCommit, reviewedDocumentId?: string) {
    const result = await this.repository.locked(scope, async (repo, _protect, transaction) => {
      const doc = await repo.findDocument(scope.accountId, { type: 'project', id: scope.projectId }, 'edit', scope.episodeId)
      if (!doc || doc.version !== version || reviewedDocumentId && reviewedDocumentId !== doc.id) throw failure('The edit has a newer version. Review it before finalizing.', 409)
      const body = envelope(doc)
      if (expectedHash && versionOf(doc).hash !== expectedHash) throw failure('The edit changed after it was approved. Review the current version before finalizing.', 409)
      if (!body.edit.clips.length) throw failure('Add at least one clip before finalizing.')
      const ids = [...new Set(mediaIds(body.edit))]
      const media = await this.repository.media(scope, ids, transaction)
      if (media.length !== ids.length || media.some(item => !['video', 'audio'].includes(item.kind))) throw failure('The selected footage is no longer available.', 409)
      if (body.state === 'finalized') return { current: versionOf(doc) }
      const result = await repo.replaceContent({ accountId: scope.accountId, documentId: doc.id, content: JSON.stringify({ ...body, state: 'finalized', finalizedBy: by }), expectedVersion: version, actorType: by === 'person' ? 'human' : 'ai', ...(userId ? { authoredByUserId: userId } : {}), baseVersion: version, changeKind: 'manual', revisionId: `docrev_${crypto.randomUUID()}`, timestamp: new Date().toISOString() })
      if (result.outcome !== 'replaced' && result.outcome !== 'unchanged') throw failure('The edit changed while it was being finalized.', 409)
      await repo.finalizeDocument({ accountId: scope.accountId, documentId: doc.id, timestamp: new Date().toISOString() })
      return { current: versionOf(result.document) }
    }, commit)
    if (!reviewedDocumentId) await this.options.changed?.(scope, { version: result.current.version, by, changes: [] })
    return result
  }
  async history(scope: EditingScope, before: number | undefined, limit: number) {
    const doc = await this.repository.current(scope)
    if (!doc) return { items: [] }
    const rows = await this.repository.history(scope, doc.id, before, limit + 1)
    return { items: rows.slice(0, limit).map(row => ({ version: row.version, by: row.actorType === 'human' ? 'person' : row.actorType === 'ai' ? 'agent' : 'system', at: row.at.toISOString(), hash: row.hash })), ...(rows.length > limit ? { nextBefore: rows[limit - 1]!.version } : {}) }
  }
  async version(scope: EditingScope, version: number) { const doc = await this.repository.current(scope); const found = doc ? await this.repository.version(scope, doc.id, version) : undefined; if (!found) throw failure('That edit version no longer exists.', 404); return { current: versionOf(found) } }
  async export(scope: EditingScope) {
    const { current } = await this.get(scope)
    if (!current || current.state !== 'finalized') throw failure('Finalize the current edit before exporting.', 409)
    return { ...(current.edit.audioRegions ? { audioRegions: current.edit.audioRegions } : {}), clips: current.edit.clips.map((clip, index) => ({ mediaObjectId: clip.take.mediaObjectId, trimStartMs: clip.in, trimEndMs: clip.out, audio: clip.audio, label: clip.note.slice(0, 200),
      ...(clip.reframe && clip.reframe.zoom > 1 ? { reframe: clip.reframe } : {}), ...(clip.speed && clip.speed !== 1 ? { speed: clip.speed } : {}),
      ...(clip.holdMs ? { holdMs: clip.holdMs } : {}), ...(index && clip.audioShiftMs ? { audioShiftMs: clip.audioShiftMs } : {}), ...(index && clip.dissolveMs ? { dissolveMs: clip.dissolveMs } : {}) })), audioCrossfadeMs: 30,
      sourceEdit: { documentId: current.documentId, version: current.version, hash: current.hash }, durationMs: editDurationMs(current.edit) }
  }
}
