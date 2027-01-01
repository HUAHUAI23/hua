/** 持久化的单步写作报价冻结与幂等启动服务：先在 SQLite 占位再派发 screenplay 链。 */
import { isDeepStrictEqual } from 'node:util'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  ChainError, splitWrittenText, type ChainOutcome, type ChainPreviewEvent, type ChainRun, type Chains, type ChainSettledEvent, type DocumentReceipt, type PlaybookChains, type WrittenOpening,
} from '@hua/chains'
import { writingSessionId } from './types.ts'
import { writingReason } from '@hua/chains/types'
import type { DocumentScope } from '@hua/documents'
import type { TaskInitiator } from '@hua/contracts'
import { uuidv7 } from '@hua/ids'
import { createPlaybookCatalogCore, type PlaybookCatalogOptions } from './catalog.ts'
import { checkAutoDispatch, planAutoWrite, progressKeys, type AutoWriteStamp, type PlannedAutoWrite } from './auto-write-plan.ts'
import type { PlaybookRunEvent, Playbooks } from './contract.ts'
import { PlaybookError, type PlaybookErrorCode } from './errors.ts'
import type { CandidateNotes } from './author-edits.ts'
import { acceptDraft, reviewDraft } from './review-draft.ts'
import { sameBasis } from './history.ts'
import { LiveWritings } from './live-writing.ts'
import { locate } from './positions.ts'
import { canonicalDigest, checkRunIds, isActiveRunState, mapRunError, quoteStep, runIdempotencyKey, samePosition, type PreparedStepQuote } from './step-request.ts'
import {
  findActiveAutoWrite, findAutoWriteById, findAutoWriteByRequest, insertAutoWrite, runningAutoWriteIds, toAutoWriteView, updateAutoWrite,
  type StoredAutoWrite,
} from './stored-auto-writes.ts'
import {
  adoptedRevisions, candidateVersions, pendingSync, findActiveRun, findRunById, findRunByRequest, insertQueuedRun, recoveryIds, runLocation, savePartialText, toRunView, unfinishedRun, updateRunState, writingHistory,
  type RunRuntimeMeta, type StoredScriptRun,
} from './stored-runs.ts'
import type {
  DraftDecision, AutoWriteId, AutoWritePauseReason, AutoWriteQuote, AutoWriteView,
  Position, Quote, QuoteId, RequestId, RunId, RunState, RunView, ScriptId, Step, StepDefinition,
} from './types.ts'

const MAX_CACHED_QUOTES = 512
const MAX_CACHED_META = 1024

/** Host 为单步写作运行服务注入数据库、DOC、CHN、审批与运行通知。 */
export interface PlaybookRunnerOptions extends PlaybookCatalogOptions {
  /** 只用于构造写作请求的知识库清单与常用资料。 */
  readonly knowledge?: (id: ScriptId) => string
  /** CHN 报价、取消与只读运行核对入口。 */
  readonly chains: Pick<Chains, 'get' | 'outcome' | 'findByKey' | 'cancel'> & {
    estimate(...args: [...Parameters<Chains['estimate']>, model?: StepDefinition['model']]): ReturnType<Chains['estimate']>
  }
  /** 绑定 PLY 运行的派发与唯一应用入口。 */
  readonly playbookChains: Pick<PlaybookChains, 'apply'> & {
    run(...args: [
      ...Parameters<PlaybookChains['run']>, model: StepDefinition['model'], preview: (event: ChainPreviewEvent) => void, origin: TaskInitiator | undefined, scriptId: ScriptId,
    ]): ChainRun
  }
  /** 按方法快照解析实际路由，并将同一选择绑定到报价服务。 */
  readonly resolveRoute?: (scriptId: ScriptId, model: StepDefinition['model']) => NonNullable<Quote['route']>
  /** Host 对当前冻结报价的审批结果。 */
  readonly approved: (quote: Quote) => boolean
  /** Host 对当前分集连写冻结报价的审批结果，省略时回退检查首步报价。 */
  readonly approvedAutoWrite?: (quote: AutoWriteQuote) => boolean
  /** 冻结每一步的会话和价格，工作台切换会话后需重新报价。 */
  readonly autoWriteStamp?: AutoWriteStamp
  /** 用发起连写的会话执行同步估价。 */
  readonly withAutoOrigin?: <T>(origin: TaskInitiator, fn: () => T) => T
  /** 连写推进下一步前刷新动态模型能力。 */
  readonly beforeAutoWriteStep?: (scope: DocumentScope, step: Step, origin: TaskInitiator) => Promise<void> | void
  /** 连写推进下一步前核对会话剩余预算。 */
  readonly checkAutoWriteBudget?: (scope: DocumentScope, quote: Quote, origin: TaskInitiator) => void
  /** 连写进入暂停、完成或取消状态后的观察器。 */
  readonly onAutoWriteSettled?: (
    view: AutoWriteView & { readonly terminal?: 'completed' | 'cancelled' },
    origin: TaskInitiator,
  ) => void
  /** Host 从当前调用者解析的发起人。 */
  readonly origin: (scriptId: ScriptId) => TaskInitiator
  /** CHN job 的 Host 所有者。 */
  readonly owner?: Parameters<PlaybookChains['run']>[2]
  /** 仅由独占冷启动的 Host 在 CHN 完成恢复后启用，普通连接不抢占正在派发的运行。 */
  readonly recoverOnStart?: boolean
  /** 已提交运行状态变更后的观察器。 */
  readonly onRun?: (event: PlaybookRunEvent) => void
}

function isStopped(state: RunState): boolean {
  return state === 'failed' || state === 'cancelled' || state === 'interrupted'
}

/** 持久化的目录、检查点与单步估价/启动服务接口。 */
export type PlaybookRunner = Playbooks

/**
 * 构建带 SQLite 持久化单步运行能力的工作台服务。
 * @param options - 绑定数据库、文档服务、单链估价/派发入口、权限和审批检查。
 * @returns 具备报价冻结、幂等运行、候选核对与采纳决策的 Host 服务。
 */
export function createPlaybookRunner(options: PlaybookRunnerOptions): PlaybookRunner {
  const { database } = options
  const quotes = new Map<QuoteId, Quote>()
  const autoQuotes = new Map<QuoteId, AutoWriteQuote>()
  const runMeta = new Map<RunId, RunRuntimeMeta>()
  const dispatching = new Set<RunId>()
  const applying = new Set<RunId>()
  const permissions = new Map<AutoWriteId, PlannedAutoWrite['grants']>()
  const drivingAutoWrites = new Set<ScriptId>()
  const pendingAutoDrives = new Set<ScriptId>()
  const lifecycle = new AbortController()
  const isDisposed = () => lifecycle.signal.aborted
  const live = new LiveWritings((id, text) => {
    try {
      storage(() => { database.transaction(db => { savePartialText(db, id, text) }) })
    } catch (cause) {
      options.logger?.warn('Playbook partial text save failed', { runId: id, code: mapRunError(cause).code })
    }
  })

  options.ctx.effect(() => () => {
    lifecycle.abort()
    live.dispose()
  }, 'playbook live writing')

  function stoppedMeta(id: RunId, chainId: StoredScriptRun['chainRunId']) {
    const cached = runMeta.get(id)
    if (cached?.reason || !chainId) return cached
    try {
      const outcome = options.chains.outcome(chainId)
      if (outcome && 'errorCode' in outcome) {
        const meta = { ...cached, chainErrorCode: outcome.errorCode, reason: writingReason(outcome.errorCode, outcome.diagnostics) }
        rememberMeta(id, meta)
        return meta
      }
    } catch (cause) {
      options.logger?.warn('无法读取写作诊断', { runId: id, code: mapRunError(cause).code })
    }
    return cached
  }

  function autoView(stored: StoredAutoWrite, keys: readonly number[]) {
    const view = toAutoWriteView(stored, keys)
    if (stored.state !== 'paused' || !stored.currentRunId
      || (stored.pauseReason !== 'failed' && stored.pauseReason !== 'interrupted' && stored.pauseReason !== 'outcome_unknown')) return view
    const id = stored.currentRunId
    let reason = runMeta.get(id)?.reason
    if (!reason) {
      const run = storage(() => database.read(db => findRunById(db, id)))
      if (run) reason = stoppedMeta(id, run.chainRunId)?.reason
    }
    const fallback = stored.pauseReason === 'outcome_unknown' ? 'HUA_CHAIN_OUTCOME_UNKNOWN'
      : stored.pauseReason === 'interrupted' ? 'HUA_CHAIN_INTERRUPTED' : undefined
    return { ...view, reason: reason ?? writingReason(view.chainErrorCode ?? fallback) }
  }

  function runView(run: StoredScriptRun, meta = runMeta.get(run.id)): RunView {
    if (run.state === 'failed' || run.state === 'unknown' || run.state === 'interrupted') meta = stoppedMeta(run.id, run.chainRunId) ?? meta
    const progress = live.progress(run)
    const view = { ...toRunView(run, meta), ...(progress && { progress }) }
    // SQLite 保留写入未决标记。只有本次采纳尚未返回时才向调用方显示 applying。
    if (run.state === 'applying' && !applying.has(run.id)) {
      return { ...view, state: 'unknown', errorCode: 'HUA_PLY_OUTCOME_UNKNOWN' }
    }
    return view
  }

  function rememberQuote(quote: Quote): void {
    quotes.delete(quote.id)
    quotes.set(quote.id, quote)
    while (quotes.size > MAX_CACHED_QUOTES) {
      const oldest = quotes.keys().next().value
      if (oldest === undefined) break
      quotes.delete(oldest)
    }
  }

  function rememberAutoQuote(quote: AutoWriteQuote): void {
    autoQuotes.delete(quote.id)
    autoQuotes.set(quote.id, quote)
    while (autoQuotes.size > MAX_CACHED_QUOTES) {
      const oldest = autoQuotes.keys().next().value
      if (oldest === undefined) break
      autoQuotes.delete(oldest)
    }
  }

  function rememberMeta(id: RunId, meta: RunRuntimeMeta): void {
    runMeta.delete(id)
    runMeta.set(id, meta)
    while (runMeta.size > MAX_CACHED_META) {
      const oldest = runMeta.keys().next().value
      if (oldest === undefined) break
      runMeta.delete(oldest)
    }
  }

  const { catalog, storage, notify, script, scriptMeta, syncPaused } = createPlaybookCatalogCore(options, (db, work) => {
    work.pendingSync = pendingSync(db, work.id)
    const active = findActiveRun(db, work.id)
    if (active) {
      const origin = active.autoOrigin
      if (active.state === 'applying' && origin) work.characterOrigin = () => origin
      work.active = {
        view: runView(active),
        ...(active.authorRequest && { request: active.authorRequest }),
        ...(active.notes && { notes: active.notes }),
        quote: { materials: active.materials, target: active.target },
      }
    }
    const auto = findActiveAutoWrite(db, work.id)
    if (auto) {
      const { terminal: _terminal, ...view } = autoView(auto, work.episodeKeys)
      work.autoWrite = view
    }
  })

  function emitRun(stored: StoredScriptRun): void {
    if (stored.state !== 'queued' && stored.state !== 'running') live.close(stored)
    const event: PlaybookRunEvent = {
      scriptId: stored.scriptId,
      runId: stored.id,
      position: stored.position,
      state: stored.state,
      ...(stored.chainRunId ? { chainRunId: stored.chainRunId } : {}),
      ...(stored.errorCode ? { errorCode: stored.errorCode } : {}),
    }
    options.ctx.emit('hua/playbooks/run', structuredClone(event))
    try {
      options.onRun?.(structuredClone(event))
    } catch (error) {
      options.logger?.warn('Playbook run listener failed after commit', { error })
    }
  }

  function authorRequestHash(step: Step) {
    if (step.syncDrafts !== undefined || step.referenceKey !== undefined || step.fromScratch !== undefined) return canonicalDigest(step)
    if (step.retryFrom !== undefined) return canonicalDigest({ retryFrom: step.retryFrom })
    if (step.continueFrom !== undefined) return canonicalDigest([step.candidate ?? null, step.authorRequest ?? null, step.continueFrom])
    if (step.candidate) return canonicalDigest([step.candidate, step.authorRequest ?? null])
    return step.authorRequest === undefined ? null : canonicalDigest(step.authorRequest)
  }

  function matchesRequest(prior: StoredScriptRun, step: Step, quoteId: QuoteId): boolean {
    if (prior.quoteId !== quoteId || !samePosition(prior.position, step)) return false
    if (!Number.isSafeInteger(step.expectedRevision) || step.expectedRevision < 1) return false
    if (prior.expectedRevision !== step.expectedRevision || prior.authorRequestHash !== authorRequestHash(step)) return false
    const knownStep = runMeta.get(prior.id)?.step ?? quotes.get(quoteId)?.step
    if (knownStep) return isDeepStrictEqual(knownStep, step)
    return true
  }

  /** 接着写时保留的开头，以及写出它的各轮要求。 */
  function readOpening(stopped: StoredScriptRun, step: Step): WrittenOpening {
    if (!isStopped(stopped.state)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    const opening = splitWrittenText(stopped.partialText ?? '')
    if (!opening) throw new PlaybookError('HUA_PLY_MISSING_INPUT', { positions: [{ stageId: step.stageId, stepId: step.stepId, episode: step.episode }] })
    const request = stopped.authorRequest?.trim()
    return { ...opening, requests: [...stopped.notes?.previousRequests ?? [], ...(request ? [request] : [])] }
  }

  // 只修改本次报价装载的副本，作品的创作要求和故事资料保持原样。
  function includeKnowledge(work: ReturnType<typeof script>) {
    const text = options.knowledge?.(work.id)
    if (text) work.creativeNotes = [work.creativeNotes, text].filter(Boolean).join('\n\n')
  }

  function prepareStep(step: Step, allowRunningAutoWrite = false) {
    const { work, opening, stopped } = storage(() => database.read(db => {
      const loaded = script(db, step.scriptId)
      if (allowRunningAutoWrite) loaded.autoWrite = null
      loaded.adopted = adoptedRevisions(db, loaded.id)
      const sourceId = step.continueFrom ?? step.retryFrom
      if (sourceId === undefined) return { work: loaded }
      const location = runLocation(loaded.episodeKeys, step)
      const stopped = findRunById(db, sourceId)
      if (!stopped || stopped.scriptId !== loaded.id || stopped.episodeKey !== location.episodeKey
        || stopped.position.stageId !== location.stageId || stopped.position.stepId !== location.stepId
        || unfinishedRun(db, loaded.id, location)?.runId !== stopped.id) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      if (step.retryFrom !== undefined) return { work: loaded, stopped }
      return { work: loaded, stopped, opening: readOpening(stopped, step) }
    }))
    includeKnowledge(work)
    const route = options.resolveRoute?.(work.id, locate(work.slots, step).definition.model)
    const model = route?.mode === 'step' ? { provider: route.provider, model: route.model } : undefined
    return quoteStep(work, step, { estimate: request => options.chains.estimate(request, writingSessionId(work.id), model), outcome: id => options.chains.outcome(id) }, route, opening, stopped)
  }

  function markState(
    id: RunId,
    patch: Parameters<typeof updateRunState>[2],
  ): StoredScriptRun {
    return storage(() => database.transaction(db => {
      const run = findRunById(db, id)
      const partialText = patch.state === 'awaiting_checkpoint' ? null : run && live.text(run)
      const result = updateRunState(db, id, { ...patch, ...(partialText !== undefined && { partialText }) })
      if (result.state === 'rejected') syncPaused(db, script(db, result.scriptId))
      if (result.restoreRunId && ['failed', 'cancelled', 'interrupted'].includes(result.state)) {
        updateRunState(db, result.restoreRunId, {
          fromStates: ['rejected'], state: 'awaiting_checkpoint', archivedCandidate: false, now: patch.now,
        })
      }
      return result
    }))
  }

  function authorizedRun(id: RunId) {
    return storage(() => database.read(db => {
      const run = findRunById(db, id)
      if (!run) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      const { scope } = scriptMeta(db, run.scriptId)
      return { run, scope }
    }))
  }

  function updateRun(
    run: StoredScriptRun,
    state: RunState,
    fields: { readonly review?: CandidateNotes['review']; readonly chainRunId?: StoredScriptRun['chainRunId']; readonly errorCode?: PlaybookErrorCode | null } = {},
  ): StoredScriptRun {
    if (run.state === state
      && (fields.chainRunId === undefined || fields.chainRunId === run.chainRunId)
      && (fields.errorCode === undefined || fields.errorCode === run.errorCode)) return run
    const updated = markState(run.id, {
      fromStates: [run.state], state, ...fields, now: Date.now(),
    })
    emitRun(updated)
    return updated
  }

  function uncertain(run: StoredScriptRun, chainRunId: StoredScriptRun['chainRunId'] = run.chainRunId): StoredScriptRun {
    // applying 是重启后区分写入未决与生成未决的持久标记。
    if (run.state === 'applying') return run
    return updateRun(run, 'unknown', { chainRunId, errorCode: 'HUA_PLY_OUTCOME_UNKNOWN' })
  }

  function commitReceipt(run: StoredScriptRun, obtain: (pending: StoredScriptRun) => DocumentReceipt, review?: CandidateNotes['review']): void {
    applying.add(run.id)
    let unresolved = false
    try {
      const pending = run.state === 'applying' ? run
        : updateRun(run, 'applying', { review, chainRunId: run.chainRunId, errorCode: null })
      const receipt = obtain(pending)
      try {
        catalog.commitAdoption({ scriptId: run.scriptId, expectedRevision: run.expectedRevision }, run.id, receipt)
      } catch (cause) {
        throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId: run.id }, { cause })
      }
    } catch (cause) {
      unresolved = cause instanceof PlaybookError && cause.code === 'HUA_PLY_OUTCOME_UNKNOWN'
      throw cause
    } finally {
      applying.delete(run.id)
      if (unresolved && run.state !== 'applying') {
        emitRun({ ...run, state: 'unknown', errorCode: 'HUA_PLY_OUTCOME_UNKNOWN' })
      }
    }
  }

  function matchesDocument(chain: ChainRun, receipt: DocumentReceipt, run: StoredScriptRun, content: string): boolean {
    if (receipt.runId !== chain.id) return false
    const { target } = run
    if (target.kind === 'create' ? receipt.version !== 1
      : receipt.documentId !== target.documentId || receipt.version !== target.expectedVersion + 1) return false
    try {
      const drafts = options.documents.list(chain.scope, { kind: 'script' })
      if (!drafts.some(doc => doc.id === receipt.documentId)) return false
      const draft = options.documents.read(receipt.documentId, { version: receipt.version })
      const matches = run.notes?.review ? canonicalDigest(draft.content) === run.notes.review.digest : draft.content === content
      return matches && sameBasis(draft.basisRefs, run.materials)
    } catch (cause) {
      options.logger?.warn('Playbook receipt lookup failed', { runId: run.id, code: mapRunError(cause).code })
      return false
    }
  }

  type Trigger = 'manual' | 'cancel' | 'startup' | Pick<ChainSettledEvent, 'scope' | 'runId'>

  function reconcile(runId: RunId, trigger: Trigger = 'manual'): RunView {
    const cancelling = trigger === 'cancel' ? storage(() => database.read(db => {
      const run = findRunById(db, runId)
      if (!run || run.state !== 'running') return undefined
      const auto = findActiveAutoWrite(db, run.scriptId)
      return auto?.state === 'running' && auto.currentRunId === runId ? auto.id : undefined
    })) : undefined
    let result: RunView
    try {
      result = reconcileCore(runId, trigger)
    } catch (cause) {
      if (trigger !== 'startup') settleAutoFailure(runId, cause)
      throw cause
    }
    if (trigger === 'cancel' && result.state === 'cancelled') {
      if (cancelling) finishCancellation(result.scriptId, runId, cancelling)
    } else if (trigger !== 'startup' && (!isActiveRunState(result.state)
      || result.state === 'awaiting_checkpoint' || result.state === 'unknown')) {
      scheduleAutoWrite(result.scriptId)
    }
    return result
  }

  function settleAutoFailure(runId: RunId, cause: unknown): void {
    const run = storage(() => database.read(db => findRunById(db, runId)))
    if (!run) return
    const auto = storage(() => database.read(db => findActiveAutoWrite(db, run.scriptId)))
    if (!auto || auto.currentRunId !== runId || auto.state !== 'running') return
    const error = mapRunError(cause)
    const unresolved = run.state === 'applying' || run.state === 'unknown' || error.code === 'HUA_PLY_OUTCOME_UNKNOWN'
    let reason: AutoWritePauseReason = 'failed'
    if (unresolved) reason = 'outcome_unknown'
    else if (run.state === 'awaiting_checkpoint') reason = 'checkpoint'
    else if (error.code === 'HUA_PLY_BUDGET_EXCEEDED' || error.code === 'HUA_PLY_BUDGET_UNAVAILABLE') reason = 'budget_exceeded'
    else if (error.code === 'HUA_PLY_MISSING_INPUT' || error.code === 'HUA_PLY_STALE_INPUT') reason = 'missing_input'
    pauseStoredAutoWrite(run.scriptId, auto.id, reason, run.position, {
      currentRunId: runId,
      errorCode: unresolved ? 'HUA_PLY_OUTCOME_UNKNOWN' : error.code,
      chainErrorCode: cause instanceof ChainError ? cause.code : null,
    })
  }

  function reconcileCore(runId: RunId, trigger: Trigger = 'manual'): RunView {
    const cancel = trigger === 'cancel'
    const { run, scope } = authorizedRun(runId)
    if (!isActiveRunState(run.state)) return runView(run)
    if (cancel && run.state === 'awaiting_checkpoint') return runView(run)
    if (cancel && (run.state === 'applying' || run.state === 'unknown' || run.state === 'queued')) {
      throw new PlaybookError('HUA_PLY_BUSY', { runId })
    }
    // 同步通知重入时由外层派发或采纳流程推进状态。重启后按幂等键或回执核对。
    if ((run.state === 'queued' && dispatching.has(run.id))
      || (run.state === 'applying' && applying.has(run.id))) return runView(run)
    let chain: ChainRun | undefined
    try {
      chain = run.chainRunId
        ? options.chains.get(run.chainRunId)
        : options.chains.findByKey(scope, runIdempotencyKey(run.id))
    } catch (cause) {
      const missingChain = run.chainRunId && cause instanceof ChainError && cause.code === 'HUA_CHAIN_RUN_NOT_FOUND'
      const error = mapRunError(cause)
      if (error.code === 'HUA_PLY_NOT_FOUND' && !missingChain) throw error
      if (run.state === 'queued' && trigger !== 'startup') return runView(run)
      return runView(uncertain(run))
    }
    if (typeof trigger === 'object' && chain?.id !== trigger.runId) return runView(run)
    if (!chain) {
      if (run.state === 'queued' && !run.chainRunId) {
        if (trigger !== 'startup') return runView(run)
        if (!run.dispatchStarted) return runView(updateRun(run, 'interrupted', { errorCode: 'HUA_PLY_CHAIN_FAILED' }))
      }
      return runView(uncertain(run))
    }
    if (chain.application !== 'playbook' || chain.chain !== 'screenplay'
      || (run.chainRunId && chain.id !== run.chainRunId)
      || chain.scope.kind !== scope.kind || chain.scope.id !== scope.id) {
      return runView(uncertain(run))
    }
    rememberMeta(run.id, { ...runMeta.get(run.id), jobId: chain.jobId })
    if (cancel && chain.status === 'running') {
      try {
        options.chains.cancel(chain.id)
      } catch (cause) {
        if (cause instanceof ChainError && cause.code === 'HUA_CHAIN_FORBIDDEN') throw mapRunError(cause)
        const current = authorizedRun(runId).run
        return runView(current.state === 'running' ? uncertain(current, chain.id) : current)
      }
      // CHN 可能已在同步终态通知中推进了本地运行。
      return reconcileCore(runId)
    }
    let outcome: ChainOutcome | undefined
    try {
      outcome = options.chains.outcome(chain.id)
    } catch (cause) {
      if (cause instanceof ChainError && cause.code === 'HUA_CHAIN_FORBIDDEN') throw mapRunError(cause)
      return runView(uncertain(run, chain.id))
    }
    if (!outcome) {
      if (chain.status === 'running' && run.state !== 'applying') {
        const running = run.state === 'running' && run.chainRunId === chain.id
          ? run : updateRun(run, 'running', { chainRunId: chain.id, errorCode: null })
        return runView(running)
      }
      return runView(uncertain(run, chain.id))
    }
    if (outcome.runId !== chain.id || (chain.status !== 'running' && outcome.status !== chain.status)
      || (outcome.status !== 'succeeded' && outcome.receipts.length)) return runView(uncertain(run, chain.id))
    const step = runMeta.get(run.id)?.step
    const meta = {
      ...(step && { step }), jobId: chain.jobId, usage: outcome.usage,
      ...('errorCode' in outcome ? { chainErrorCode: outcome.errorCode, reason: writingReason(outcome.errorCode, outcome.diagnostics) } : {}),
    }
    rememberMeta(run.id, meta)
    // CHN 只列出已应用的回执。生成终态和空回执都不能排除正在进行的 DOC 写入。
    if (run.state === 'applying' && (outcome.status !== 'succeeded' || outcome.receipts.length === 0)) {
      return runView(run, meta)
    }
    switch (outcome.status) {
      case 'cancelled':
        return runView(updateRun(run, 'cancelled', { chainRunId: chain.id, errorCode: null }), meta)
      case 'failed':
      case 'interrupted':
        return runView(updateRun(run, outcome.status, {
          chainRunId: chain.id, errorCode: 'HUA_PLY_CHAIN_FAILED',
        }), meta)
      case 'unknown':
        return runView(uncertain(run, chain.id), meta)
      case 'succeeded':
        break
    }
    if (outcome.candidate.chain !== 'screenplay' || !outcome.candidate.content.trim()
      || !sameBasis(outcome.candidate.basisRefs, run.materials)) {
      if (outcome.receipts.length) return runView(uncertain(run, chain.id), meta)
      return runView(updateRun(run, 'failed', { chainRunId: chain.id, errorCode: 'HUA_PLY_CHAIN_FAILED' }), {
        ...meta, chainErrorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      })
    }
    const [receipt] = outcome.receipts
    if (receipt) {
      if (outcome.receipts.length !== 1 || receipt.kind !== 'document'
        || !matchesDocument(chain, receipt, run, outcome.candidate.content)) {
        return runView(uncertain(run, chain.id), meta)
      }
      try {
        commitReceipt({ ...run, chainRunId: chain.id }, () => receipt)
      } catch (cause) {
        const error = mapRunError(cause)
        if (error.code === 'HUA_PLY_STORAGE_FAILED' || error.code === 'HUA_PLY_OUTCOME_UNKNOWN') {
          throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId }, { cause })
        }
        throw error
      }
      return runView(authorizedRun(run.id).run, meta)
    }
    if (!cancel && run.state === 'running' && run.autoOrigin && !outcome.diagnostics.length) {
      adopt(run, chain.id, run.autoOrigin)
      return runView(authorizedRun(run.id).run, meta)
    }
    const awaiting = run.state === 'awaiting_checkpoint' && run.chainRunId === chain.id
      ? run : updateRun(run, 'awaiting_checkpoint', { chainRunId: chain.id, errorCode: null })
    return runView(awaiting, meta)
  }

  function checkCandidate(run: StoredScriptRun, expectedRevision: number, adopt: boolean): void {
    const work = storage(() => database.read(db => script(db, run.scriptId)))
    if (work.revision !== expectedRevision || run.expectedRevision !== expectedRevision) {
      throw new PlaybookError('HUA_PLY_REVISION_CONFLICT', { scriptId: work.id, revision: work.revision })
    }
    const active = work.active?.view
    if (active?.id !== run.id || active.state !== run.state || active.chainRunId !== run.chainRunId) {
      throw new PlaybookError('HUA_PLY_BUSY', { scriptId: work.id, runId: active?.id ?? run.id })
    }
    if (adopt) work.checkQuote(locate(work.slots, run.position), run)
  }

  function decide(edit: Parameters<Playbooks['decide']>[0], runId: RunId, action: DraftDecision) {
    const { run } = authorizedRun(runId)
    if (run.scriptId !== edit.scriptId) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    if (typeof action === 'object' && 'restore' in action) {
      const restored = storage(() => database.transaction(db => {
        const work = script(db, edit.scriptId)
        const prior = findRunById(db, action.restore)
        if (work.revision !== edit.expectedRevision || !prior || prior.scriptId !== work.id
          || prior.expectedRevision !== work.revision || !samePosition(prior.position, run.position)
          || !prior.archivedCandidate || work.active?.view.id !== runId || work.active.view.state !== 'awaiting_checkpoint') {
          throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
        }
        const now = Date.now()
        updateRunState(db, runId, { fromStates: ['awaiting_checkpoint'], state: 'rejected', archivedCandidate: true, now })
        return updateRunState(db, prior.id, { fromStates: ['rejected'], state: 'awaiting_checkpoint', archivedCandidate: false, now })
      }))
      emitRun(restored)
      return catalog.read(run.scriptId, run.position)
    }
    const accepted = typeof action === 'object' ? action.acceptChanges : undefined
    if (run.state === 'adopted' || run.state === 'rejected') {
      if (run.archivedCandidate || run.state !== (action === 'reject' ? 'rejected' : 'adopted')
        || !isDeepStrictEqual(run.notes?.review?.accepted, accepted)) {
        throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
      }
      return catalog.read(run.scriptId, run.position)
    }
    if (run.state !== 'awaiting_checkpoint' || !run.chainRunId) {
      throw new PlaybookError('HUA_PLY_BUSY', { runId })
    }
    checkCandidate(run, edit.expectedRevision, action !== 'reject')
    if (action === 'reject') {
      updateRun(run, 'rejected')
      return catalog.read(run.scriptId, run.position)
    }
    if (typeof action === 'object' && (!run.notes?.syncDrafts || !accepted)) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
    adopt(run, run.chainRunId, options.origin(run.scriptId), accepted)
    return catalog.read(run.scriptId, run.position)
  }

  function adopt(run: StoredScriptRun, chainRunId: ChainRun['id'], origin: TaskInitiator, accepted?: readonly number[]) {
    const { id: runId } = run
    const content = accepted && acceptDraft(reviewDraft(run.target, chainRunId, options.documents, options.chains), accepted)
    const review = content ? { accepted, digest: canonicalDigest(content) } : undefined
    commitReceipt({ ...run, chainRunId }, pending => {
      let applyStarted = false
      try {
        // 同步通知可能改变访问权限或 CHN 看不到的间接依据。
        checkCandidate(pending, run.expectedRevision, true)
        applyStarted = true
        return content === undefined ? options.playbookChains.apply(run.id, chainRunId, origin)
          : options.playbookChains.apply(run.id, chainRunId, origin, content)
      } catch (cause) {
        const error = mapRunError(cause)
        if (applyStarted && (error.code === 'HUA_PLY_STORAGE_FAILED' || error.code === 'HUA_PLY_OUTCOME_UNKNOWN')) {
          throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId }, { cause })
        }
        try {
          updateRun(pending, 'awaiting_checkpoint', { errorCode: error.code })
        } catch (storageCause) {
          throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId }, { cause: storageCause })
        }
        throw error
      }
    }, review)
  }

  function emitAutoWriteChanged(scriptId: ScriptId): void {
    try {
      const meta = storage(() => database.read(db => {
        const loaded = script(db, scriptId)
        return { scope: loaded.method.scope, methodId: loaded.method.id }
      }))
      notify({ ...meta, scriptId })
    } catch (cause) {
      options.logger?.warn('Auto-write change notification failed', { scriptId, code: mapRunError(cause).code })
    }
  }

  function notifyAutoWriteSettled(stored: StoredAutoWrite, episodeKeys: readonly number[]): void {
    permissions.delete(stored.id)
    try {
      options.onAutoWriteSettled?.(autoView(stored, episodeKeys), stored.origin)
    } catch (error) {
      options.logger?.warn('Auto-write settled listener failed', { error })
    }
  }

  function finishCancellation(scriptId: ScriptId, runId: RunId | null, autoId: AutoWriteId): void {
    const settled = storage(() => database.transaction(db => {
      const auto = findActiveAutoWrite(db, scriptId)
      if (!auto || auto.id !== autoId || auto.currentRunId !== runId) return undefined
      const work = script(db, scriptId)
      const updated = updateAutoWrite(db, auto.id, {
        fromStates: [auto.state],
        state: 'cancelled',
        currentRunId: null,
        now: Date.now(),
      })
      return { updated, keys: work.episodeKeys }
    }))
    if (!settled) return
    emitAutoWriteChanged(scriptId)
    notifyAutoWriteSettled(settled.updated, settled.keys)
  }

  function toPosition(value: Position): Position {
    return { stageId: value.stageId, stepId: value.stepId, episode: value.episode }
  }

  function dispatchPreparedRun(
    queued: StoredScriptRun,
    scope: DocumentScope,
    prepared: PreparedStepQuote,
    initiator: TaskInitiator,
    autoId?: AutoWriteId,
  ): RunView {
    const { quote, request } = prepared
    const step = quote.step
    rememberMeta(queued.id, { step })
    live.open(queued, request.intent.step?.written?.text ?? '')
    let chain: ChainRun
    dispatching.add(queued.id)
    try {
      emitRun(queued)
      if (autoId) {
        const remaining = permissions.get(autoId) ?? []
        const check = () => {
          const work = storage(() => database.read(db => script(db, step.scriptId)))
          const route = options.resolveRoute?.(step.scriptId, prepared.slot.definition.model)
          if (!isDeepStrictEqual(route, quote.route)) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
          checkAutoDispatch(work, remaining, quote, options.autoWriteStamp)
          options.checkAutoWriteBudget?.(scope, quote, initiator)
        }
        if (options.withAutoOrigin) options.withAutoOrigin(initiator, check)
        else check()
        permissions.set(autoId, remaining.slice(1))
      }
      storage(() => {
        database.transaction(db => {
          const work = script(db, step.scriptId)
          if (work.active?.view.id !== queued.id || work.active.view.state !== 'queued'
            || (autoId && (work.autoWrite?.id !== autoId || work.autoWrite.currentRunId !== queued.id || work.autoWrite.state !== 'running'))) {
            throw new PlaybookError('HUA_PLY_BUSY', { scriptId: step.scriptId, runId: queued.id })
          }
          work.checkQuote(locate(work.slots, step), quote)
          const result = db.run(`UPDATE script_runs SET dispatch_started=1
            WHERE id=? AND state='queued' AND dispatch_started=0`, [queued.id])
          if (result.changes !== 1) throw new PlaybookError('HUA_PLY_BUSY', { runId: queued.id })
        })
      })
      chain = options.playbookChains.run(
        queued.id,
        { ...request, idempotencyKey: runIdempotencyKey(queued.id) },
        options.owner,
        quote.route?.mode === 'step' ? { provider: quote.route.provider, model: quote.route.model } : undefined,
        event => { live.push(queued, event) },
        autoId ? initiator : undefined,
        step.scriptId,
      )
    } catch (cause) {
      const error = mapRunError(cause)
      const chainErrorCode = cause instanceof ChainError ? cause.code : undefined
      if (error.code === 'HUA_PLY_OUTCOME_UNKNOWN') {
        let unknown: StoredScriptRun
        try {
          unknown = markState(queued.id, {
            fromStates: ['queued'],
            state: 'unknown',
            errorCode: 'HUA_PLY_OUTCOME_UNKNOWN',
            now: Date.now(),
          })
        } catch (storageCause) {
          throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { scriptId: step.scriptId, runId: queued.id }, { cause: storageCause })
        }
        rememberMeta(queued.id, { step, ...(chainErrorCode ? { chainErrorCode } : {}) })
        emitRun(unknown)
        return runView(unknown)
      }
      const failed = markState(queued.id, {
        fromStates: ['queued'],
        state: 'failed',
        errorCode: error.code,
        now: Date.now(),
      })
      rememberMeta(queued.id, { step, ...(chainErrorCode ? { chainErrorCode } : {}) })
      emitRun(failed)
      throw error
    } finally {
      dispatching.delete(queued.id)
    }

    const validChain = chain.application === 'playbook'
      && chain.chain === 'screenplay'
      && chain.scope.kind === scope.kind
      && chain.scope.id === scope.id

    if (!validChain) {
      const unknown = markState(queued.id, {
        fromStates: ['queued'],
        state: 'unknown',
        errorCode: 'HUA_PLY_OUTCOME_UNKNOWN',
        now: Date.now(),
      })
      emitRun(unknown)
      return runView(unknown)
    }

    const nextState: RunState = chain.status === 'running' || chain.status === 'succeeded'
      ? 'running'
      : chain.status
    const nextErrorCode: PlaybookErrorCode | null = nextState === 'unknown'
      ? 'HUA_PLY_OUTCOME_UNKNOWN'
      : nextState === 'failed' || nextState === 'interrupted'
        ? 'HUA_PLY_CHAIN_FAILED'
        : null

    let persisted: StoredScriptRun
    try {
      persisted = markState(queued.id, {
        fromStates: ['queued'],
        state: nextState,
        chainRunId: chain.id,
        ...(initiator.author === 'agent' && chain.status === 'running' && chain.jobId
          && { pendingAgentSession: initiator.sessionId }),
        errorCode: nextErrorCode,
        now: Date.now(),
      })
    } catch (cause) {
      throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { scriptId: step.scriptId, runId: queued.id }, { cause })
    }
    rememberMeta(queued.id, { step, jobId: chain.jobId })
    emitRun(persisted)
    // 快速完成时终态通知可能早于链 ID 的登记。
    return chain.status === 'succeeded' ? reconcileCore(queued.id) : runView(persisted)
  }

  function pauseStoredAutoWrite(
    scriptId: ScriptId,
    autoId: AutoWriteId,
    reason: AutoWritePauseReason,
    position: Position,
    extra: {
      readonly currentRunId?: RunId | null
      readonly missing?: Position | null
      readonly errorCode?: PlaybookErrorCode | null
      readonly chainErrorCode?: RunView['chainErrorCode'] | null
      readonly completedSteps?: number
      readonly writtenEpisodeKeys?: readonly number[]
    } = {},
  ): void {
    const settled = storage(() => database.transaction(db => {
      const current = findAutoWriteById(db, autoId)
      if (!current || current.state !== 'running') return undefined
      const work = script(db, scriptId)
      const updated = updateAutoWrite(db, autoId, {
        fromStates: ['running'],
        state: 'paused',
        pauseReason: reason,
        position: toPosition(position),
        currentRunId: extra.currentRunId ?? null,
        missing: extra.missing ? toPosition(extra.missing) : null,
        errorCode: extra.errorCode ?? null,
        chainErrorCode: extra.chainErrorCode ?? null,
        ...(extra.completedSteps !== undefined && { completedSteps: extra.completedSteps }),
        ...(extra.writtenEpisodeKeys !== undefined && { writtenEpisodeKeys: extra.writtenEpisodeKeys }),
        now: Date.now(),
      })
      return { updated, keys: work.episodeKeys }
    }))
    if (!settled) return
    emitAutoWriteChanged(scriptId)
    notifyAutoWriteSettled(settled.updated, settled.keys)
  }

  function scheduleAutoWrite(scriptId: ScriptId): void {
    if (isDisposed()) return
    queueMicrotask(() => { void driveAutoWrite(scriptId) })
  }

  async function driveAutoWrite(scriptId: ScriptId): Promise<void> {
    if (isDisposed()) return
    if (drivingAutoWrites.has(scriptId)) {
      pendingAutoDrives.add(scriptId)
      return
    }
    drivingAutoWrites.add(scriptId)
    let advancing: StoredAutoWrite | undefined
    try {
      while (!isDisposed()) {
        pendingAutoDrives.delete(scriptId)
        const inspection = storage(() => database.transaction(db => {
          const auto = findActiveAutoWrite(db, scriptId)
          if (!auto || auto.state !== 'running') return { kind: 'idle' as const }
          advancing = auto
          const work = script(db, scriptId)
          const active = findActiveRun(db, scriptId)
          if (active) {
            if (active.state === 'queued' || active.state === 'running' || active.state === 'applying') {
              return { kind: 'waiting' as const }
            }
            const reason: AutoWritePauseReason = active.state === 'unknown'
              ? 'outcome_unknown'
              : active.errorCode === 'HUA_PLY_MISSING_INPUT'
                ? 'missing_input'
                : 'checkpoint'
            const updated = updateAutoWrite(db, auto.id, {
              fromStates: ['running'],
              state: 'paused',
              pauseReason: reason,
              position: active.position,
              currentRunId: active.id,
              errorCode: active.errorCode,
              chainErrorCode: runMeta.get(active.id)?.chainErrorCode ?? null,
              now: Date.now(),
            })
            return { kind: 'settled' as const, updated, keys: work.episodeKeys }
          }

          let current = auto
          if (current.currentRunId) {
            const last = findRunById(db, current.currentRunId)
            if (last?.state === 'cancelled') {
              const updated = updateAutoWrite(db, current.id, {
                fromStates: ['running'],
                state: 'cancelled',
                currentRunId: null,
                now: Date.now(),
              })
              return { kind: 'settled' as const, updated, keys: work.episodeKeys }
            }
            if (last && (last.state === 'failed' || last.state === 'interrupted')) {
              const updated = updateAutoWrite(db, current.id, {
                fromStates: ['running'],
                state: 'paused',
                pauseReason: last.state === 'interrupted' ? 'interrupted' : 'failed',
                position: last.position,
                currentRunId: last.id,
                errorCode: last.errorCode ?? 'HUA_PLY_CHAIN_FAILED',
                chainErrorCode: runMeta.get(last.id)?.chainErrorCode ?? null,
                now: Date.now(),
              })
              return { kind: 'settled' as const, updated, keys: work.episodeKeys }
            }
            if (last?.state === 'adopted') {
              const { completed } = work.inspectState()
              const ep = last.position.episode
              const epKey = ep === null ? undefined : work.episodeKeys[ep - 1]
              const epDone = ep !== null && work.slots
                .filter(s => s.position.stageId === current.stageId && s.position.episode === ep)
                .every(s => completed.has(s))
              const nextWritten = epDone && epKey !== undefined && !current.writtenEpisodeKeys.includes(epKey)
                ? [...current.writtenEpisodeKeys, epKey]
                : current.writtenEpisodeKeys
              current = updateAutoWrite(db, current.id, {
                fromStates: ['running'],
                completedSteps: current.completedSteps + 1,
                writtenEpisodeKeys: nextWritten,
                currentRunId: null,
                now: Date.now(),
              })
            }
          }

          const { completed, blocked, versions } = work.inspectState()
          const next = work.slots.find(slot =>
            slot.position.stageId === current.stageId
            && (slot.position.episode === null || slot.position.episode <= current.toEpisode)
            && !completed.has(slot))
          if (!next) {
            const updated = updateAutoWrite(db, current.id, {
              fromStates: ['running'],
              state: 'completed',
              currentRunId: null,
              now: Date.now(),
            })
            return { kind: 'settled' as const, updated, keys: work.episodeKeys }
          }

          const saved = next.history.at(-1)
          if (saved && versions.get(saved.documentId) !== saved.version) {
            const updated = updateAutoWrite(db, current.id, {
              fromStates: ['running'],
              state: 'paused',
              pauseReason: 'checkpoint',
              position: next.position,
              currentRunId: null,
              now: Date.now(),
            })
            return { kind: 'settled' as const, updated, keys: work.episodeKeys }
          }

          const waiting = next.required.filter(req => !completed.has(req))
          if (waiting.length > 0 || blocked.has(next)) {
            const updated = updateAutoWrite(db, current.id, {
              fromStates: ['running'],
              state: 'paused',
              pauseReason: 'missing_input',
              position: next.position,
              missing: waiting[0]?.position ?? null,
              currentRunId: null,
              errorCode: 'HUA_PLY_MISSING_INPUT',
              now: Date.now(),
            })
            return { kind: 'settled' as const, updated, keys: work.episodeKeys }
          }

          return {
            kind: 'next' as const,
            auto: current,
            scope: work.method.scope,
            step: { scriptId: work.id, expectedRevision: work.revision, ...next.position } satisfies Step,
          }
        }))

        if (inspection.kind === 'idle' || inspection.kind === 'waiting') break
        if (inspection.kind === 'settled') {
          emitAutoWriteChanged(scriptId)
          notifyAutoWriteSettled(inspection.updated, inspection.keys)
          break
        }

        const { auto, scope, step } = inspection
        advancing = { ...auto, position: toPosition(step) }
        let prepared: PreparedStepQuote
        try {
          await options.beforeAutoWriteStep?.(scope, step, auto.origin)
          if (isDisposed()) break
          prepared = options.withAutoOrigin ? options.withAutoOrigin(auto.origin, () => prepareStep(step, true)) : prepareStep(step, true)
        } catch (cause) {
          if (isDisposed()) break
          const error = mapRunError(cause)
          const reason: AutoWritePauseReason = error.code === 'HUA_PLY_BUDGET_EXCEEDED' || error.code === 'HUA_PLY_BUDGET_UNAVAILABLE'
            ? 'budget_exceeded'
            : error.code === 'HUA_PLY_MISSING_INPUT' || error.code === 'HUA_PLY_STALE_INPUT'
              ? 'missing_input'
              : 'failed'
          pauseStoredAutoWrite(scriptId, auto.id, reason, step, {
            errorCode: error.code,
            missing: error.details.positions?.[0] ?? null,
            chainErrorCode: cause instanceof ChainError ? cause.code : null,
          })
          break
        }

        if (isDisposed()) break
        const reserved = storage(() => database.transaction(db => {
          const currentAuto = findAutoWriteById(db, auto.id)
          if (!currentAuto || currentAuto.state !== 'running') return undefined
          const work = script(db, scriptId)
          work.autoWrite = null
          work.checkStep(step)
          const currentSlot = locate(work.slots, step)
          work.checkQuote(currentSlot, prepared.quote)
          const runId = brandString<RunId>(uuidv7())
          const reqId = brandString<RequestId>(`auto:${auto.id}:${String(currentAuto.completedSteps + 1)}:${runId}`)
          const now = Date.now()
          const stored = insertQueuedRun(db, {
            notes: prepared.notes,
            episodeKey: runLocation(work.episodeKeys, step).episodeKey,
            opening: null,
            autoOrigin: prepared.quote.target.kind === 'create' ? currentAuto.origin : null,
            authorRequest: null, authorRequestHash: null,
            id: runId,
            scriptId: work.id,
            requestId: reqId,
            quote: prepared.quote,
            expectedRevision: step.expectedRevision,
            now,
          })
          updateAutoWrite(db, currentAuto.id, {
            fromStates: ['running'],
            currentRunId: stored.id,
            position: toPosition(step),
            now,
          })
          return stored
        }))

        if (!reserved) break
        emitAutoWriteChanged(scriptId)
        try {
          const dispatched = dispatchPreparedRun(reserved, scope, prepared, auto.origin, auto.id)
          if (isActiveRunState(dispatched.state) && dispatched.state !== 'awaiting_checkpoint' && dispatched.state !== 'unknown') {
            break
          }
        } catch (cause) {
          settleAutoFailure(reserved.id, cause)
          break
        }
      }
    } catch (cause) {
      const error = mapRunError(cause)
      options.logger?.warn('Auto-write driver stopped unexpectedly', { scriptId, code: error.code })
      if (advancing) pauseStoredAutoWrite(scriptId, advancing.id, 'failed', advancing.position, { errorCode: error.code })
    } finally {
      drivingAutoWrites.delete(scriptId)
      if (!isDisposed() && pendingAutoDrives.delete(scriptId)) {
        scheduleAutoWrite(scriptId)
      }
    }
  }

  function recoverStartupAutoWrites(): void {
    const ids = storage(() => database.read(db => runningAutoWriteIds(db)))
    for (const id of ids) {
      try {
        storage(() => {
          database.transaction(db => {
            const auto = findAutoWriteById(db, id)
            if (!auto || auto.state !== 'running') return
            const work = script(db, auto.scriptId)
            const active = findActiveRun(db, auto.scriptId)
            const last = auto.currentRunId ? findRunById(db, auto.currentRunId) : undefined
            let completedSteps = auto.completedSteps
            let writtenKeys = auto.writtenEpisodeKeys
            if (last?.state === 'adopted') {
              completedSteps += 1
              const { completed } = work.inspectState()
              const ep = last.position.episode
              const epKey = ep === null ? undefined : work.episodeKeys[ep - 1]
              const epDone = ep !== null && work.slots
                .filter(s => s.position.stageId === auto.stageId && s.position.episode === ep)
                .every(s => completed.has(s))
              if (epDone && epKey !== undefined && !writtenKeys.includes(epKey)) {
                writtenKeys = [...writtenKeys, epKey]
              }
            }
            const { completed } = work.inspectState()
            const next = work.slots.find(slot =>
              slot.position.stageId === auto.stageId
              && (slot.position.episode === null || slot.position.episode <= auto.toEpisode)
              && !completed.has(slot))
            if (!next && !active) {
              updateAutoWrite(db, auto.id, {
                fromStates: ['running'],
                state: 'completed',
                completedSteps,
                writtenEpisodeKeys: writtenKeys,
                currentRunId: null,
                now: Date.now(),
              })
              return
            }
            let reason: AutoWritePauseReason = 'interrupted'
            let position: Position = next?.position ?? auto.position
            let errorCode: PlaybookErrorCode | null = null
            if (active?.state === 'unknown' || active?.state === 'applying') {
              reason = 'outcome_unknown'
              position = active.position
              errorCode = 'HUA_PLY_OUTCOME_UNKNOWN'
            } else if (active?.state === 'awaiting_checkpoint') {
              reason = active.errorCode === 'HUA_PLY_MISSING_INPUT'
                ? 'missing_input'
                : 'checkpoint'
              position = active.position
              errorCode = active.errorCode
            } else if (last?.state === 'failed') {
              reason = 'failed'
              position = last.position
              errorCode = last.errorCode ?? 'HUA_PLY_CHAIN_FAILED'
            } else if (last && last.state !== 'adopted') {
              reason = 'interrupted'
              position = last.position
              errorCode = last.errorCode
            }
            updateAutoWrite(db, auto.id, {
              fromStates: ['running'],
              state: 'paused',
              pauseReason: reason,
              position,
              completedSteps,
              writtenEpisodeKeys: writtenKeys,
              currentRunId: active?.id ?? (last && last.state !== 'adopted' ? last.id : null),
              errorCode,
              chainErrorCode: (active && runMeta.get(active.id)?.chainErrorCode)
                ?? (last && runMeta.get(last.id)?.chainErrorCode)
                ?? null,
              now: Date.now(),
            })
          })
        })
      } catch (cause) {
        const error = mapRunError(cause)
        if (error.code !== 'HUA_PLY_NOT_FOUND') {
          options.logger?.warn('Auto-write startup recovery failed', { autoWriteId: id, code: error.code })
        }
      }
    }
  }

  function recover(event?: Pick<ChainSettledEvent, 'scope' | 'runId'>): void {
    let ids: RunId[]
    try {
      ids = storage(() => database.read(db => recoveryIds(db, event)))
    } catch (cause) {
      if (!event) throw cause
      options.logger?.warn('Playbook notification lookup failed', { code: mapRunError(cause).code })
      return
    }
    for (const id of ids) {
      try {
        reconcile(id, event ?? 'startup')
      } catch (cause) {
        const error = mapRunError(cause)
        if (error.code !== 'HUA_PLY_NOT_FOUND') {
          options.logger?.warn('Playbook reconciliation failed', { runId: id, code: error.code })
        }
      }
    }
    if (!event) recoverStartupAutoWrites()
  }

  options.ctx.on('hua/chains/settled', recover)
  options.ctx.on('hua/chains/applied', recover)
  if (options.recoverOnStart) recover()

  return {
    ...catalog,
    update(edit, change, author) {
      if (change.kind !== 'replaceUnfinished') return catalog.update(edit, change, author)
      const { runId, position, original, text } = change
      const work = storage(() => database.transaction(db => {
        const loaded = script(db, edit.scriptId)
        const location = runLocation(loaded.episodeKeys, position)
        const stopped = unfinishedRun(db, loaded.id, location)
        if (!stopped || stopped.runId !== runId) throw new PlaybookError('HUA_PLY_NOT_FOUND')
        const active = loaded.active?.view
        loaded.checkStep({ ...position, ...edit, ...(active && { candidate: { runId: active.id } }) })
        if (!isStopped(stopped.state)) throw new PlaybookError('HUA_PLY_BUSY')
        if (original !== stopped.text) throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [position] })
        if (typeof text !== 'string' || !text.trim() || !splitWrittenText(text)) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
        db.run('UPDATE script_runs SET partial_text=? WHERE id=?', [text, runId])
        return loaded
      }))
      notify({ scope: work.method.scope, methodId: work.method.id, scriptId: work.id })
      return this.read(work.id, position)
    },
    read(id, focus, suggestions) {
      const view = catalog.read(id, focus)
      const active = view.activeRun
      const pending = suggestions && active?.state === 'awaiting_checkpoint' && samePosition(view.focus, active.position)
        ? authorizedRun(active.id).run : undefined
      const review = pending?.notes?.syncDrafts && reviewDraft(pending.target, pending.chainRunId ?? undefined, options.documents, options.chains)
      const location = runLocation(view.episodeKeys, view.focus)
      const { versions, unfinished, history } = storage(() => database.read(db => ({
        history: writingHistory(db, id),
        versions: candidateVersions(db, id, location), unfinished: unfinishedRun(db, id, location),
      })))
      const stopped = unfinished && unfinished.state !== 'cancelled' ? stoppedMeta(unfinished.runId, unfinished.chainRunId) : undefined
      const reason = stopped?.reason ?? (stopped?.chainErrorCode && writingReason(stopped.chainErrorCode))
      return {
        ...view,
        ...(review && { suggestions: review.changes }),
        ...(versions.length && { candidateVersions: versions }),
        ...(unfinished?.referenceKey && view.referenceKey && { referencesConfirmed: unfinished.referenceKey === view.referenceKey }),
        ...(history.length && { writingHistory: history }),
        ...(unfinished && { stoppedRun: { runId: unfinished.runId, state: unfinished.state, ...(reason && { reason }) } }),
        ...(unfinished?.text && { unfinished: {
          runId: unfinished.runId, state: unfinished.state, text: unfinished.text,
          continuable: (view.actions.includes('estimate') || view.actions.includes('adopt'))
            && isStopped(unfinished.state) && splitWrittenText(unfinished.text) !== undefined,
        } }),
      }
    },
    watchWriting(id, signal) {
      storage(() => database.read(db => scriptMeta(db, id)))
      return live.watch(id, signal)
    },
    reconcile: id => reconcile(id),
    cancel: id => reconcile(id, 'cancel'),
    decide,
    estimate(step) {
      checkRunIds(step)
      const prepared = prepareStep(step)
      rememberQuote(prepared.quote)
      return structuredClone(prepared.quote)
    },
    estimateAutoWrite(request) {
      const planned = storage(() => database.read(db => {
        const loaded = script(db, request.scriptId)
        loaded.adopted = adoptedRevisions(db, loaded.id)
        includeKnowledge(loaded)
        return planAutoWrite(loaded, request, options.chains, options.resolveRoute, options.autoWriteStamp)
      }))
      rememberAutoQuote(planned.quote)
      return structuredClone(planned.quote)
    },
    startAutoWrite(request, quoteId, requestId) {
      function findExistingAuto() {
        return storage(() => database.read(db => {
          scriptMeta(db, request.scriptId)
          if (typeof requestId !== 'string' || !requestId.trim()) {
            throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { scriptId: request.scriptId })
          }
          const prior = findAutoWriteByRequest(db, request.scriptId, requestId)
          if (!prior) return undefined
          const loaded = script(db, request.scriptId)
          return { prior, keys: loaded.episodeKeys }
        }))
      }

      const existing = findExistingAuto()
      if (existing) {
        if (existing.prior.quoteId !== quoteId
          || existing.prior.stageId !== request.stageId
          || existing.prior.toEpisode !== request.toEpisode) {
          throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { scriptId: request.scriptId })
        }
        const { terminal: _terminal, ...view } = autoView(existing.prior, existing.keys)
        return view
      }

      const approvedQuote = autoQuotes.get(quoteId)
      if (!approvedQuote || !isDeepStrictEqual(approvedQuote.request, request)) {
        throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
      }

      const planned = storage(() => database.read(db => {
        const loaded = script(db, request.scriptId)
        loaded.adopted = adoptedRevisions(db, loaded.id)
        includeKnowledge(loaded)
        return planAutoWrite(loaded, request, options.chains, options.resolveRoute, options.autoWriteStamp)
      }))

      if (planned.quote.id !== quoteId) {
        const inputDrifted = !isDeepStrictEqual(approvedQuote.firstStep.materials, planned.quote.firstStep.materials)
          || !isDeepStrictEqual(approvedQuote.firstStep.target, planned.quote.firstStep.target)
        if (inputDrifted) {
          throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [planned.firstPrepared.slot.position] })
        }
        throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
      }

      let granted = false
      try {
        granted = options.approvedAutoWrite
          ? options.approvedAutoWrite(structuredClone(planned.quote))
          : options.approved(structuredClone(planned.quote.firstStep))
      } catch (cause) {
        if (cause instanceof PlaybookError) throw cause
        throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED', {}, { cause })
      }
      if (!granted) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')

      const initiator = options.origin(request.scriptId)
      const firstStep = planned.firstPrepared.quote.step
      const reservation = storage(() => database.transaction(db => {
        const work = script(db, request.scriptId)
        const prior = findAutoWriteByRequest(db, request.scriptId, requestId)
        if (prior) {
          if (prior.quoteId !== quoteId || prior.stageId !== request.stageId || prior.toEpisode !== request.toEpisode) {
            throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { scriptId: request.scriptId })
          }
          return { created: false as const, auto: prior, keys: work.episodeKeys }
        }
        work.check(request.expectedRevision)
        const activeAuto = findActiveAutoWrite(db, work.id)
        if (activeAuto?.state === 'running') {
          throw new PlaybookError('HUA_PLY_BUSY', {
            scriptId: work.id,
            ...(activeAuto.currentRunId && { runId: activeAuto.currentRunId }),
          })
        }
        const resuming = activeAuto?.state === 'paused'
          && activeAuto.stageId === request.stageId
          && request.toEpisode >= activeAuto.fromEpisode
        const now = Date.now()
        if (activeAuto) {
          updateAutoWrite(db, activeAuto.id, { fromStates: ['paused'], state: 'cancelled', now })
        }
        const currentSlot = locate(work.slots, firstStep)
        work.checkQuote(currentSlot, planned.firstPrepared.quote)
        const autoId = brandString<AutoWriteId>(uuidv7())
        const runId = brandString<RunId>(uuidv7())
        const stepReqId = brandString<RequestId>(`auto:${autoId}:1:${runId}`)
        const queued = insertQueuedRun(db, {
          notes: planned.firstPrepared.notes,
          episodeKey: runLocation(work.episodeKeys, firstStep).episodeKey,
          opening: null,
          autoOrigin: planned.firstPrepared.quote.target.kind === 'create' ? initiator : null,
          authorRequest: null, authorRequestHash: null,
          id: runId,
          scriptId: work.id,
          requestId: stepReqId,
          quote: planned.firstPrepared.quote,
          expectedRevision: firstStep.expectedRevision,
          now,
        })
        const carriedSteps = resuming ? activeAuto.completedSteps : 0
        const auto = insertAutoWrite(db, {
          id: autoId,
          scriptId: work.id,
          requestId,
          quoteId,
          stageId: request.stageId,
          fromEpisode: resuming ? activeAuto.fromEpisode : planned.quote.fromEpisode,
          toEpisode: request.toEpisode,
          position: toPosition(firstStep),
          completedSteps: carriedSteps,
          totalSteps: carriedSteps + planned.quote.stepCount,
          progressKeys: progressKeys(planned.grants, resuming ? activeAuto.progressKeys : []),
          writtenEpisodeKeys: resuming ? activeAuto.writtenEpisodeKeys : [],
          origin: initiator,
          currentRunId: queued.id,
          now,
        })
        return {
          created: true as const,
          auto,
          queued,
          scope: work.method.scope,
          keys: work.episodeKeys,
        }
      }))

      if (!reservation.created) {
        const { terminal: _terminal, ...view } = autoView(reservation.auto, reservation.keys)
        return view
      }

      permissions.set(reservation.auto.id, planned.grants)
      emitAutoWriteChanged(request.scriptId)
      try {
        const dispatched = dispatchPreparedRun(reservation.queued, reservation.scope, planned.firstPrepared, initiator, reservation.auto.id)
        if (!isActiveRunState(dispatched.state) || dispatched.state === 'awaiting_checkpoint' || dispatched.state === 'unknown') {
          scheduleAutoWrite(request.scriptId)
        }
      } catch (cause) {
        settleAutoFailure(reservation.queued.id, cause)
        throw cause
      }

      const latest = storage(() => database.read(db => {
        const loaded = script(db, request.scriptId)
        const found = findAutoWriteById(db, reservation.auto.id) ?? reservation.auto
        return autoView(found, loaded.episodeKeys)
      }))
      const { terminal: _terminal, ...view } = latest
      return view
    },
    stopAutoWrite(scriptId, autoId) {
      const target = storage(() => database.read(db => {
        script(db, scriptId)
        const auto = findActiveAutoWrite(db, scriptId)
        return auto?.id === autoId ? auto : undefined
      }))
      if (!target) return this.read(scriptId)
      const runId = target.currentRunId
      if (runId) {
        const run = authorizedRun(runId).run
        if (run.state === 'running') {
          const result = reconcile(runId, 'cancel')
          if (result.state === 'running') throw new PlaybookError('HUA_PLY_BUSY', { runId })
          if (result.state === 'unknown') {
            const error = new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId })
            settleAutoFailure(runId, error)
            throw error
          }
        } else if (run.state === 'applying' || run.state === 'unknown' || run.state === 'queued') {
          throw new PlaybookError('HUA_PLY_BUSY', { runId })
        }
      }
      finishCancellation(scriptId, runId, autoId)
      return this.read(scriptId)
    },
    reconcileAutoWrite(id, cancel = false) {
      const { stored, keys } = storage(() => database.read(db => {
        const found = findAutoWriteById(db, id)
        if (!found) throw new PlaybookError('HUA_PLY_NOT_FOUND')
        const work = script(db, found.scriptId)
        return { stored: found, keys: work.episodeKeys }
      }))
      const currentRunId = stored.currentRunId
      if (cancel && (stored.state === 'running' || stored.state === 'paused')) {
        this.stopAutoWrite(stored.scriptId, stored.id)
      } else if (currentRunId) {
        const current = storage(() => database.read(db => findRunById(db, currentRunId)))
        if (current && isActiveRunState(current.state)) reconcile(current.id)
      }
      const refreshed = storage(() => database.read(db => findAutoWriteById(db, id))) ?? stored
      return autoView(refreshed, keys)
    },
    run(step, quoteId, requestId) {
      checkRunIds(step)
      function findExisting() {
        return storage(() => database.read(db => {
          const { revision } = scriptMeta(db, step.scriptId)
          if (typeof requestId !== 'string' || !requestId.trim()) {
            throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { scriptId: step.scriptId })
          }
          const prior = findRunByRequest(db, step.scriptId, requestId)
          return prior ? { prior, revision } : undefined
        }))
      }

      function resolveExisting(found: { readonly prior: StoredScriptRun; readonly revision: number }) {
        if (!matchesRequest(found.prior, step, quoteId)) {
          throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { scriptId: step.scriptId, runId: found.prior.id })
        }
        return runView(found.prior)
      }

      const existing = findExisting()
      if (existing) return resolveExisting(existing)

      const approvedQuote = quotes.get(quoteId)
      if (!approvedQuote || !isDeepStrictEqual(approvedQuote.step, step)) {
        throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
      }

      let prepared: ReturnType<typeof prepareStep>
      try {
        prepared = prepareStep(step)
      } catch (cause) {
        if (cause instanceof PlaybookError && (cause.code === 'HUA_PLY_BUSY' || cause.code === 'HUA_PLY_REVISION_CONFLICT')) {
          const raced = findExisting()
          if (raced) return resolveExisting(raced)
        }
        throw cause
      }
      const { quote, request, slot, notes } = prepared
      if (quote.id !== quoteId) {
        const inputDrifted = !isDeepStrictEqual(approvedQuote.materials, quote.materials)
          || !isDeepStrictEqual(approvedQuote.target, quote.target)
        if (inputDrifted) {
          const work = storage(() => database.read(db => script(db, step.scriptId)))
          work.checkQuote(locate(work.slots, step), approvedQuote)
          throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [slot.position] })
        }
        throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
      }

      let granted = false
      try {
        granted = options.approved(structuredClone(quote))
      } catch (cause) {
        if (cause instanceof PlaybookError) throw cause
        throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED', {}, { cause })
      }
      if (!granted) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')

      const initiator = options.origin(step.scriptId)
      const autoOrigin = quote.checkpoint === 'auto_if_ready' ? initiator : null
      const reservation = storage(() => database.transaction(db => {
        const work = script(db, step.scriptId)
        const prior = findRunByRequest(db, step.scriptId, requestId)
        if (prior) {
          if (!matchesRequest(prior, step, quoteId)) {
            throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { scriptId: step.scriptId, runId: prior.id })
          }
          return { created: false as const, stored: prior, scope: work.method.scope }
        }
        work.checkStep(step)
        const location = runLocation(work.episodeKeys, step)
        if (step.retryFrom !== undefined && unfinishedRun(db, work.id, location)?.runId !== step.retryFrom) {
          throw new PlaybookError('HUA_PLY_NOT_FOUND')
        }
        const currentSlot = locate(work.slots, step)
        work.checkQuote(currentSlot, quote)
        if (step.continueFrom) {
          const current = unfinishedRun(db, work.id, runLocation(work.episodeKeys, step))
          if (current?.runId !== step.continueFrom || current.text === null
            || splitWrittenText(current.text)?.text !== request.intent.step?.written?.text) {
            throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [currentSlot.position] })
          }
        }
        const id = brandString<RunId>(uuidv7())
        if (step.candidate) {
          updateRunState(db, step.candidate.runId, {
            fromStates: ['awaiting_checkpoint'], state: 'rejected', archivedCandidate: true, now: Date.now(),
          })
        }
        const stored = insertQueuedRun(db, {
          notes, episodeKey: location.episodeKey, opening: request.intent.step?.written?.text ?? null,
          authorRequest: request.intent.authorRequest ?? null,
          autoOrigin, authorRequestHash: authorRequestHash(step),
          id, scriptId: work.id, requestId, quote, expectedRevision: step.expectedRevision, now: Date.now(),
        })
        return { created: true as const, stored, scope: work.method.scope }
      }))

      if (!reservation.created) {
        return runView(reservation.stored)
      }

      return dispatchPreparedRun(reservation.stored, reservation.scope, prepared, initiator)
    },
  }
}
