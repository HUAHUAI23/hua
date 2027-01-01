/** 当前作品的写作运行：发起、停止、核对、采用与重写。链订阅只读，不派发生成。 */
import { useEffect, useRef, useState } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { writingReason, type ChainOutcome, type ChainSnapshot, type WritingReason } from '@hua/chains/types'
import { uuidv7 } from '@hua/ids'
import type { FollowingStep, Position, Quote, RequestId, RunId, RunView, ScriptView } from '@hua/playbooks/types'
import { extractPlaybookErrorCode, extractUnpricedModel, mapPlaybookErrorKey } from './domain.ts'
import type { PlaybooksLocaleKey } from './locales.ts'
import type { PlaceStore } from './place.ts'
import { samePosition } from './progress.ts'
import type { PlaybooksActions } from './queries.ts'

export type ResumeSource = { continueFrom: RunId } | { retryFrom: RunId }

/** 一次失败的操作，只在发生的位置显示。 */
export interface WritingFailure {
  readonly position: Position
  readonly key: PlaybooksLocaleKey
  /** 缺少价格的模型，存在时提供设置入口。 */
  readonly unpriced?: string | undefined
}

/** 焦点位置最近一次没有产出稿件的运行。 */
export interface StoppedRun {
  readonly state: 'failed' | 'interrupted' | 'cancelled'
  readonly runId: RunId
  readonly reason?: WritingReason | undefined
}

/** 写作状态与操作。 */
export interface Writing {
  readonly busy: boolean
  readonly failure: WritingFailure | undefined
  readonly stopped: StoppedRun | undefined
  /** 作者已离开的位置上没有写完的运行。作者自己停止的不提示。 */
  readonly ended: { readonly position: Position } | undefined
  /** 焦点位置待确认的完整候选稿。 */
  readonly candidate: string | undefined
  readonly candidateEdited: boolean
  readonly keepEditedCandidate: () => void
  readonly applySuggestion: (text: string) => void
  readonly applyUnfinished: (text: string) => Promise<boolean>
  readonly undoCandidate: (() => void) | undefined
  readonly redoCandidate: (() => void) | undefined
  readonly editCandidate: (text: string) => void
  readonly resetCandidate: () => void
  readonly restoreCandidate: (runId: RunId) => Promise<boolean>
  readonly readCandidate: (id: NonNullable<RunView['chainRunId']>) => Promise<string>
  readonly usage: Quote['ceiling'] | undefined
  readonly disconnected: boolean
  readonly reconnect: () => void
  readonly dismiss: () => void
  readonly write: (request?: string) => Promise<boolean>
  readonly rerun: (request: string, fromScratch: boolean, adoptChanges: boolean, source?: ResumeSource) => Promise<boolean>
  readonly keep: () => void
  readonly retry: (runId: RunId) => Promise<boolean>
  /** 保留停下的运行已写出的正文，按要求从断点接着写。 */
  readonly continueFrom: (runId: RunId, request?: string) => Promise<boolean>
  readonly stop: () => void
  readonly check: () => void
  /** 放弃候选稿，保留已采用的稿件，不重新写。 */
  readonly reject: () => void
  /** 采用候选稿并接着写 following，缺前置稿时转到该前置稿，由作者发起。阶段末停下。 */
  readonly adopt: (following: FollowingStep | null) => void
}

/** 链的完成状态在应用回执出现后不再是候选稿。 */
function candidateOf(snapshot: ChainSnapshot | undefined): string | undefined {
  const outcome = snapshot?.outcome
  if (snapshot?.run.status !== 'succeeded' || snapshot.run.application !== 'playbook') return undefined
  if (outcome?.status !== 'succeeded' || outcome.receipts.length > 0) return undefined
  return outcome.candidate.chain === 'screenplay' ? outcome.candidate.content : undefined
}

function isStopped(state: RunView['state'] | ChainOutcome['status'] | undefined): state is StoppedRun['state'] {
  return state === 'failed' || state === 'interrupted' || state === 'cancelled'
}

/**
 * @param options - 作品视图、画布主会话、Host 操作，以及写入后刷新和切换位置的回调。
 * @returns 焦点位置的写作状态与操作。
 */
export function useWriting({ actions, place, sessionId, view, reload, navigate }: {
  readonly actions: PlaybooksActions
  readonly place: PlaceStore
  readonly sessionId: SessionId | undefined
  readonly view: ScriptView | undefined
  readonly reload: () => void
  readonly navigate: (position: Position) => void
}): Writing {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<WritingFailure>()
  const [last, setLast] = useState<RunView>()
  const [snapshot, setSnapshot] = useState<ChainSnapshot>()
  const [disconnected, setDisconnected] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const run = view?.activeRun ?? undefined
  // 作品可能先移除活动运行，保留它直到链送达终态。
  useEffect(() => { if (run) setLast(run) }, [run])
  const recent = last && last.scriptId === view?.id ? last : undefined
  const tracked = run ?? recent
  const chainId = tracked?.chainRunId
  const reviewing = run?.state === 'awaiting_checkpoint'

  useEffect(() => {
    setSnapshot(undefined)
    setDisconnected(false)
    if (!chainId || !sessionId) return
    const controller = new AbortController()
    const { signal } = controller
    const watch = async () => {
      for await (const item of actions.watchChain(sessionId, chainId, signal)) {
        if (signal.aborted) return
        setSnapshot(item)
        if (item.outcome) return
      }
      if (!signal.aborted) setDisconnected(true)
    }
    void watch().catch(() => { if (!signal.aborted) setDisconnected(true) })
    return () => { controller.abort() }
  }, [actions, chainId, sessionId, attempt, reviewing])

  // 作品订阅恢复后会读到新的视图，此时重新读取断开的链。
  const failedView = useRef<ScriptView>(undefined)
  useEffect(() => {
    if (!disconnected) { failedView.current = undefined; return }
    if (failedView.current && failedView.current !== view) setAttempt(count => count + 1)
    failedView.current = view
  }, [disconnected, view])

  const here = view !== undefined && tracked !== undefined && samePosition(tracked.position, view.focus)
  const latest = snapshot?.run.id === chainId ? snapshot : undefined
  const chain = here ? latest : undefined
  const outcome = chain?.outcome ?? undefined
  const original = reviewing ? candidateOf(chain) : undefined
  const [, refreshDraft] = useState(0)
  const draft = view && place.read().candidateDrafts?.[view.id]
  const candidate = original !== undefined && draft && draft.runId === run?.id ? draft.content : original
  const candidateEdited = candidate !== original
  useEffect(() => {
    if (!view || !draft || (run && (!reviewing || run.id === draft.runId))) return
    const { [view.id]: _previous, ...others } = place.read().candidateDrafts ?? {}
    // 接受原始候选的回执也可能在重连后才到。只把同一运行的修改带到对应文档，不覆盖别的本机草稿。
    const adopted = view.checkpoints.find(item => item.kind === 'adopt' && item.runId === draft.runId)
    if (!run && !adopted) return
    const drafts = place.read().drafts
    if (adopted && drafts[adopted.documentId]) return
    place.write({ candidateDrafts: others, ...(adopted && { drafts: { ...drafts,
      [adopted.documentId]: { content: draft.content, base: adopted.version },
    } }) })
    refreshDraft(count => count + 1)
  }, [view, draft, run, reviewing, place])

  const history = draft?.runId === run?.id ? draft : undefined
  const undo = history?.undo ?? []
  const redo = history?.redo ?? []
  function editCandidate(content: string | undefined, mode: 'typing' | 'suggestion' | 'undo' | 'redo' = 'typing') {
    if (!view || !run || original === undefined || candidate === undefined) return
    const { [view.id]: _previous, ...others } = place.read().candidateDrafts ?? {}
    const coalesce = mode === 'typing' && history?.typing
    const entry = content === undefined ? undefined : {
      runId: run.id, content, typing: mode === 'typing',
      undo: mode === 'undo' ? undo.slice(0, -1) : coalesce ? undo : [...undo, candidate],
      redo: mode === 'undo' ? [...redo, candidate] : mode === 'redo' ? redo.slice(0, -1) : [],
    }
    place.write({ candidateDrafts: entry ? { ...others, [view.id]: entry } : others })
    refreshDraft(count => count + 1)
  }

  // 链失败可能早于作品状态送达，以先到的终态为准。
  const state = isStopped(outcome?.status) ? outcome.status : run ? undefined : recent?.state
  const reason = outcome && 'errorCode' in outcome ? writingReason(outcome.errorCode, outcome.diagnostics)
    : recent?.reason
  const stopped = view?.stoppedRun ?? view?.unfinished
  const elsewhere = here || run || !recent ? undefined : isStopped(latest?.outcome?.status) ? latest.outcome.status : recent.state

  /** 失败记在当前位置。操作转到另一步后，用 moveTo 把之后的失败记到那一步。 */
  async function submit(position: Position, operation: (moveTo: (position: Position) => void) => Promise<void>): Promise<boolean> {
    let at = position
    setBusy(true)
    setFailure(undefined)
    try {
      await operation(next => {
        at = next
        navigate(next)
      })
      return true
    } catch (cause) {
      const unpriced = extractUnpricedModel(cause)
      setFailure({ position: at, unpriced, key: unpriced === undefined ? mapPlaybookErrorKey(cause) : 'writingPriceMissing' })
      return false
    } finally {
      setBusy(false)
      reload()
    }
  }

  async function start(target: ScriptView, position: Position, options: {
    request?: string | undefined
    source?: ResumeSource
    referenceKey?: string
    fromScratch?: boolean
    requestId?: RequestId
  }): Promise<void> {
    const { request, source, requestId = brandString<RequestId>(uuidv7()) } = options
    const quote = await actions.estimate({
      ...source,
      ...(options.referenceKey && { referenceKey: options.referenceKey }),
      ...(options.fromScratch !== undefined && { fromScratch: options.fromScratch }),
      ...(target.activeRun?.state === 'awaiting_checkpoint' && {
        candidate: { runId: target.activeRun.id, ...(request && candidateEdited && candidate !== undefined && { text: candidate }) },
      }),
      scriptId: target.id, expectedRevision: target.revision, ...position, ...(request && { authorRequest: request }),
    })
    setLast(await actions.run(quote.step, quote.id, requestId))
  }

  async function startFollowing(adopted: ScriptView, position: Position) {
    const requestId = brandString<RequestId>(uuidv7())
    try {
      await start(adopted, position, { requestId })
    } catch (cause) {
      // 仅当本次采用的人物任务结算是唯一修订时，才用同一请求重新估价一次。
      const checkpoint = adopted.checkpoints.at(-1)
      if (extractPlaybookErrorCode(cause) !== 'HUA_PLY_REVISION_CONFLICT' || !checkpoint
        || !adopted.characterSync?.some(job => job.checkpointId === checkpoint.id && job.state === 'pending')) throw cause
      const latest = await actions.readScript(adopted.id, adopted.focus)
      if (latest.revision !== adopted.revision + 1 || latest.checkpoints.at(-1)?.id !== checkpoint.id
        || latest.characterSync?.some(job => job.state === 'pending')
        || latest.activeRun || !latest.following?.writable || !samePosition(latest.following.position, position)) throw cause
      await start(latest, position, { requestId })
    }
  }

  return {
    busy,
    failure: failure && samePosition(failure.position, view?.focus) ? failure : undefined,
    stopped: stopped && isStopped(stopped.state)
      ? { runId: stopped.runId, state: stopped.state, reason: view?.stoppedRun?.reason }
      : here && isStopped(state) ? { runId: tracked.id, state, reason } : undefined,
    ended: recent && (elsewhere === 'failed' || elsewhere === 'interrupted') ? { position: recent.position } : undefined,
    candidate, candidateEdited, editCandidate,
    keepEditedCandidate: () => {
      if (!view || !run || !candidateEdited || !candidate?.trim() || busy) return
      void submit(view.focus, async () => {
        await actions.decide({ scriptId: view.id, expectedRevision: view.revision }, run.id, 'adopt')
        setLast(undefined)
      })
    },
    applySuggestion: content => { editCandidate(content, 'suggestion') },
    applyUnfinished: async text => {
      const stopped = view?.unfinished
      if (!view || !stopped || busy) return false
      return submit(view.focus, async () => {
        await actions.updateScript({ scriptId: view.id, expectedRevision: view.revision }, {
          kind: 'replaceUnfinished', position: view.focus, runId: stopped.runId, original: stopped.text, text,
        })
      })
    },
    undoCandidate: undo.length ? () => { editCandidate(undo.at(-1), 'undo') } : undefined,
    redoCandidate: redo.length ? () => { editCandidate(redo.at(-1), 'redo') } : undefined,
    resetCandidate: () => { editCandidate(undefined) },
    restoreCandidate: async restore => {
      if (!view || !run || candidateEdited) return false
      return submit(view.focus, async () => {
        await actions.decide({ scriptId: view.id, expectedRevision: view.revision }, run.id, { restore })
      })
    },
    readCandidate: async id => {
      const result = sessionId && await actions.readChainOutcome(sessionId, id)
      if (!result || result.status !== 'succeeded' || result.candidate.chain !== 'screenplay') throw new Error('HUA_PLY_NOT_FOUND')
      return result.candidate.content
    },
    usage: here ? outcome?.usage ?? tracked.usage : undefined,
    disconnected: here && disconnected,
    reconnect: () => { setAttempt(count => count + 1) },
    dismiss: () => { setFailure(undefined) },
    write: async request => {
      if (!view) return false
      return submit(view.focus, async () => {
        setLast(undefined)
        await start(view, view.focus, { request })
      })
    },
    keep: () => {
      const draft = view?.checkpoints.at(-1)
      const keepChanges = view?.keepChanges
      if (!view || !keepChanges || !draft || busy || run) return
      void submit(view.focus, async () => {
        await actions.amend({ scriptId: view.id, expectedRevision: view.revision, ...view.focus, keepChanges },
          { documentId: draft.documentId, version: draft.version })
      })
    },
    rerun: async (request, fromScratch, adoptChanges, source) => {
      if (!view || busy || (run && (adoptChanges || run.state !== 'awaiting_checkpoint'))) return false
      return submit(view.focus, async () => {
        const references = view.references ?? []
        let next = view
        if (adoptChanges) {
          for (const ref of references) {
            if (!ref.position || !ref.pendingVersion) continue
            next = await actions.amend({ scriptId: view.id, expectedRevision: next.revision, ...ref.position },
              { documentId: ref.documentId, version: ref.pendingVersion })
          }
          const refreshed = await actions.readScript(view.id, view.focus)
          if (refreshed.revision !== next.revision || refreshed.references?.length !== references.length
            || references.some((ref, index) => {
              const actual = refreshed.references?.[index]
              const version = ref.position ? ref.pendingVersion ?? ref.version : ref.version
              return actual?.documentId !== ref.documentId || actual.version !== version || (actual.position && actual.pendingVersion)
            })) throw new Error('HUA_PLY_STALE_INPUT')
          next = refreshed
        }
        if (!next.referenceKey) throw new Error('HUA_PLY_STALE_INPUT')
        await start(next, view.focus, {
          request: request.trim(), referenceKey: next.referenceKey,
          ...(source ? { source } : !run && { fromScratch }),
        })
      })
    },
    retry: async runId => {
      if (!view || busy) return false
      return submit(view.focus, async () => {
        setLast(undefined)
        await start(view, view.focus, { source: { retryFrom: runId } })
      })
    },
    continueFrom: async (runId, request) => {
      if (!view) return false
      return submit(view.focus, async () => {
        setLast(undefined)
        await start(view, view.focus, { request, source: { continueFrom: runId } })
      })
    },
    stop: () => {
      if (!view) return
      const auto = view.autoWrite
      if (auto?.state === 'running') {
        void submit(view.focus, async () => { await actions.stopAutoWrite(view.id, auto.id) })
        return
      }
      if (run) void submit(view.focus, async () => { setLast(await actions.cancel(run.id)) })
    },
    check: () => { if (view && run) void submit(view.focus, async () => { setLast(await actions.reconcile(run.id)) }) },
    reject: () => {
      if (!view || !run) return
      void submit(view.focus, async () => {
        await actions.decide({ scriptId: view.id, expectedRevision: view.revision }, run.id, 'reject')
        setLast(undefined)
      })
    },
    adopt: following => {
      if (!view || !run || candidateEdited) return
      void submit(view.focus, async moveTo => {
        const adopted = await actions.decide({ scriptId: view.id, expectedRevision: view.revision }, run.id, 'adopt')
        setLast(undefined)
        if (!following) return
        // 以采用后的状态为准，其间前置稿可能又变了。
        const missing = following.missing ?? adopted.following?.missing
        moveTo(missing ?? following.position)
        if (!missing && following.writable && adopted.following?.writable
          && samePosition(adopted.following.position, following.position)) await startFollowing(adopted, following.position)
      })
    },
  }
}
