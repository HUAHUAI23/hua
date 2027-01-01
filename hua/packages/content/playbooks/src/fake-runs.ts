/** 内存运行先占用作品，再通过 Host 专用入口派发和采纳。 */
import { isDeepStrictEqual } from 'node:util'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  ChainError, type ChainRun, type Chains, type DocumentReceipt, type PlaybookChains,
} from '@hua/chains'
import { writingReason } from '@hua/chains/types'
import type { TaskInitiator } from '@hua/contracts'
import type { DocumentScope } from '@hua/documents'
import { uuidv7 } from '@hua/ids'
import type { PlaybookChanged, PlaybookRunEvent } from './contract.ts'
import { PlaybookError } from './errors.ts'
import type { CandidateNotes } from './author-edits.ts'
import { checkAutoDispatch, pausedProgress, planAutoWrite, progressKeys, type PlannedAutoWrite } from './auto-write-plan.ts'
import { runLocation } from './stored-runs.ts'
import type { Slot } from './positions.ts'
import { acceptDraft, reviewDraft } from './review-draft.ts'
import { sameBasis } from './history.ts'
import type { ScriptState } from './script.ts'
import { checkRunIds, isActiveRunState, mapRunError, quoteStep, runIdempotencyKey, samePosition } from './step-request.ts'
import type {
  DraftDecision, AutoWriteId, AutoWritePauseReason, AutoWriteQuote, AutoWriteRequest, AutoWriteView,
  Checkpoint, Edit, Position, Quote, QuoteId, RequestId, RunId, RunState, RunView, ScriptChange, ScriptId, Step,
} from './types.ts'

/** 查链入口没有直接应用能力。授权和发起人由 Host 提供。 */
export interface RunOptions {
  readonly chains: Pick<Chains, 'estimate' | 'get' | 'outcome' | 'findByKey' | 'cancel'>
  readonly playbookChains: PlaybookChains
  readonly approved: (quote: Quote) => boolean
  readonly approvedAutoWrite?: (quote: AutoWriteQuote) => boolean
  /** 每步派发前按作品范围和发起人检查单步预算，省略时跳过此项检查。 */
  readonly checkAutoWriteBudget?: (scope: DocumentScope, quote: Quote, origin: TaskInitiator) => void
  readonly origin: () => TaskInitiator
  readonly owner?: Parameters<PlaybookChains['run']>[2]
}

interface Entry {
  readonly script: ScriptState
  readonly episodeKey: number | null
  readonly slot: Slot
  readonly authorRequest: string | null
  readonly quote: Quote
  readonly key: string
  readonly autoOrigin: TaskInitiator | null
  view: RunView
  readonly notes?: CandidateNotes | undefined
  archived: boolean
  accepted?: readonly number[] | undefined
  applying: boolean
}

type ChainIds = Pick<RunView, 'chainRunId' | 'jobId'>
type RunUpdate = ChainIds & Pick<RunView, 'usage' | 'chainErrorCode' | 'errorCode' | 'reason'>

/**
 * @param options - 工作台独占的写入口与链查询服务。
 * @param authorize - 每次访问运行时重查作用域。
 * @param notify - 转发已提交状态。
 * @param committed - 通知新检查点。
 * @returns 内存服务的单步运行操作。
 */
export function createRuns(
  options: RunOptions,
  authorize: (script: ScriptState) => void,
  notify: (event: PlaybookRunEvent) => void,
  committed: (script: ScriptState, cp: Checkpoint) => void,
  notifyChanged?: (event: PlaybookChanged) => void,
) {
  const { chains, playbookChains } = options
  const runs = new Map<RunId, Entry>()
  const requests = new Map<string, Entry>()
  const quotes = new Map<QuoteId, Quote>()
  const autoQuotes = new Map<QuoteId, AutoWriteQuote>()

  interface AutoEntry {
    readonly id: AutoWriteId
    readonly script: ScriptState
    readonly requestId: RequestId
    readonly quoteId: QuoteId
    readonly progressKeys: readonly string[]
    remaining: PlannedAutoWrite['grants']
    readonly request: AutoWriteRequest
    readonly origin: TaskInitiator
    fromEpisode: number
    toEpisode: number
    state: 'running' | 'paused' | 'completed' | 'cancelled'
    position: Position
    completedSteps: number
    totalSteps: number
    writtenEpisodeKeys: number[]
    currentRunId?: RunId
    pauseReason?: AutoWritePauseReason
    missing?: Position
    errorCode?: PlaybookError['code']
    chainErrorCode?: RunView['chainErrorCode']
  }

  const autoWrites = new Map<AutoWriteId, AutoEntry>()
  const autoRequests = new Map<string, AutoEntry>()
  const activeAutos = new Map<ScriptId, AutoEntry>()

  function toAutoView(auto: AutoEntry): AutoWriteView & { readonly terminal?: 'completed' | 'cancelled' } {
    const reason = auto.state === 'paused' && auto.currentRunId ? runs.get(auto.currentRunId)?.view.reason : undefined
    const writtenEpisodes = auto.writtenEpisodeKeys
      .map(key => auto.script.episodeKeys.indexOf(key) + 1)
      .filter(ep => ep > 0)
      .sort((a, b) => a - b)
    return structuredClone({
      id: auto.id,
      scriptId: auto.script.id,
      stageId: auto.request.stageId,
      fromEpisode: auto.fromEpisode,
      toEpisode: auto.toEpisode,
      state: auto.state === 'running' ? 'running' : 'paused',
      ...(auto.state === 'completed' || auto.state === 'cancelled' ? { terminal: auto.state } : {}),
      position: auto.position,
      completedSteps: auto.completedSteps,
      totalSteps: auto.totalSteps,
      writtenEpisodes,
      ...(auto.currentRunId ? { currentRunId: auto.currentRunId } : {}),
      ...(reason && { reason }),
      ...(auto.pauseReason ? { pauseReason: auto.pauseReason } : {}),
      ...(auto.missing ? { missing: auto.missing } : {}),
      ...(auto.errorCode ? { errorCode: auto.errorCode } : {}),
      ...(auto.chainErrorCode ? { chainErrorCode: auto.chainErrorCode } : {}),
    })
  }

  function syncScriptAuto(script: ScriptState): void {
    const current = activeAutos.get(script.id)
    if (!current || (current.state !== 'running' && current.state !== 'paused')) {
      script.autoWrite = null
      return
    }
    const { terminal: _terminal, ...view } = toAutoView(current)
    script.autoWrite = view
  }

  function emitAutoChanged(script: ScriptState): void {
    notifyChanged?.({ scope: script.method.scope, methodId: script.method.id, scriptId: script.id })
  }

  function lookup(runId: RunId): Entry {
    const entry = runs.get(runId)
    if (!entry) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    authorize(entry.script)
    return entry
  }

  function archive(entry: Entry) {
    entry.archived = true
    entry.view = { ...entry.view, state: 'rejected' }
  }

  function transition(entry: Entry, state: RunState, fields: RunUpdate = {}) {
    const { errorCode: _oldError, chainErrorCode: _oldCause, reason: _oldReason, ...prior } = entry.view
    const next = { ...prior, state, ...fields }
    const changed = !isDeepStrictEqual(entry.view, next) || entry.script.active === null
    entry.view = next
    const ids = entry.notes?.syncDrafts
    if (ids) entry.script.pendingSync = state === 'adopted' || state === 'rejected' ? ids.slice(1) : ids
    entry.script.active = isActiveRunState(state) ? {
      view: next, quote: entry.quote,
      ...(entry.notes && { notes: entry.notes }),
      ...(entry.authorRequest && { request: entry.authorRequest }),
    } : null
    if (entry.quote.step.candidate && ['failed', 'cancelled', 'interrupted'].includes(state)) {
      const base = lookup(entry.quote.step.candidate.runId)
      base.archived = false
      transition(base, 'awaiting_checkpoint')
    }
    if (state === 'adopted' || state === 'rejected') syncPaused(entry.script)
    if (changed) notify({
      scriptId: next.scriptId, runId: next.id, position: next.position, state,
      ...(next.chainRunId ? { chainRunId: next.chainRunId } : {}),
      ...(next.errorCode ? { errorCode: next.errorCode } : {}),
    })
    return structuredClone(next)
  }

  function uncertain(entry: Entry, { cause, ...ids }: ChainIds & { cause?: unknown } = {}) {
    const result = transition(entry, 'unknown', {
      ...ids, errorCode: 'HUA_PLY_OUTCOME_UNKNOWN',
      ...(cause instanceof ChainError ? { chainErrorCode: cause.code } : {}),
    })
    afterStepSettled(entry, false)
    return result
  }

  function latest(script: ScriptState, position: RunView['position']) {
    return [...runs.values()].findLast(entry => entry.script === script && samePosition(entry.view.position, position))
  }

  function estimate(script: ScriptState, step: Step) {
    checkRunIds(step)
    const last = step.retryFrom !== undefined ? latest(script, step) : undefined
    const prepared = quoteStep(script, step, chains, undefined, undefined, last && {
      id: last.view.id, state: last.view.state, notes: last.notes, authorRequest: last.authorRequest, partialText: null,
    })
    quotes.set(prepared.quote.id, prepared.quote)
    return prepared
  }

  function start(script: ScriptState, step: Step, quoteId: QuoteId, requestId: RequestId): RunView {
    checkRunIds(step)
    const requestKey = JSON.stringify([script.id, requestId])
    const prior = requests.get(requestKey)
    if (prior) {
      if (prior.quote.id !== quoteId || !isDeepStrictEqual(prior.quote.step, step)) {
        throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId: prior.view.id })
      }
      return structuredClone(prior.view)
    }
    const approved = quotes.get(quoteId)
    if (!approved || !isDeepStrictEqual(approved.step, step)) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
    const { quote, request, slot, notes } = estimate(script, step)
    if (quote.id !== quoteId) {
      const priceChanged = !isDeepStrictEqual(approved.ceiling, quote.ceiling)
      throw new PlaybookError(priceChanged ? 'HUA_PLY_APPROVAL_REQUIRED' : 'HUA_PLY_STALE_INPUT')
    }
    if (!options.approved(structuredClone(quote))) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
    script.checkStep(step)
    if (step.candidate) archive(lookup(step.candidate.runId))
    const id = brandString<RunId>(uuidv7())
    const view: RunView = { id, scriptId: script.id, position: slot.position, quoteId, requestId, state: 'queued' }
    const autoOrigin = quote.checkpoint === 'auto_if_ready' ? options.origin() : null
    const entry: Entry = {
      script, slot, quote, episodeKey: runLocation(script.episodeKeys, slot.position).episodeKey, authorRequest: request.intent.authorRequest ?? null, autoOrigin,
      archived: false, notes, key: runIdempotencyKey(id), view, applying: false,
    }
    runs.set(id, entry)
    requests.set(requestKey, entry)
    transition(entry, 'queued')
    let chain: ChainRun
    try {
      authorize(script)
      script.checkQuote(slot, quote)
      chain = playbookChains.run(id, { ...request, idempotencyKey: entry.key }, options.owner)
    } catch (cause) {
      const error = mapRunError(cause)
      if (error.code === 'HUA_PLY_OUTCOME_UNKNOWN') return uncertain(entry, { cause })
      transition(entry, 'failed', { errorCode: error.code })
      throw error
    }
    return transition(entry, 'running', { chainRunId: chain.id, jobId: chain.jobId })
  }

  function record(entry: Entry, receipt: DocumentReceipt, ids: ChainIds = {}) {
    const { view, script, slot, quote } = entry
    if (receipt.runId !== (ids.chainRunId ?? view.chainRunId) || (quote.target.kind === 'save'
      && (receipt.documentId !== quote.target.documentId || receipt.version !== quote.target.expectedVersion + 1))) {
      return uncertain(entry, ids)
    }
    const cp = script.append(slot, receipt, quote.materials, view.id)
    script.adopted.set(cp.id, { request: entry.authorRequest, notes: entry.notes })
    const result = transition(entry, 'adopted', ids)
    committed(script, cp)
    return result
  }

  function reconcile(runId: RunId, cancel = false): RunView {
    const entry = lookup(runId)
    const { script, view, quote } = entry
    if (!isActiveRunState(view.state)) return structuredClone(view)
    if (view.state === 'queued' || view.state === 'applying' || (cancel && view.state === 'unknown')) {
      throw new PlaybookError('HUA_PLY_BUSY', { runId })
    }
    const { scope } = script.method
    let chain, outcome
    let ids: ChainIds = {}
    try {
      chain = view.chainRunId ? chains.get(view.chainRunId) : chains.findByKey(scope, entry.key)
      if (!chain || chain.application !== 'playbook' || chain.chain !== 'screenplay'
        || chain.scope.kind !== scope.kind || chain.scope.id !== scope.id) return uncertain(entry)
      ids = { chainRunId: chain.id, jobId: chain.jobId }
      if (cancel && chain.status === 'running') chain = chains.cancel(chain.id)
      outcome = chains.outcome(chain.id)
    } catch (cause) {
      if (cause instanceof ChainError && cause.code === 'HUA_CHAIN_FORBIDDEN') throw mapRunError(cause)
      return uncertain(entry, { ...ids, cause })
    }
    if (!outcome) {
      if (chain.status === 'running' && !entry.applying) return transition(entry, 'running', ids)
      const unk = uncertain(entry, ids)
      afterStepSettled(entry, cancel)
      return unk
    }
    const { usage, status } = outcome
    if (status === 'cancelled') {
      const cancelled = transition(entry, status, { ...ids, usage })
      afterStepSettled(entry, cancel)
      return cancelled
    }
    if (status !== 'succeeded') {
      const errorCode = status === 'unknown' ? 'HUA_PLY_OUTCOME_UNKNOWN' : 'HUA_PLY_CHAIN_FAILED'
      const ended = transition(entry, status, { ...ids, usage, errorCode, chainErrorCode: outcome.errorCode, reason: writingReason(outcome.errorCode, outcome.diagnostics) })
      afterStepSettled(entry, cancel)
      return ended
    }
    if (outcome.candidate.chain !== 'screenplay' || !outcome.candidate.content.trim() || !sameBasis(outcome.candidate.basisRefs, quote.materials)) {
      const failed = transition(entry, 'failed', { ...ids, usage, errorCode: 'HUA_PLY_CHAIN_FAILED', chainErrorCode: 'HUA_CHAIN_OUTPUT_INVALID' })
      afterStepSettled(entry, cancel)
      return failed
    }
    const receipt = outcome.receipts.find(item => item.kind === 'document')
    if (receipt) {
      const recorded = record(entry, receipt, ids)
      afterStepSettled(entry, cancel)
      return recorded
    }
    if (entry.applying) return uncertain(entry, ids)
    if (!cancel && view.state === 'running' && entry.autoOrigin && !outcome.diagnostics.length) {
      try {
        const adopted = adopt(entry, chain.id, entry.autoOrigin, { ...ids, usage })
        afterStepSettled(entry, false)
        return adopted
      } catch (cause) {
        afterStepSettled(entry, false)
        throw cause
      }
    }
    const awaiting = transition(entry, 'awaiting_checkpoint', { ...ids, usage })
    afterStepSettled(entry, cancel)
    return awaiting
  }

  function decide(edit: Edit, runId: RunId, action: DraftDecision) {
    const entry = lookup(runId)
    const { script, slot, quote, view } = entry
    if (script.id !== edit.scriptId) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    const result = () => script.view(slot.position)
    const accepted = typeof action === 'object' && 'acceptChanges' in action ? action.acceptChanges : undefined
    if (!entry.archived && (typeof action === 'string' || accepted)) {
      if (view.state === (action === 'reject' ? 'rejected' : 'adopted') && isDeepStrictEqual(entry.accepted, accepted)) return result()
    }
    if (view.state === 'adopted' || view.state === 'rejected') throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
    if (script.active?.view.id !== runId || view.state !== 'awaiting_checkpoint' || !view.chainRunId) {
      throw new PlaybookError('HUA_PLY_BUSY', { runId })
    }
    if (script.revision !== edit.expectedRevision) {
      throw new PlaybookError('HUA_PLY_REVISION_CONFLICT', { scriptId: script.id, revision: script.revision })
    }
    if (typeof action === 'object' && 'restore' in action) {
      const prior = lookup(action.restore)
      if (prior.script !== script || !prior.archived || prior.quote.step.expectedRevision !== edit.expectedRevision
        || !samePosition(view.position, prior.view.position)) throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
      archive(entry)
      prior.archived = false
      transition(prior, 'awaiting_checkpoint')
      return result()
    }
    if (action === 'reject') {
      transition(entry, 'rejected')
      return result()
    }
    script.checkQuote(slot, quote)
    if (typeof action === 'object' && (!entry.notes?.syncDrafts || !accepted)) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
    adopt(entry, view.chainRunId, options.origin(), {}, accepted)
    return result()
  }

  function adopt(entry: Entry, chainRunId: ChainRun['id'], origin: TaskInitiator, update: RunUpdate, accepted?: readonly number[]) {
    const { script, slot, quote, view: { id: runId } } = entry
    const content = accepted && acceptDraft(reviewDraft(quote.target, chainRunId, script.docs, chains), accepted)
    entry.accepted = accepted?.slice()
    entry.applying = true
    transition(entry, 'applying', update)
    let receipt
    try {
      authorize(script)
      script.checkQuote(slot, quote)
      receipt = content === undefined ? playbookChains.apply(runId, chainRunId, origin)
        : playbookChains.apply(runId, chainRunId, origin, content)
    } catch (cause) {
      const error = mapRunError(cause)
      if (error.code === 'HUA_PLY_OUTCOME_UNKNOWN' || error.code === 'HUA_PLY_STORAGE_FAILED') uncertain(entry, { cause })
      else {
        entry.applying = false
        entry.accepted = undefined
        transition(entry, 'awaiting_checkpoint', { errorCode: error.code })
      }
      throw error
    }
    const result = record(entry, receipt)
    if (result.state === 'unknown') throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId })
    return result
  }

  function cancelAuto(script: ScriptState): void {
    const auto = activeAutos.get(script.id)
    if (!auto) return
    auto.state = 'cancelled'
    delete auto.currentRunId
    activeAutos.delete(script.id)
    syncScriptAuto(script)
    emitAutoChanged(script)
  }

  function pauseAuto(
    auto: AutoEntry,
    reason: AutoWritePauseReason,
    position: Position,
    extra: { missing?: Position; errorCode?: PlaybookError['code']; chainErrorCode?: RunView['chainErrorCode']; currentRunId?: RunId } = {},
  ): void {
    auto.state = 'paused'
    auto.pauseReason = reason
    auto.position = position
    if (extra.missing) auto.missing = extra.missing
    else delete auto.missing
    if (extra.errorCode) auto.errorCode = extra.errorCode
    else delete auto.errorCode
    if (extra.chainErrorCode) auto.chainErrorCode = extra.chainErrorCode
    else delete auto.chainErrorCode
    if (extra.currentRunId) auto.currentRunId = extra.currentRunId
    else delete auto.currentRunId
    syncScriptAuto(auto.script)
    emitAutoChanged(auto.script)
  }

  function dispatchAutoStep(auto: AutoEntry, prepared: ReturnType<typeof quoteStep>): void {
    const { script, origin } = auto
    const { quote, request, slot, notes } = prepared
    const id = brandString<RunId>(uuidv7())
    const reqId = brandString<RequestId>(`auto:${auto.id}:${String(auto.completedSteps + 1)}:${id}`)
    const view: RunView = { id, scriptId: script.id, position: slot.position, quoteId: quote.id, requestId: reqId, state: 'queued' }
    const entry: Entry = {
      script, slot, quote, episodeKey: runLocation(script.episodeKeys, slot.position).episodeKey, authorRequest: null, autoOrigin: quote.target.kind === 'create' ? origin : null, archived: false, notes, key: runIdempotencyKey(id), view, applying: false,
    }
    runs.set(id, entry)
    requests.set(JSON.stringify([script.id, reqId]), entry)
    auto.currentRunId = id
    auto.position = slot.position
    syncScriptAuto(script)
    transition(entry, 'queued')
    let chain: ChainRun
    try {
      authorize(script)
      script.checkQuote(slot, quote)
      checkAutoDispatch(script, auto.remaining, quote)
      options.checkAutoWriteBudget?.(script.method.scope, quote, origin)
      auto.remaining = auto.remaining.slice(1)
      chain = playbookChains.run(id, { ...request, idempotencyKey: entry.key }, options.owner)
    } catch (cause) {
      const error = mapRunError(cause)
      if (error.code === 'HUA_PLY_OUTCOME_UNKNOWN') {
        uncertain(entry, { cause })
        pauseAuto(auto, 'outcome_unknown', slot.position, { errorCode: 'HUA_PLY_OUTCOME_UNKNOWN', currentRunId: id })
        return
      }
      transition(entry, 'failed', { errorCode: error.code })
      pauseAuto(auto, error.code === 'HUA_PLY_BUDGET_EXCEEDED' || error.code === 'HUA_PLY_BUDGET_UNAVAILABLE'
        ? 'budget_exceeded'
        : error.code === 'HUA_PLY_MISSING_INPUT' || error.code === 'HUA_PLY_STALE_INPUT'
          ? 'missing_input'
          : 'failed', slot.position, {
        errorCode: error.code,
        ...(cause instanceof ChainError && { chainErrorCode: cause.code }),
      })
      return
    }
    transition(entry, 'running', { chainRunId: chain.id, jobId: chain.jobId })
    if (chain.status === 'succeeded') reconcile(id)
  }

  function afterStepSettled(entry: Entry, cancelled: boolean): void {
    const auto = activeAutos.get(entry.script.id)
    if (!auto || auto.state !== 'running' || auto.currentRunId !== entry.view.id) return
    const { script } = auto
    const state = entry.view.state
    if ((cancelled && state !== 'unknown') || state === 'cancelled') {
      cancelAuto(script)
      return
    }
    if (state === 'unknown') {
      pauseAuto(auto, 'outcome_unknown', entry.view.position, {
        errorCode: 'HUA_PLY_OUTCOME_UNKNOWN',
        ...(entry.view.chainErrorCode && { chainErrorCode: entry.view.chainErrorCode }),
        currentRunId: entry.view.id,
      })
      return
    }
    if (state === 'awaiting_checkpoint') {
      const reason: AutoWritePauseReason = entry.view.errorCode === 'HUA_PLY_MISSING_INPUT'
        ? 'missing_input'
        : 'checkpoint'
      pauseAuto(auto, reason, entry.view.position, {
        ...(entry.view.errorCode && { errorCode: entry.view.errorCode }),
        currentRunId: entry.view.id,
      })
      return
    }
    if (state === 'failed' || state === 'interrupted') {
      pauseAuto(auto, state === 'interrupted' ? 'interrupted' : 'failed', entry.view.position, {
        currentRunId: entry.view.id,
        ...(entry.view.errorCode && { errorCode: entry.view.errorCode }),
        ...(entry.view.chainErrorCode && { chainErrorCode: entry.view.chainErrorCode }),
      })
      return
    }
    if (state !== 'adopted') return

    auto.completedSteps += 1
    delete auto.currentRunId
    const { completed, blocked, versions } = script.inspectState()
    const ep = entry.slot.position.episode
    if (ep !== null) {
      const epKey = script.episodeKeys[ep - 1]
      const epDone = script.slots
        .filter(s => s.position.stageId === auto.request.stageId && s.position.episode === ep)
        .every(s => completed.has(s))
      if (epDone && epKey !== undefined && !auto.writtenEpisodeKeys.includes(epKey)) {
        auto.writtenEpisodeKeys.push(epKey)
      }
    }

    const next = script.slots.find(slot =>
      slot.position.stageId === auto.request.stageId
      && (slot.position.episode === null || slot.position.episode <= auto.toEpisode)
      && !completed.has(slot))
    if (!next) {
      auto.state = 'completed'
      activeAutos.delete(script.id)
      syncScriptAuto(script)
      emitAutoChanged(script)
      return
    }
    const saved = next.history.at(-1)
    if (saved && versions.get(saved.documentId) !== saved.version) {
      pauseAuto(auto, 'checkpoint', next.position)
      return
    }
    const waiting = next.required.filter(req => !completed.has(req))
    if (waiting.length > 0 || blocked.has(next)) {
      pauseAuto(auto, 'missing_input', next.position, { ...(waiting[0] && { missing: waiting[0].position }) })
      return
    }

    script.autoWrite = null
    let prepared: ReturnType<typeof quoteStep>
    try {
      prepared = quoteStep(script, { scriptId: script.id, expectedRevision: script.revision, ...next.position }, chains)
    } catch (cause) {
      const error = mapRunError(cause)
      const reason: AutoWritePauseReason = error.code === 'HUA_PLY_BUDGET_EXCEEDED' || error.code === 'HUA_PLY_BUDGET_UNAVAILABLE'
        ? 'budget_exceeded'
        : error.code === 'HUA_PLY_MISSING_INPUT' || error.code === 'HUA_PLY_STALE_INPUT'
          ? 'missing_input'
          : 'failed'
      pauseAuto(auto, reason, next.position, {
        errorCode: error.code,
        ...(error.details.positions?.[0] && { missing: error.details.positions[0] }),
      })
      return
    }
    syncScriptAuto(script)
    dispatchAutoStep(auto, prepared)
  }

  function estimateAuto(script: ScriptState, request: AutoWriteRequest): AutoWriteQuote {
    const planned = planAutoWrite(script, request, chains)
    autoQuotes.set(planned.quote.id, planned.quote)
    return structuredClone(planned.quote)
  }

  function startAuto(script: ScriptState, request: AutoWriteRequest, quoteId: QuoteId, requestId: RequestId): AutoWriteView {
    if (typeof requestId !== 'string' || !requestId.trim()) {
      throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { scriptId: script.id })
    }
    const reqKey = JSON.stringify([script.id, requestId])
    const prior = autoRequests.get(reqKey)
    if (prior) {
      if (prior.quoteId !== quoteId || !isDeepStrictEqual(prior.request, request)) {
        throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { scriptId: script.id })
      }
      const { terminal: _terminal, ...view } = toAutoView(prior)
      return view
    }
    const approvedQuote = autoQuotes.get(quoteId)
    if (!approvedQuote || !isDeepStrictEqual(approvedQuote.request, request)) {
      throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
    }
    const planned = planAutoWrite(script, request, chains)
    if (planned.quote.id !== quoteId) {
      const priceChanged = !isDeepStrictEqual(approvedQuote.ceiling, planned.quote.ceiling)
      throw new PlaybookError(priceChanged ? 'HUA_PLY_APPROVAL_REQUIRED' : 'HUA_PLY_STALE_INPUT')
    }
    const granted = options.approvedAutoWrite
      ? options.approvedAutoWrite(structuredClone(planned.quote))
      : options.approved(structuredClone(planned.quote.firstStep))
    if (!granted) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
    const origin = options.origin()
    const existing = activeAutos.get(script.id)
    if (existing?.state === 'running') throw new PlaybookError('HUA_PLY_BUSY', { scriptId: script.id })
    const resuming = existing?.state === 'paused' && existing.request.stageId === request.stageId
      && request.toEpisode >= existing.fromEpisode
    if (existing) {
      existing.state = 'cancelled'
      activeAutos.delete(script.id)
    }
    const id = brandString<AutoWriteId>(uuidv7())
    const entry: AutoEntry = {
      id,
      script,
      requestId,
      quoteId,
      request: planned.quote.request,
      progressKeys: progressKeys(planned.grants, resuming ? existing.progressKeys : []),
      remaining: planned.grants,
      origin,
      fromEpisode: resuming ? existing.fromEpisode : planned.quote.fromEpisode,
      toEpisode: request.toEpisode,
      state: 'running',
      position: planned.firstPrepared.slot.position,
      completedSteps: resuming ? existing.completedSteps : 0,
      totalSteps: (resuming ? existing.completedSteps : 0) + planned.quote.stepCount,
      writtenEpisodeKeys: resuming ? [...existing.writtenEpisodeKeys] : [],
    }
    autoWrites.set(id, entry)
    autoRequests.set(reqKey, entry)
    activeAutos.set(script.id, entry)
    syncScriptAuto(script)
    emitAutoChanged(script)
    dispatchAutoStep(entry, planned.firstPrepared)
    const { terminal: _terminal, ...view } = toAutoView(entry)
    return view
  }

  function stopAuto(script: ScriptState, autoId: AutoWriteId): ScriptState {
    authorize(script)
    const auto = activeAutos.get(script.id)
    if (!auto || auto.id !== autoId) return script
    const runId = auto.currentRunId
    if (runId) {
      const state = lookup(runId).view.state
      if (state === 'running') {
        const result = reconcile(runId, true)
        if (result.state === 'running') throw new PlaybookError('HUA_PLY_BUSY', { runId })
        if (result.state === 'unknown') throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId })
      } else if (state === 'applying' || state === 'unknown' || state === 'queued') {
        throw new PlaybookError('HUA_PLY_BUSY', { runId })
      }
    }
    if (activeAutos.get(script.id) === auto && auto.currentRunId === runId) cancelAuto(script)
    return script
  }

  function reconcileAuto(id: AutoWriteId, cancel = false): AutoWriteView & { readonly terminal?: 'completed' | 'cancelled' } {
    const auto = autoWrites.get(id)
    if (!auto) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    authorize(auto.script)
    const currentRun = auto.currentRunId ? runs.get(auto.currentRunId) : undefined
    if (cancel && (auto.state === 'running' || auto.state === 'paused')) {
      stopAuto(auto.script, id)
    } else if (currentRun && isActiveRunState(currentRun.view.state)) {
      reconcile(currentRun.view.id, false)
    }
    return toAutoView(auto)
  }

  function syncPaused(script: ScriptState, change?: ScriptChange): void {
    const paused = activeAutos.get(script.id)
    if (paused?.state !== 'paused') return
    const end = change?.kind === 'deleteEpisode' && change.episode <= paused.toEpisode
      ? paused.toEpisode - 1 : paused.toEpisode
    const progress = pausedProgress(script, paused.request.stageId, paused.progressKeys, end)
    if (!progress || !progress.totalSteps) {
      cancelAuto(script)
      return
    }
    const { missing, ...fields } = progress
    Object.assign(paused, fields)
    delete paused.currentRunId
    delete paused.errorCode
    delete paused.chainErrorCode
    delete paused.pauseReason
    delete paused.missing
    if (missing) {
      paused.pauseReason = 'missing_input'
      paused.missing = missing
    }
    if (fields.state === 'completed') activeAutos.delete(script.id)
    syncScriptAuto(script)
  }

  return {
    read(script: ScriptState, focus?: RunView['position'], suggestions?: boolean) {
      syncScriptAuto(script)
      const view = script.view(focus)
      const versions = [...runs.values()].reverse().flatMap(entry =>
        entry.archived && entry.script === script && entry.view.chainRunId && samePosition(entry.view.position, view.focus)
          ? [{ runId: entry.view.id, chainRunId: entry.view.chainRunId, revision: entry.quote.step.expectedRevision }] : [])
      const entry = latest(script, view.focus)
      const last = entry?.view
      const state = last?.state
      const stoppedRun: import('./types.ts').ScriptView['stoppedRun'] = last && (state === 'failed' || state === 'cancelled' || state === 'interrupted' || state === 'unknown')
        ? { runId: last.id, state, ...(last.reason && { reason: last.reason }) } : undefined
      const history = [...runs.values()].flatMap(({ script: owner, view: run, quote, episodeKey }) => {
        if (owner !== script || !run.chainRunId || !['awaiting_checkpoint', 'adopted', 'rejected'].includes(run.state)) return []
        const { candidate, authorRequest, stageId, stepId } = quote.step
        const prior = candidate && runs.get(candidate.runId)?.view.chainRunId
        const base = prior
          ? { chainRunId: prior, ...(authorRequest?.trim() && candidate.text !== undefined && { text: candidate.text }) }
          : quote.target.kind === 'save' ? { documentId: quote.target.documentId, version: quote.target.expectedVersion } : undefined
        return [{ chainRunId: run.chainRunId, stageId, stepId, episodeKey, ...(base && { base }) }]
      })
      const active = script.active
      const review = suggestions && active?.notes?.syncDrafts && active.view.state === 'awaiting_checkpoint'
        && samePosition(active.view.position, view.focus) && reviewDraft(active.quote.target, active.view.chainRunId, script.docs, chains)
      return { ...view, ...(review && { suggestions: review.changes }), ...(stoppedRun && view.referenceKey && entry?.notes?.referenceKey && { referencesConfirmed: entry.notes.referenceKey === view.referenceKey }),
        ...(history.length && { writingHistory: history }), ...(versions.length && { candidateVersions: versions }), ...(stoppedRun && { stoppedRun }) }
    },
    estimate: (script: ScriptState, step: Step) => structuredClone(estimate(script, step).quote),
    estimateAuto,
    startAuto,
    stopAuto,
    reconcileAuto,
    syncPaused,
    cancelAuto,
    start, reconcile, decide,
  }
}
