/** 内存运行先占用作品，再通过 Host 专用入口派发和采纳。 */
import { isDeepStrictEqual } from 'node:util'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  ChainError, type ChainRun, type Chains, type DocumentReceipt, type PlaybookChains,
} from '@hua/chains'
import type { TaskInitiator } from '@hua/contracts'
import { uuidv7 } from '@hua/ids'
import type { PlaybookRunEvent } from './contract.ts'
import { PlaybookError } from './errors.ts'
import type { CandidateNotes } from './author-edits.ts'
import type { Slot } from './positions.ts'
import { sameBasis } from './history.ts'
import type { ScriptState } from './script.ts'
import { checkRunIds, isActiveRunState, mapRunError, quoteStep, runIdempotencyKey, samePosition } from './step-request.ts'
import type { Checkpoint, Edit, Quote, QuoteId, RequestId, RunId, RunState, RunView, Step } from './types.ts'

/** 查链入口没有直接应用能力。授权和发起人由 Host 提供。 */
export interface RunOptions {
  readonly chains: Pick<Chains, 'estimate' | 'get' | 'outcome' | 'findByKey' | 'cancel'>
  readonly playbookChains: PlaybookChains
  readonly approved: (quote: Quote) => boolean
  readonly origin: () => TaskInitiator
  readonly owner?: Parameters<PlaybookChains['run']>[2]
}

interface Entry {
  readonly script: ScriptState
  readonly slot: Slot
  readonly quote: Quote
  readonly key: string
  readonly autoOrigin: TaskInitiator | null
  view: RunView
  readonly notes?: CandidateNotes | undefined
  archived: boolean
  applying: boolean
}

type ChainIds = Pick<RunView, 'chainRunId' | 'jobId'>
type RunUpdate = ChainIds & Pick<RunView, 'usage' | 'chainErrorCode' | 'errorCode'>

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
) {
  const { chains, playbookChains } = options
  const runs = new Map<RunId, Entry>()
  const requests = new Map<string, Entry>()
  const quotes = new Map<QuoteId, Quote>()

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
    const { errorCode: _oldError, chainErrorCode: _oldCause, ...prior } = entry.view
    const next = { ...prior, state, ...fields }
    const changed = !isDeepStrictEqual(entry.view, next) || entry.script.active === null
    entry.view = next
    entry.script.active = isActiveRunState(state) ? {
      view: next, quote: entry.quote,
      ...(entry.notes && { notes: entry.notes }),
      ...(entry.quote.step.authorRequest && { request: entry.quote.step.authorRequest }),
    } : null
    if (entry.quote.step.candidate && ['failed', 'cancelled', 'interrupted'].includes(state)) {
      const base = lookup(entry.quote.step.candidate.runId)
      base.archived = false
      transition(base, 'awaiting_checkpoint')
    }
    if (changed) notify({
      scriptId: next.scriptId, runId: next.id, position: next.position, state,
      ...(next.chainRunId ? { chainRunId: next.chainRunId } : {}),
      ...(next.errorCode ? { errorCode: next.errorCode } : {}),
    })
    return structuredClone(next)
  }

  function uncertain(entry: Entry, { cause, ...ids }: ChainIds & { cause?: unknown } = {}) {
    return transition(entry, 'unknown', {
      ...ids, errorCode: 'HUA_PLY_OUTCOME_UNKNOWN',
      ...(cause instanceof ChainError ? { chainErrorCode: cause.code } : {}),
    })
  }

  function estimate(script: ScriptState, step: Step) {
    checkRunIds(step)
    const prepared = quoteStep(script, step, chains)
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
    const entry: Entry = { script, slot, quote, autoOrigin, archived: false, notes, key: runIdempotencyKey(id), view, applying: false }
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
    script.adopted.set(cp.id, { request: quote.step.authorRequest ?? null, notes: entry.notes })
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
      return uncertain(entry, ids)
    }
    const { usage, status } = outcome
    if (status === 'cancelled') return transition(entry, status, { ...ids, usage })
    if (status !== 'succeeded') {
      const errorCode = status === 'unknown' ? 'HUA_PLY_OUTCOME_UNKNOWN' : 'HUA_PLY_CHAIN_FAILED'
      return transition(entry, status, { ...ids, usage, errorCode, chainErrorCode: outcome.errorCode })
    }
    if (outcome.candidate.chain !== 'screenplay' || !outcome.candidate.content.trim() || !sameBasis(outcome.candidate.basisRefs, quote.materials)) {
      return transition(entry, 'failed', { ...ids, usage, errorCode: 'HUA_PLY_CHAIN_FAILED', chainErrorCode: 'HUA_CHAIN_OUTPUT_INVALID' })
    }
    const receipt = outcome.receipts.find(item => item.kind === 'document')
    if (receipt) return record(entry, receipt, ids)
    if (entry.applying) return uncertain(entry, ids)
    if (!cancel && view.state === 'running' && entry.autoOrigin && !outcome.diagnostics.length) {
      return adopt(entry, chain.id, entry.autoOrigin, { ...ids, usage })
    }
    return transition(entry, 'awaiting_checkpoint', { ...ids, usage })
  }

  function decide(edit: Edit, runId: RunId, action: 'adopt' | 'reject' | { readonly restore: RunId }) {
    const entry = lookup(runId)
    const { script, slot, quote, view } = entry
    if (script.id !== edit.scriptId) throw new PlaybookError('HUA_PLY_NOT_FOUND')
    const result = () => script.view(slot.position)
    if (view.state === (action === 'adopt' ? 'adopted' : 'rejected')) return result()
    if (view.state === 'adopted' || view.state === 'rejected') throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { runId })
    if (script.active?.view.id !== runId || view.state !== 'awaiting_checkpoint' || !view.chainRunId) {
      throw new PlaybookError('HUA_PLY_BUSY', { runId })
    }
    if (script.revision !== edit.expectedRevision) {
      throw new PlaybookError('HUA_PLY_REVISION_CONFLICT', { scriptId: script.id, revision: script.revision })
    }
    if (typeof action === 'object') {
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
    adopt(entry, view.chainRunId, options.origin(), {})
    return result()
  }

  function adopt(entry: Entry, chainRunId: ChainRun['id'], origin: TaskInitiator, update: RunUpdate) {
    const { script, slot, quote, view: { id: runId } } = entry
    entry.applying = true
    transition(entry, 'applying', update)
    let receipt
    try {
      authorize(script)
      script.checkQuote(slot, quote)
      receipt = playbookChains.apply(runId, chainRunId, origin)
    } catch (cause) {
      const error = mapRunError(cause)
      if (error.code === 'HUA_PLY_OUTCOME_UNKNOWN' || error.code === 'HUA_PLY_STORAGE_FAILED') uncertain(entry, { cause })
      else {
        entry.applying = false
        transition(entry, 'awaiting_checkpoint', { errorCode: error.code })
      }
      throw error
    }
    const result = record(entry, receipt)
    if (result.state === 'unknown') throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId })
    return result
  }

  return {
    read(script: ScriptState, focus?: RunView['position']) {
      const view = script.view(focus)
      const versions = [...runs.values()].reverse().flatMap(entry =>
        entry.archived && entry.script === script && entry.view.chainRunId && samePosition(entry.view.position, view.focus)
          ? [{ runId: entry.view.id, chainRunId: entry.view.chainRunId, revision: entry.quote.step.expectedRevision }] : [])
      return versions.length ? { ...view, candidateVersions: versions } : view
    },
    estimate: (script: ScriptState, step: Step) => structuredClone(estimate(script, step).quote),
    start, reconcile, decide,
  }
}
