/** 持久化的单步写作报价冻结与幂等启动服务：先在 SQLite 占位再派发 screenplay 链。 */
import { isDeepStrictEqual } from 'node:util'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  ChainError, splitWrittenText, type ChainOutcome, type ChainPreviewEvent, type ChainRun, type Chains, type ChainSettledEvent, type DocumentReceipt, type PlaybookChains, type WrittenOpening,
} from '@hua/chains'
import type { DocumentScope } from '@hua/documents'
import type { TaskInitiator } from '@hua/contracts'
import { uuidv7 } from '@hua/ids'
import { createPlaybookCatalogCore, type PlaybookCatalogOptions } from './catalog.ts'
import type { PlaybookRunEvent, Playbooks } from './contract.ts'
import { PlaybookError, type PlaybookErrorCode } from './errors.ts'
import { sameBasis } from './history.ts'
import { LiveWritings } from './live-writing.ts'
import { locate } from './positions.ts'
import { canonicalDigest, checkRunIds, isActiveRunState, mapRunError, quoteStep, runIdempotencyKey, samePosition } from './step-request.ts'
import {
  adoptedRevisions, candidateVersions, findActiveRun, findRunById, findRunByRequest, insertQueuedRun, recoveryIds, runLocation, savePartialText, toRunView, unfinishedRun, updateRunState,
  type RunRuntimeMeta, type StoredScriptRun,
} from './stored-runs.ts'
import type { Quote, QuoteId, RunId, RunState, RunView, Step, StepDefinition } from './types.ts'

const MAX_CACHED_QUOTES = 512
const MAX_CACHED_META = 1024

/** Host 为单步写作运行服务注入数据库、DOC、CHN、审批与运行通知。 */
export interface PlaybookRunnerOptions extends PlaybookCatalogOptions {
  /** CHN 报价、取消与只读运行核对入口。 */
  readonly chains: Pick<Chains, 'get' | 'outcome' | 'findByKey' | 'cancel'> & {
    estimate(...args: [...Parameters<Chains['estimate']>, model?: StepDefinition['model']]): ReturnType<Chains['estimate']>
  }
  /** 绑定 PLY 运行的派发与唯一应用入口。 */
  readonly playbookChains: Pick<PlaybookChains, 'apply'> & {
    run(...args: [
      ...Parameters<PlaybookChains['run']>, model: StepDefinition['model'], preview: (event: ChainPreviewEvent) => void,
    ]): ChainRun
  }
  /** 按方法快照解析实际路由，并将同一选择绑定到报价服务。 */
  readonly resolveRoute?: (scope: DocumentScope, model: StepDefinition['model']) => NonNullable<Quote['route']>
  /** Host 对当前冻结报价的审批结果。 */
  readonly approved: (quote: Quote) => boolean
  /** Host 从当前调用者解析的发起人。 */
  readonly origin: () => TaskInitiator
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
  const runMeta = new Map<RunId, RunRuntimeMeta>()
  const dispatching = new Set<RunId>()
  const applying = new Set<RunId>()
  const live = new LiveWritings((id, text) => {
    try {
      storage(() => { database.transaction(db => { savePartialText(db, id, text) }) })
    } catch (cause) {
      options.logger?.warn('Playbook partial text save failed', { runId: id, code: mapRunError(cause).code })
    }
  })

  options.ctx.effect(() => () => { live.dispose() }, 'playbook live writing')

  function runView(run: StoredScriptRun, meta = runMeta.get(run.id)): RunView {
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

  function rememberMeta(id: RunId, meta: RunRuntimeMeta): void {
    runMeta.delete(id)
    runMeta.set(id, meta)
    while (runMeta.size > MAX_CACHED_META) {
      const oldest = runMeta.keys().next().value
      if (oldest === undefined) break
      runMeta.delete(oldest)
    }
  }

  const { catalog, storage, script, scriptMeta } = createPlaybookCatalogCore(options, (db, work) => {
    const active = findActiveRun(db, work.id)
    if (!active) return
    work.active = {
      view: runView(active),
      ...(active.authorRequest && { request: active.authorRequest }),
      ...(active.notes && { notes: active.notes }),
      quote: { materials: active.materials, target: active.target },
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

  function prepareStep(step: Step) {
    const { work, opening } = storage(() => database.read(db => {
      const loaded = script(db, step.scriptId)
      loaded.adopted = adoptedRevisions(db, loaded.id)
      if (step.continueFrom === undefined) return { work: loaded, opening: undefined }
      const location = runLocation(loaded.episodeKeys, step)
      const stopped = findRunById(db, step.continueFrom)
      if (!stopped || stopped.scriptId !== loaded.id || stopped.episodeKey !== location.episodeKey
        || stopped.position.stageId !== location.stageId || stopped.position.stepId !== location.stepId
        || unfinishedRun(db, loaded.id, location)?.runId !== stopped.id) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      return { work: loaded, opening: readOpening(stopped, step) }
    }))
    const route = options.resolveRoute?.(work.method.scope, locate(work.slots, step).definition.model)
    if (route?.mode !== 'step') return quoteStep(work, step, options.chains, route, opening)
    const model = { provider: route.provider, model: route.model }
    return quoteStep(work, step, { estimate: request => options.chains.estimate(request, undefined, model), outcome: id => options.chains.outcome(id) }, route, opening)
  }

  function markState(
    id: RunId,
    patch: Parameters<typeof updateRunState>[2],
  ): StoredScriptRun {
    return storage(() => database.transaction(db => {
      const run = findRunById(db, id)
      const partialText = patch.state === 'awaiting_checkpoint' ? null : run && live.text(run)
      const result = updateRunState(db, id, { ...patch, ...(partialText !== undefined && { partialText }) })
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
    fields: { readonly chainRunId?: StoredScriptRun['chainRunId']; readonly errorCode?: PlaybookErrorCode | null } = {},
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

  function commitReceipt(run: StoredScriptRun, obtain: (pending: StoredScriptRun) => DocumentReceipt): void {
    applying.add(run.id)
    let unresolved = false
    try {
      const pending = run.state === 'applying' ? run
        : updateRun(run, 'applying', { chainRunId: run.chainRunId, errorCode: null })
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
      return draft.content === content && sameBasis(draft.basisRefs, run.materials)
    } catch (cause) {
      options.logger?.warn('Playbook receipt lookup failed', { runId: run.id, code: mapRunError(cause).code })
      return false
    }
  }

  type Trigger = 'manual' | 'cancel' | 'startup' | Pick<ChainSettledEvent, 'scope' | 'runId'>

  function reconcile(runId: RunId, trigger: Trigger = 'manual'): RunView {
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
      return reconcile(runId)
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
      ...('errorCode' in outcome ? { chainErrorCode: outcome.errorCode } : {}),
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

  function decide(edit: Parameters<Playbooks['decide']>[0], runId: RunId, action: 'adopt' | 'reject' | { readonly restore: RunId }) {
    const { run } = authorizedRun(runId)
    if (run.scriptId !== edit.scriptId) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    if (typeof action === 'object') {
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
    if (run.state === 'adopted' || run.state === 'rejected') {
      if (run.state !== (action === 'adopt' ? 'adopted' : 'rejected')) {
        throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
      }
      return catalog.read(run.scriptId, run.position)
    }
    if (run.state !== 'awaiting_checkpoint' || !run.chainRunId) {
      throw new PlaybookError('HUA_PLY_BUSY', { runId })
    }
    checkCandidate(run, edit.expectedRevision, action === 'adopt')
    if (action === 'reject') {
      updateRun(run, 'rejected')
      return catalog.read(run.scriptId, run.position)
    }
    adopt(run, run.chainRunId, options.origin())
    return catalog.read(run.scriptId, run.position)
  }

  function adopt(run: StoredScriptRun, chainRunId: ChainRun['id'], origin: TaskInitiator) {
    const { id: runId } = run
    commitReceipt({ ...run, chainRunId }, pending => {
      let applyStarted = false
      try {
        // 同步通知可能改变访问权限或 CHN 看不到的间接依据。
        checkCandidate(pending, run.expectedRevision, true)
        applyStarted = true
        return options.playbookChains.apply(run.id, chainRunId, origin)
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
    })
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
  }

  options.ctx.on('hua/chains/settled', recover)
  options.ctx.on('hua/chains/applied', recover)
  if (options.recoverOnStart) recover()

  return {
    ...catalog,
    read(id, focus) {
      const view = catalog.read(id, focus)
      const location = runLocation(view.episodeKeys, view.focus)
      const { versions, unfinished } = storage(() => database.read(db => ({
        versions: candidateVersions(db, id, location), unfinished: unfinishedRun(db, id, location),
      })))
      return {
        ...view,
        ...(versions.length && { candidateVersions: versions }),
        ...(unfinished && { unfinished: {
          ...unfinished, continuable: isStopped(unfinished.state) && splitWrittenText(unfinished.text) !== undefined,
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

      const initiator = options.origin()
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
        const currentSlot = locate(work.slots, step)
        work.checkQuote(currentSlot, quote)
        const id = brandString<RunId>(uuidv7())
        if (step.candidate) {
          updateRunState(db, step.candidate.runId, {
            fromStates: ['awaiting_checkpoint'], state: 'rejected', archivedCandidate: true, now: Date.now(),
          })
        }
        const stored = insertQueuedRun(db, {
          notes, episodeKey: runLocation(work.episodeKeys, step).episodeKey, opening: request.intent.step?.written?.text ?? null,
          autoOrigin, authorRequestHash: authorRequestHash(step),
          id, scriptId: work.id, requestId, quote, expectedRevision: step.expectedRevision, now: Date.now(),
        })
        return { created: true as const, stored, scope: work.method.scope }
      }))

      if (!reservation.created) {
        return runView(reservation.stored)
      }

      const { stored: queued, scope } = reservation
      rememberMeta(queued.id, { step: quote.step })
      live.open(queued, request.intent.step?.written?.text ?? '')
      let chain: ChainRun
      dispatching.add(queued.id)
      try {
        emitRun(queued)
        storage(() => {
          database.transaction(db => {
            const work = script(db, step.scriptId)
            if (work.active?.view.id !== queued.id || work.active.view.state !== 'queued') {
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
          rememberMeta(queued.id, { step: quote.step, ...(chainErrorCode ? { chainErrorCode } : {}) })
          emitRun(unknown)
          return runView(unknown)
        }
        const failed = markState(queued.id, {
          fromStates: ['queued'],
          state: 'failed',
          errorCode: error.code,
          now: Date.now(),
        })
        rememberMeta(queued.id, { step: quote.step, ...(chainErrorCode ? { chainErrorCode } : {}) })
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
      rememberMeta(queued.id, { step: quote.step, jobId: chain.jobId })
      emitRun(persisted)
      // 快速完成时终态通知可能早于链 ID 的登记。
      return chain.status === 'succeeded' ? reconcile(queued.id) : runView(persisted)
    },
  }
}
