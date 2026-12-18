/** 独立内存工作台。绑定权限、链入口和文档服务后可注入 ctx.playbooks。 */
import type { Logger } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { DocumentError, type Documents, type DocumentScope } from '@hua/documents'
import { uuidv7 } from '@hua/ids'
import type { PlaybookChanged, PlaybookCheckpointEvent, PlaybookRunEvent, Playbooks } from './contract.ts'
import { PlaybookError } from './errors.ts'
import { locate, validateMethod } from './positions.ts'
import { createRuns, type RunOptions } from './fake-runs.ts'
import { basis, sameBasis, ScriptState, validateCreation } from './script.ts'
import type { Checkpoint, MethodId, MethodSnapshot, MethodSummary, Page, PageOf, ScriptId, ScriptSummary } from './types.ts'

/** Host 注入的授权、共享 DOC、CHN 服务和提交后通知。 */
export interface FakePlaybooksOptions extends RunOptions {
  readonly documents: Pick<Documents, 'list' | 'read'>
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
  )
  return {
    methods(scope, page) {
      authorize(scope)
      return pageOf([...methods.values()].filter(m => sameScope(m.scope, scope))
        .map(({ id, name, stageCount, updatedAt }) => ({ id, scope, name, stageCount, updatedAt })), page)
    },
    method: id => structuredClone(method(id)),
    publish(scope, definition) {
      authorize(scope)
      validateMethod(definition)
      const id = brandString<MethodId>(uuidv7())
      const snapshot = structuredClone({ ...definition, id, scope, stageCount: definition.stages.length, updatedAt: Date.now() })
      methods.set(id, snapshot)
      notify(options.onChanged, { scope, methodId: id })
      return structuredClone(snapshot)
    },
    create(scope, input) {
      authorize(scope)
      const snapshot = method(input.methodId)
      if (!sameScope(snapshot.scope, scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      validateCreation(scope, input, options.documents)
      const work = new ScriptState(snapshot, structuredClone(input), options.documents, brandString<ScriptId>(uuidv7()), 1, Date.now())
      scripts.set(work.id, work)
      notify(options.onChanged, { scope, methodId: snapshot.id, scriptId: work.id, revision: work.revision })
      return work.view()
    },
    list(scope, page) {
      authorize(scope)
      return pageOf([...scripts.values()].filter(s => sameScope(s.method.scope, scope)).map(s => s.listItem()), page)
    },
    read: (id, focus) => script(id).view(focus),
    estimate: step => runs.estimate(script(step.scriptId), step),
    run: (step, quoteId, requestId) => runs.start(script(step.scriptId), step, quoteId, requestId),
    cancel: id => runs.reconcile(id, true),
    reconcile: id => runs.reconcile(id),
    decide: runs.decide,
    amend(step, draft) {
      const work = script(step.scriptId)
      const slot = locate(work.slots, step)
      const prior = slot.history.at(-1)
      if (!prior) throw new PlaybookError('HUA_PLY_MISSING_INPUT', { positions: [slot.position] })
      if (draft.documentId !== prior.documentId) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      let inputs, doc
      try {
        inputs = work.materials(slot)
        doc = options.documents.read(draft.documentId)
      } catch (cause) {
        if (!(cause instanceof DocumentError)) throw cause
        let code: PlaybookError['code'] = 'HUA_PLY_STALE_INPUT'
        if (cause.code === 'HUA_DOC_NOT_FOUND') code = 'HUA_PLY_NOT_FOUND'
        if (cause.code === 'HUA_DOC_STORAGE_FAILED') code = 'HUA_PLY_STORAGE_FAILED'
        throw new PlaybookError(code, { causeCode: cause.code }, { cause })
      }
      if (doc.version !== draft.version || !sameBasis(doc.basisRefs, inputs)) {
        throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [slot.position] })
      }
      if (prior.version !== draft.version) {
        work.check(step.expectedRevision)
        committed(work, work.append(slot, draft, inputs))
      }
      return work.view(slot.position)
    },
    handoff: (id, episode) => script(id).handoff(episode),
  }
}
