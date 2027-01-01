/** 独立内存工作台。绑定权限、链入口和文档服务后可注入 ctx.playbooks。 */
import type { Logger } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Documents, DocumentScope } from '@hua/documents'
import { uuidv7 } from '@hua/ids'
import type { PlaybookChanged, PlaybookCheckpointEvent, PlaybookRunEvent, Playbooks } from './contract.ts'
import { LiveWritings } from './live-writing.ts'
import { planReopen } from './reopen.ts'
import { PlaybookError } from './errors.ts'
import { validateMethod } from './positions.ts'
import { createRuns, type RunOptions } from './fake-runs.ts'
import { basis, ScriptState, validateCreation, validateText } from './script.ts'
import type { Checkpoint, PublishMethodInput, MethodId, MethodSnapshot, MethodSummary, Page, PageOf, ScriptId, ScriptSummary } from './types.ts'

/** Host 注入的授权、共享 DOC、CHN 服务和提交后通知。 */
export interface FakePlaybooksOptions extends RunOptions {
  readonly documents: Pick<Documents, 'list' | 'read' | 'create' | 'restoreVersion' | 'save'>
  readonly canAccess: (scope: DocumentScope) => boolean
  readonly onChanged?: (event: PlaybookChanged) => void
  readonly onRun?: (event: PlaybookRunEvent) => void
  readonly onCheckpoint?: (event: PlaybookCheckpointEvent) => void
  readonly logger?: Logger
}

function sameScope(a: DocumentScope, b: DocumentScope): boolean {
  return a.kind === b.kind && a.id === b.id
}

type PageKey = NonNullable<Page['before']>

function compareRows(a: PageKey, b: PageKey): number {
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt
  if (a.id === b.id) return 0
  return a.id < b.id ? 1 : -1
}

function pageOf<T extends MethodSummary | ScriptSummary>(rows: T[], page?: Page): PageOf<T> {
  const { before, limit = 20 } = page ?? {}
  if (!Number.isSafeInteger(limit) || limit < 1) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  const sorted = rows.filter(row => !before || compareRows(row, before) > 0).sort(compareRows)
  const items = sorted.slice(0, limit)
  const last = items.at(-1)
  return structuredClone(last && sorted.length > items.length
    ? { items, next: { limit, before: { updatedAt: last.updatedAt, id: last.id } } }
    : { items })
}

/**
 * @param options - 测试方提供的 Host 服务与授权。
 * @returns 使用独立作品和运行记录的服务。测试方通过 reconcile 接收链终态。
 */
export function createFakePlaybooks(options: FakePlaybooksOptions): Playbooks {
  const methods = new Map<MethodId, MethodSnapshot>()
  const requests = new Map<string, { id: ScriptId; payload: string }>()
  const builtins = new Map<MethodId, string>()
  const defaults = new Map<string, MethodId>()
  const key = (scope: DocumentScope) => scope.kind + scope.id
  const scripts = new Map<ScriptId, ScriptState>()

  function notify<T>(listener: ((event: T) => void) | undefined, event: T): void {
    try {
      listener?.(structuredClone(event))
    } catch (error) {
      options.logger?.warn('Playbook listener failed after commit', { error })
    }
  }

  function authorize(scope: DocumentScope): void {
    if (!options.canAccess(scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  }

  function method(id: MethodId): MethodSnapshot {
    const result = methods.get(id)
    if (!result) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    authorize(result.scope)
    return result
  }

  function script(id: ScriptId): ScriptState {
    const result = scripts.get(id)
    if (!result) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    authorize(result.method.scope)
    return result
  }

  function committed(work: ScriptState, cp: Checkpoint): void {
    const { id: scriptId, revision, method: { id: methodId, scope } } = work
    const { position, seq } = cp
    notify(options.onChanged, { scope, methodId, scriptId, revision, position })
    notify(options.onCheckpoint, { scriptId, revision, position, seq, ...basis(cp) })
  }

  const runs = createRuns(options,
    work => { authorize(work.method.scope) },
    event => { notify(options.onRun, event) },
    committed,
    event => { notify(options.onChanged, event) },
  )
  function scoped(scope: DocumentScope, id: MethodId, allowBuiltin = false) {
    if (!allowBuiltin && builtins.has(id)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    const source = method(id)
    if (!sameScope(scope, source.scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    return source
  }

  function insert(scope: DocumentScope, { purpose, ...definition }: PublishMethodInput, replace?: MethodId) {
    authorize(scope)
    validateMethod(definition)
    if (purpose === 'builtin') {
      const json = JSON.stringify(definition)
      for (const [id, saved] of builtins) {
        const existing = methods.get(id)
        if (existing && json === saved && sameScope(existing.scope, scope)) return structuredClone(existing)
      }
    }
    const id = brandString<MethodId>(uuidv7())
    const snapshot = structuredClone({ ...definition, id, scope, stageCount: definition.stages.length, updatedAt: Date.now() })
    if (purpose === 'builtin') builtins.set(id, JSON.stringify(definition))
    else if (purpose === 'activate') defaults.set(key(scope), id)
    else if (replace) {
      methods.delete(replace)
      if (defaults.get(key(scope)) === replace) defaults.set(key(scope), id)
    } else if (![...methods.values()].some(item => !builtins.has(item.id) && sameScope(scope, item.scope))) defaults.set(key(scope), id)
    methods.set(id, snapshot)
    notify(options.onChanged, { scope, methodId: id })
    return structuredClone(snapshot)
  }

  return {
    listMethods(scope, page) {
      authorize(scope)
      const rows = [...methods.values()].filter(m => !builtins.has(m.id) && sameScope(m.scope, scope))
        .map(({ id, name, description, stageCount, updatedAt }) => ({ id, scope, name, stageCount, updatedAt, ...(description !== undefined && { description }) }))
      const defaultMethod = rows.find(item => item.id === defaults.get(key(scope)))
      return { ...pageOf(rows, page), ...(defaultMethod && { defaultMethod: structuredClone(defaultMethod) }) }
    },
    method: id => structuredClone(method(id)),
    publish: (scope, definition) => insert(scope, definition),
    copyMethod: (scope, id, name) => insert(scope, { ...scoped(scope, id, true), name: name.trim() }),
    renameMethod: (scope, id, name) => insert(scope, { ...scoped(scope, id), name: name.trim() }, id),
    deleteMethod(scope, id) {
      scoped(scope, id)
      methods.delete(id)
      if (defaults.get(key(scope)) === id) defaults.delete(key(scope))
      notify(options.onChanged, { scope, methodId: id })
    },
    setDefaultMethod(scope, id) {
      authorize(scope)
      const old = defaults.get(key(scope))
      if (id === old) return
      if (id !== null) {
        scoped(scope, id)
        defaults.set(key(scope), id)
      } else defaults.delete(key(scope))
      const changed = id ?? old
      if (changed) notify(options.onChanged, { scope, methodId: changed })
    },
    create(scope, input) {
      authorize(scope)
      const snapshot = method(input.methodId)
      if (!sameScope(snapshot.scope, scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      const description = validateCreation(scope, input, options.documents)
      const work = new ScriptState(snapshot, { ...structuredClone(input), episodes: [] }, options.documents, brandString<ScriptId>(uuidv7()), 1, Date.now())
      work.excerpt = description
      scripts.set(work.id, work)
      notify(options.onChanged, { scope, methodId: snapshot.id, scriptId: work.id, revision: work.revision })
      return work.view()
    },
    createFromText(scope, input, author) {
      authorize(scope)
      validateText(input)
      const { methodId, title, text, requestId } = input
      if (!sameScope(method(methodId).scope, scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      const key = JSON.stringify([scope.kind, scope.id, requestId])
      const payload = JSON.stringify([title, methodId, text, author])
      const prior = requests.get(key)
      if (prior) {
        if (prior.payload !== payload) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT')
        return script(prior.id).view()
      }
      const doc = options.documents.create(scope, { title, kind: 'text', author, content: text })
      const view = this.create(scope, { title, methodId, source: { documentId: doc.id, version: 1 } })
      requests.set(key, { id: view.id, payload })
      return view
    },
    update(edit, change, author = 'person') {
      const work = script(edit.scriptId)
      work.check(edit.expectedRevision)
      if (change.kind === 'replaceMaterial') work.replaceMaterial(change, options.documents, author)
      else {
        work.update(change, (title, content) =>
          options.documents.create(work.method.scope, { title, content, author, kind: 'text' }).id)
        if (change.kind === 'deleteEpisode' || change.kind === 'setEpisodeCount') runs.syncPaused(work, change)
      }
      notify(options.onChanged, {
        scope: work.method.scope, methodId: work.method.id, scriptId: work.id,
        ...(change.kind !== 'replaceMaterial' && { revision: work.revision }),
      })
      return runs.read(work)
    },
    remove(edit) {
      const work = script(edit.scriptId)
      work.check(edit.expectedRevision)
      runs.cancelAuto(work)
      scripts.delete(work.id)
      notify(options.onChanged, { scope: work.method.scope, methodId: work.method.id, scriptId: work.id, revision: work.revision + 1 })
    },
    list(scope, page) {
      authorize(scope)
      return pageOf([...scripts.values()].filter(s => sameScope(s.method.scope, scope)).map(s => s.listItem()), page)
    },
    history: id => script(id).history(),
    read: (id, focus, suggestions) => runs.read(script(id), focus, suggestions),
    estimate: step => runs.estimate(script(step.scriptId), step),
    estimateAutoWrite: request => runs.estimateAuto(script(request.scriptId), request),
    run: (step, quoteId, requestId) => runs.start(script(step.scriptId), step, quoteId, requestId),
    startAutoWrite: (request, quoteId, requestId) => runs.startAuto(script(request.scriptId), request, quoteId, requestId),
    stopAutoWrite: (id, autoId) => runs.read(runs.stopAuto(script(id), autoId)),
    reconcileAutoWrite: (id, cancel) => runs.reconcileAuto(id, cancel),
    cancel: id => runs.reconcile(id, true),
    watchWriting: (id, signal) => new LiveWritings(() => {}).watch(script(id).id, signal),
    reconcile: id => runs.reconcile(id),
    decide: runs.decide,
    previewReopen(target) {
      return structuredClone(planReopen(script(target.scriptId), target).preview)
    },
    reopen(target, confirmed, author) {
      const work = script(target.scriptId)
      const { preview, source, slot } = planReopen(work, target)
      if (confirmed !== preview.fingerprint) throw new PlaybookError('HUA_PLY_STALE_INPUT')
      const version = options.documents.restoreVersion(source.documentId, source.version, {
        expectedVersion: preview.target.version, author,
      })
      const cp = work.append(slot, version, source.inputs, undefined, target)
      runs.syncPaused(work)
      committed(work, cp)
      return runs.read(work, preview.resume)
    },
    amend(step, draft) {
      const work = script(step.scriptId)
      if (work.autoWrite?.state === 'running') throw new PlaybookError('HUA_PLY_BUSY', { scriptId: work.id })
      const cp = work.amend(step, draft)
      if (cp) {
        runs.syncPaused(work)
        committed(work, cp)
      }
      return runs.read(work, step)
    },
    exportWork: (id, options) => script(id).exportWork(options),
    handoff: (id, episode) => script(id).handoff(episode),
  }
}
