/** Host 通过同一份授权策略访问 SQLite 中的方法与作品。 */
import type { Context, Logger } from '@deepseek-ai/cordis'
import type { DocumentReceipt } from '@hua/chains'
import { adoptedCheckpoint, saveAdoption } from './adoption.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { HuaDb, SqliteRow, SqliteSession } from '@hua/db'
import { z } from 'zod'
import { insertDocument, notifyDocumentUpdated, restoreDocumentVersion, type Documents, type DocumentScope } from '@hua/documents'
import { DocumentIdSchema } from '@hua/contracts'
import { uuidv7 } from '@hua/ids'
import type { PlaybookChanged, PlaybookCheckpointEvent, Playbooks } from './contract.ts'
import { planReopen } from './reopen.ts'
import { PlaybookError } from './errors.ts'
import type { BasisCache } from './history.ts'
import { validateMethod } from './positions.ts'
import { basis, excerpt, ScriptState, validateCreation, validateEpisodes, validateText } from './script.ts'
import { CheckpointReader, saveCheckpoint } from './stored-checkpoints.ts'
import { findActiveAutoWrite, updateAutoWrite } from './stored-auto-writes.ts'
import { fingerprint, storedDefinition, storedMethod, storedScope } from './stored-method.ts'
import type {
  CreateScriptInput, Edit, EpisodeSpec, RunId, ScriptChange, StepId, MethodDefinition, MethodId, MethodSnapshot, MethodSummary, Page, PageOf, ScriptId, ScriptSummary,
} from './types.ts'

/** Host 绑定已登记迁移的数据库、同一实例的 DOC 和访问策略。 */
export interface PlaybookCatalogOptions {
  readonly ctx: Context
  readonly database: HuaDb
  readonly documents: Pick<Documents, 'read' | 'list' | 'save'>
  readonly canAccess: (scope: DocumentScope) => boolean
  readonly onChanged?: (event: PlaybookChanged) => void
  readonly onCheckpoint?: (event: PlaybookCheckpointEvent) => void
  readonly logger?: Logger
}

const storedEpisodeKeys = z.object({ keys: z.array(z.int().positive()), last: z.int().nonnegative() })
const supplements = z.array(z.strictObject({
  documentId: DocumentIdSchema, title: z.string().trim().min(1),
  selections: z.array(z.strictObject({
    stepId: z.string().min(1).transform(id => brandString<StepId>(id)), episodeKey: z.int().positive().nullable(),
  })),
}))

function storage<T>(action: () => T): T {
  try {
    return action()
  } catch (cause) {
    if (cause instanceof PlaybookError) throw cause
    throw new PlaybookError('HUA_PLY_STORAGE_FAILED', {}, { cause })
  }
}

function pageOf<T extends MethodSummary | ScriptSummary>(
  db: SqliteSession, query: string, scope: DocumentScope, { limit = 20, before }: Page = {}, decode: (row: SqliteRow) => T,
): PageOf<T> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  const rows = db.all(`${query}
    WHERE s.scope_kind=? AND s.scope_id=? AND s.deleted_at IS NULL
    ${before ? 'AND (s.updated_at, s.id) < (?, ?)' : ''}
    ORDER BY s.updated_at DESC, s.id DESC LIMIT ?`,
  [scope.kind, scope.id, ...(before ? [before.updatedAt, before.id] : []), limit + 1])
  const items = rows.slice(0, limit).map(decode)
  const last = items.at(-1)
  return last && rows.length > limit
    ? { items, next: { limit, before: { updatedAt: last.updatedAt, id: last.id } } }
    : { items }
}

const methodRows = `SELECT id, scope_kind, scope_id, name, updated_at,
  json_extract(definition_json, '$.description') AS description,
  json_array_length(definition_json, '$.stages') AS stage_count FROM (SELECT * FROM script_methods WHERE library_state IN ('active','available')) s`
const scriptRows = `SELECT s.*, m.definition_json, m.fingerprint,
  EXISTS(SELECT 1 FROM script_checkpoints c WHERE c.script_id=s.id AND c.deleted_at IS NULL) AS has_history
  FROM scripts s
  JOIN script_methods m ON m.id=s.method_id AND m.deleted_at IS NULL`

function methodSummary(row: SqliteRow): MethodSummary {
  return {
    id: brandString<MethodId>(text(row.id)), scope: storedScope(row), name: text(row.name),
    ...(row.description != null && { description: text(row.description) }),
    updatedAt: number(row.updated_at), stageCount: number(row.stage_count),
  }
}

function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  return value
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  return value
}

function episodes(json: unknown): readonly EpisodeSpec[] {
  const value: unknown = JSON.parse(text(json))
  if (!Array.isArray(value)) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
  const parsed = value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
    const row = item as Record<string, unknown>
    if (typeof row.title !== 'string') throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
    return { episode: number(row.episode), title: row.title }
  })
  try {
    validateEpisodes(parsed)
  } catch (cause) {
    throw new PlaybookError('HUA_PLY_STORAGE_FAILED', {}, { cause })
  }
  return parsed
}

/** @param row - 作品列表项。 */
function scriptSummary(row: SqliteRow): ScriptSummary {
  const scope = storedScope(row)
  const methodId = brandString<MethodId>(text(row.method_id))
  const parsed = storedDefinition(row.definition_json, row.fingerprint)
  validateMethod(parsed)
  const count = episodes(row.episodes_json).length
  let total = 0
  for (const stage of parsed.stages) {
    if (stage.episodic && !count) { total++; break }
    for (const step of stage.steps) total += step.scope === 'episode' ? count : 1
  }
  return {
    id: brandString<ScriptId>(text(row.id)), scope, methodId, title: text(row.title),
    episodeCount: count || null,
    archived: row.archived === 1, excerpt: text(row.excerpt),
    revision: number(row.revision), updatedAt: number(row.updated_at), progress: { completed: 0, total },
  }
}

/** @param options - 每次调用时复核权限，提交后才通知监听器。 */
export function createPlaybookCatalogCore(
  options: PlaybookCatalogOptions,
  hydrateActive?: (db: SqliteSession, work: ScriptState) => void,
) {
  const { database, ctx } = options
  const checkpoints = new CheckpointReader()

  function authorize(scope: DocumentScope): void {
    if (!options.canAccess(scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  }

  function notify(event: PlaybookChanged): void {
    ctx.emit('hua/playbooks/changed', structuredClone(event))
    try {
      options.onChanged?.(structuredClone(event))
    } catch (error) {
      options.logger?.warn('Playbook listener failed after commit', { error })
    }
  }

  function notifyCheckpoint(event: PlaybookCheckpointEvent): void {
    ctx.emit('hua/playbooks/checkpoint', structuredClone(event))
    try {
      options.onCheckpoint?.(structuredClone(event))
    } catch (error) {
      options.logger?.warn('Playbook checkpoint listener failed after commit', { error })
    }
  }

  function method(db: SqliteSession, id: MethodId, expectedScope?: DocumentScope, forWork = false): MethodSnapshot {
    const row = db.get('SELECT * FROM script_methods WHERE id=? AND deleted_at IS NULL', [id])
    if (!row || (!forWork && row.library_state === 'archived')) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    const scope = storedScope(row)
    if (expectedScope && (scope.kind !== expectedScope.kind || scope.id !== expectedScope.id)) {
      throw new PlaybookError('HUA_PLY_NOT_FOUND')
    }
    authorize(scope)
    return storedMethod(row, scope)
  }

  function load(db: SqliteSession, row: SqliteRow, cache?: BasisCache): ScriptState {
    const scope = storedScope(row)
    authorize(scope)
    const snapshot = method(db, brandString<MethodId>(text(row.method_id)), scope, true)
    const input = {
      title: text(row.title), methodId: snapshot.id,
      source: { documentId: DocumentIdSchema.parse(row.source_document_id), version: number(row.source_version) },
      episodes: episodes(row.episodes_json),
    }
    const work = new ScriptState(snapshot, input, options.documents, brandString<ScriptId>(text(row.id)),
      number(row.revision), number(row.updated_at), cache)
    if (row.creative_notes !== undefined) work.creativeNotes = text(row.creative_notes)
    if (row.supplements_json != null) work.supplements = supplements.parse(JSON.parse(text(row.supplements_json)))
    work.archived = row.archived === 1
    work.excerpt = text(row.excerpt)
    if (row.episode_keys !== null) {
      const { keys, last } = storedEpisodeKeys.parse(JSON.parse(text(row.episode_keys)))
      if (keys.length !== input.episodes.length || keys.some((key, i) => key > last || key <= (keys[i - 1] ?? 0))) {
        throw new PlaybookError('HUA_PLY_STORAGE_FAILED')
      }
      work.episodeKeys = keys
      work.lastEpisodeKey = last
    }
    checkpoints.load(db, work)
    hydrateActive?.(db, work)
    return work
  }

  function scriptRow(db: SqliteSession, id: ScriptId): SqliteRow {
    const row = db.get('SELECT * FROM scripts WHERE id=? AND deleted_at IS NULL', [id])
    if (!row) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    authorize(storedScope(row))
    return row
  }

  function scriptMeta(db: SqliteSession, id: ScriptId): { readonly scope: DocumentScope; readonly revision: number } {
    const row = scriptRow(db, id)
    return { scope: storedScope(row), revision: number(row.revision) }
  }

  function script(db: SqliteSession, id: ScriptId): ScriptState {
    return load(db, scriptRow(db, id))
  }

  // HuaDb 的读连接独立于所有写连接。只在此连接上比较 data_version，事务和派发复核另行加载。
  let preview: { version: number; work: Pick<ScriptState, 'id' | 'listItem' | 'view'> } | undefined
  function previewScript(db: SqliteSession, id: ScriptId, row = scriptRow(db, id)): Pick<ScriptState, 'listItem' | 'view'> {
    const version = number(db.get('PRAGMA data_version')?.data_version)
    if (preview?.version === version && preview.work.id === id) return preview.work
    const work = load(db, row, new Map())
    // 采纳调用返回后，运行可能从 applying 转为 unknown 而没有新的 SQLite 提交。
    if (!work.active && !work.autoWrite) preview = { version, work }
    return work
  }

  function assertNoRunningAutoWrite(db: SqliteSession, scriptId: ScriptId): void {
    const auto = db.get("SELECT current_run_id FROM script_auto_writes WHERE script_id=? AND state='running'", [scriptId])
    if (auto) {
      throw new PlaybookError('HUA_PLY_BUSY', {
        scriptId,
        ...(typeof auto.current_run_id === 'string' && { runId: brandString<RunId>(auto.current_run_id) }),
      })
    }
  }

  function syncPausedAutoWriteOnResize(
    db: SqliteSession,
    work: ScriptState,
    change: ScriptChange,
  ): void {
    if (change.kind !== 'setEpisodeCount' && change.kind !== 'deleteEpisode') return
    const paused = findActiveAutoWrite(db, work.id)
    if (!paused || paused.state !== 'paused') return
    const total = work.input.episodes.length
    if (total === 0) {
      updateAutoWrite(db, paused.id, { fromStates: ['paused'], state: 'cancelled', now: Date.now() })
      return
    }
    const nextTo = change.kind === 'deleteEpisode'
      ? (change.episode <= paused.toEpisode ? Math.max(1, paused.toEpisode - 1) : Math.min(paused.toEpisode, total))
      : Math.min(paused.toEpisode, total)
    const nextFrom = change.kind === 'deleteEpisode' && change.episode < paused.fromEpisode
      ? Math.max(1, paused.fromEpisode - 1)
      : Math.min(paused.fromEpisode, nextTo)
    const writtenKeys = paused.writtenEpisodeKeys.filter(key => work.episodeKeys.includes(key))
    const { valid } = work.inspectState()
    const nextSlot = work.slots.find(slot =>
      slot.position.stageId === paused.stageId
      && (slot.position.episode === null || slot.position.episode <= nextTo)
      && !valid.has(slot))
    if (!nextSlot) {
      updateAutoWrite(db, paused.id, {
        fromStates: ['paused'],
        state: 'completed',
        writtenEpisodeKeys: writtenKeys,
        now: Date.now(),
      })
      return
    }
    const position = work.slots.some(slot =>
      slot.position.stageId === paused.position.stageId
      && slot.position.stepId === paused.position.stepId
      && slot.position.episode === paused.position.episode
      && (slot.position.episode === null || slot.position.episode <= nextTo))
      ? paused.position
      : nextSlot.position
    updateAutoWrite(db, paused.id, {
      fromStates: ['paused'],
      fromEpisode: nextFrom,
      toEpisode: nextTo,
      position,
      writtenEpisodeKeys: writtenKeys,
      ...(paused.missing && paused.missing.episode !== null && paused.missing.episode > total && { missing: null }),
      now: Date.now(),
    })
  }

  function editable(db: SqliteSession, edit: Edit): ScriptState {
    const work = script(db, edit.scriptId)
    work.check(edit.expectedRevision)
    const run = db.get(`SELECT id FROM script_runs WHERE script_id=?
      AND state IN ('queued', 'running', 'awaiting_checkpoint', 'applying', 'unknown')`, [work.id])
    if (run) throw new PlaybookError('HUA_PLY_BUSY', { scriptId: work.id, runId: brandString<RunId>(text(run.id)) })
    assertNoRunningAutoWrite(db, work.id)
    return work
  }

  function insertScript(db: SqliteSession, scope: DocumentScope, input: CreateScriptInput, description: string,
    request?: { id: string; hash: string }) {
    const id = brandString<ScriptId>(uuidv7())
    db.writeSyncable('scripts', {
      id, scope_kind: scope.kind, scope_id: scope.id, title: input.title, method_id: input.methodId,
      source_document_id: input.source.documentId, source_version: input.source.version,
      episodes_json: '[]', revision: 1, excerpt: description,
      create_request: request?.id ?? null, create_hash: request?.hash ?? null,
    })
    return id
  }

  function active(db: SqliteSession, scope: DocumentScope) {
    const row = db.get(`${methodRows} WHERE scope_kind=? AND scope_id=? AND deleted_at IS NULL AND library_state='active'`, [scope.kind, scope.id])
    return row && methodSummary(row)
  }

  function insert(db: SqliteSession, scope: DocumentScope, definition: MethodDefinition, state: 'builtin' | 'active' | 'available') {
    validateMethod(definition)
    const { name, description, language, formatVersion, modules, stages, delivery } = definition
    const json = JSON.stringify({ name, description, language, formatVersion, modules, stages, delivery })
    const id = brandString<MethodId>(uuidv7())
    db.writeSyncable('script_methods', {
      id, scope_kind: scope.kind, scope_id: scope.id, name, definition_json: json, fingerprint: fingerprint(json),
      library_state: state,
    })
    return method(db, id, scope)
  }

  function requirePersonal(db: SqliteSession, id: MethodId, scope: DocumentScope) {
    const snapshot = method(db, id, scope)
    if (db.get("SELECT id FROM script_methods WHERE id=? AND library_state='builtin'", [id])) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    return snapshot
  }

  function duplicate(scope: DocumentScope, id: MethodId, name: string, replace: boolean) {
    const result = storage(() => database.transaction(db => {
      const source = replace ? requirePersonal(db, id, scope) : method(db, id, scope)
      const activate = replace && active(db, scope)?.id === id
      if (replace) db.writeSyncable('script_methods', { id, library_state: 'archived' })
      return insert(db, scope, { ...source, name: name.trim() }, activate ? 'active' : 'available')
    }))
    notify({ scope, methodId: result.id })
    return result
  }

  const catalog: Pick<Playbooks,
    'publish' | 'copyMethod' | 'renameMethod' | 'setDefaultMethod' | 'deleteMethod' | 'listMethods' | 'method' | 'create' | 'createFromText' | 'update' | 'remove' | 'list' | 'read' | 'exportWork' | 'handoff' | 'amend' | 'previewReopen' | 'reopen'> & {
      /** Host 持有 CHN 的文档回执后，提交正在采纳的运行。 */
      commitAdoption(edit: Edit, runId: RunId, receipt: DocumentReceipt): void
    } = {
    publish(scope, definition) {
      authorize(scope)
      const snapshot = storage(() => database.transaction(db => {
        if (definition.purpose === 'builtin') return insert(db, scope, definition, 'builtin')
        if (definition.purpose === 'activate') {
          const current = active(db, scope)
          if (current) db.writeSyncable('script_methods', { id: current.id, library_state: 'available' })
          return insert(db, scope, definition, 'active')
        }
        const first = !db.get(`${methodRows} WHERE scope_kind=? AND scope_id=? AND deleted_at IS NULL LIMIT 1`, [scope.kind, scope.id])
        return insert(db, scope, definition, first ? 'active' : 'available')
      }))
      notify({ scope, methodId: snapshot.id })
      return snapshot
    },
    copyMethod: (scope, id, name) => duplicate(scope, id, name, false),
    renameMethod: (scope, id, name) => duplicate(scope, id, name, true),
    deleteMethod(scope, id) {
      storage(() => {
        database.transaction(db => {
          requirePersonal(db, id, scope)
          db.writeSyncable('script_methods', { id, library_state: 'archived' })
        })
      })
      notify({ scope, methodId: id })
    },
    setDefaultMethod(scope, id) {
      authorize(scope)
      const changed = storage(() => database.transaction(db => {
        if (id !== null) requirePersonal(db, id, scope)
        const current = active(db, scope)
        if (current?.id === id) return
        if (current) db.writeSyncable('script_methods', { id: current.id, library_state: 'available' })
        if (id !== null) db.writeSyncable('script_methods', { id, library_state: 'active' })
        return id ?? current?.id
      }))
      if (changed) notify({ scope, methodId: changed })
    },
    listMethods(scope, page) {
      authorize(scope)
      return storage(() => database.read(db => {
        const defaultMethod = active(db, scope)
        return { ...pageOf(db, methodRows, scope, page, methodSummary), ...(defaultMethod && { defaultMethod }) }
      }))
    },
    method: id => storage(() => database.read(db => method(db, id))),
    create(scope, input) {
      authorize(scope)
      const snapshot = storage(() => database.read(db => method(db, input.methodId, scope)))
      const description = validateCreation(scope, input, options.documents)
      const id = storage(() => database.transaction(db => insertScript(db, scope, input, description)))
      notify({ scope, methodId: snapshot.id, scriptId: id, revision: 1 })
      return storage(() => database.read(db => script(db, id)).view())
    },
    createFromText(scope, input, author) {
      authorize(scope)
      validateText(input)
      const { title, methodId, text: content, requestId } = input
      const hash = fingerprint(JSON.stringify([title, methodId, content, author]))
      const result = storage(() => database.transaction(db => {
        const prior = db.get('SELECT id, create_hash FROM scripts WHERE scope_kind=? AND scope_id=? AND create_request=?',
          [scope.kind, scope.id, requestId])
        if (prior) {
          if (prior.create_hash !== hash) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT')
          return { id: brandString<ScriptId>(text(prior.id)) }
        }
        method(db, methodId, scope)
        const { version } = insertDocument(db, scope, { title, content, kind: 'text', author })
        const id = insertScript(db, scope, { title, methodId, source: basis(version) }, excerpt(content), { id: requestId, hash })
        return { id, version }
      }))
      if (result.version) {
        notifyDocumentUpdated(ctx, result.version)
        notify({ scope, methodId, scriptId: result.id, revision: 1 })
      }
      return catalog.read(result.id)
    },
    update(edit, change, author = 'person') {
      if (change.kind === 'replaceMaterial') {
        const work = storage(() => database.read(db => editable(db, edit)))
        work.replaceMaterial(change, options.documents, author)
        notify({ scope: work.method.scope, methodId: work.method.id, scriptId: work.id })
        return catalog.read(work.id)
      }
      let created: ReturnType<typeof insertDocument> | undefined
      const work = storage(() => database.transaction(db => {
        const work = editable(db, edit)
        const previousKeys = [...work.episodeKeys]
        work.update(change, (title, content) => {
          created = insertDocument(db, work.method.scope, { title, content, author, kind: 'text' })
          return created.view.id
        })
        for (const removed of previousKeys) {
          if (work.episodeKeys.includes(removed)) continue
          for (const row of db.all('SELECT id FROM script_checkpoints WHERE script_id=? AND episode_no=? AND deleted_at IS NULL',
            [work.id, removed])) db.writeSyncable('script_checkpoints', { id: text(row.id), deleted: true })
        }
        db.writeSyncable('scripts', {
          id: work.id, title: work.input.title, archived: Number(work.archived), revision: work.revision,
          creative_notes: work.creativeNotes,
          supplements_json: JSON.stringify(work.supplements),
          episodes_json: JSON.stringify(work.input.episodes),
          // 未删过集时，连续集号就是稳定集键。删除后即使只删了尾集也要记住已发出的最大键。
          episode_keys: work.lastEpisodeKey === work.episodeKeys.length
            ? null : JSON.stringify({ keys: work.episodeKeys, last: work.lastEpisodeKey }),
        })
        syncPausedAutoWriteOnResize(db, work, change)
        return work
      }))
      if (created) notifyDocumentUpdated(ctx, created.version)
      notify({ scope: work.method.scope, methodId: work.method.id, scriptId: work.id, revision: work.revision })
      return catalog.read(work.id)
    },
    remove(edit) {
      const work = storage(() => database.transaction(db => {
        const work = editable(db, edit)
        const paused = findActiveAutoWrite(db, work.id)
        if (paused) updateAutoWrite(db, paused.id, { fromStates: ['paused'], state: 'cancelled', now: Date.now() })
        db.writeSyncable('scripts', { id: work.id, deleted: true })
        return work
      }))
      notify({ scope: work.method.scope, methodId: work.method.id, scriptId: work.id, revision: work.revision + 1 })
    },
    list(scope, page) {
      authorize(scope)
      return storage(() => database.read(db => pageOf(db, scriptRows, scope, page, row =>
        row.has_history === 0 ? scriptSummary(row) : previewScript(db, brandString<ScriptId>(text(row.id)), row).listItem())))
    },
    read(id, focus) {
      return storage(() => database.read(db => previewScript(db, id)).view(focus))
    },
    exportWork(id, options) {
      return storage(() => database.read(db => script(db, id).exportWork(options)))
    },
    handoff(id, episode) {
      return storage(() => database.read(db => script(db, id).handoff(episode)))
    },
    previewReopen(target) {
      return storage(() => database.read(db => planReopen(editable(db, target), target).preview))
    },
    reopen(target, confirmed, author) {
      const { cp, version, event, resume } = storage(() => database.transaction(db => {
        const work = editable(db, target)
        const { preview, source, slot } = planReopen(work, target)
        if (confirmed !== preview.fingerprint) throw new PlaybookError('HUA_PLY_STALE_INPUT')
        const version = restoreDocumentVersion(db, source.documentId, source.version, {
          expectedVersion: preview.target.version, author,
        })
        const cp = work.append(slot, version, source.inputs, undefined, target)
        saveCheckpoint(db, work, cp)
        const event = { scriptId: work.id, revision: work.revision, position: slot.position }
        return { cp, version, event: { ...event, scope: work.method.scope, methodId: work.method.id }, resume: preview.resume }
      }))
      notifyDocumentUpdated(ctx, version)
      notify(event)
      notifyCheckpoint({ scriptId: event.scriptId, revision: event.revision, position: cp.position, seq: cp.seq, ...basis(cp) })
      return catalog.read(target.scriptId, resume)
    },
    amend(step, draft) {
      const { cp, view } = storage(() => database.transaction(db => {
        const work = script(db, step.scriptId)
        const active = db.get(`SELECT id FROM script_runs WHERE script_id=?
          AND state IN ('queued', 'running', 'awaiting_checkpoint', 'applying', 'unknown')`, [work.id])
        if (active) throw new PlaybookError('HUA_PLY_BUSY', { scriptId: work.id, runId: brandString<RunId>(text(active.id)) })
        assertNoRunningAutoWrite(db, work.id)
        const cp = work.amend(step, draft)
        if (cp) {
          saveCheckpoint(db, work, cp)
          work.updatedAt = number(db.get('SELECT updated_at FROM scripts WHERE id=?', [work.id])?.updated_at)
        }
        return { cp, view: work.view(step) }
      }))
      if (cp) {
        const { id: scriptId, methodId, revision, scope } = view
        const { position, seq } = cp
        notify({ scope, methodId, scriptId, revision, position })
        notifyCheckpoint({ scriptId, revision, position, seq, ...basis(cp) })
      }
      return view
    },
    commitAdoption({ scriptId, expectedRevision }, runId, receipt) {
      const { work, cp, replayed } = storage(() => database.transaction(db => {
        const work = script(db, scriptId)
        const previous = adoptedCheckpoint(db, work, runId, receipt)
        if (previous) return { work, cp: previous, replayed: true }
        if (work.revision !== expectedRevision) {
          throw new PlaybookError('HUA_PLY_REVISION_CONFLICT', { scriptId: work.id, revision: work.revision })
        }
        if (work.active && (work.active.view.id !== runId || work.active.view.state !== 'applying')) {
          throw new PlaybookError('HUA_PLY_BUSY', { scriptId: work.id, runId: work.active.view.id })
        }
        const cp = saveAdoption(db, work, runId, receipt)
        return { work, cp, replayed: false }
      }))
      if (replayed) return
      const { revision, method: { scope, id: methodId } } = work
      const { position, seq, documentId, version } = cp
      notify({ scope, methodId, scriptId, revision, position })
      notifyCheckpoint({ scriptId, revision, position, seq, documentId, version })
      ctx.emit('hua/playbooks/run', { scriptId, runId, position, state: 'adopted', chainRunId: receipt.runId })
    },
  }

  return { catalog, storage, authorize, notify, script, scriptMeta }
}

/** @param options - 每次调用时复核权限，提交后才通知监听器。 */
export function createPlaybookCatalog(options: PlaybookCatalogOptions): Pick<Playbooks,
  'publish' | 'copyMethod' | 'renameMethod' | 'setDefaultMethod' | 'deleteMethod' | 'listMethods' | 'method' | 'create' | 'createFromText' | 'update' | 'remove' | 'list' | 'read' | 'exportWork' | 'handoff' | 'amend' | 'previewReopen' | 'reopen'> & {
    /** Host 持有 CHN 的文档回执后，提交正在采纳的运行。 */
    commitAdoption(edit: Edit, runId: RunId, receipt: DocumentReceipt): void
  } {
  return createPlaybookCatalogCore(options).catalog
}
