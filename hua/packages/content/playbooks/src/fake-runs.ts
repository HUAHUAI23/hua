/** 内存运行先占用作品，再通过 Host 专用入口派发和采纳。 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  ChainError, type ChainRequest, type ChainRun, type Chains, type DocumentReceipt, type PlaybookChains,
} from '@hua/chains'
import type { TaskInitiator } from '@hua/contracts'
import { DocumentError } from '@hua/documents'
import { uuidv7 } from '@hua/ids'
import type { PlaybookRunEvent } from './contract.ts'
import { PlaybookError, type PlaybookErrorCode } from './errors.ts'
import { locate, type Slot } from './positions.ts'
import { sameBasis } from './history.ts'
import type { ScriptState } from './script.ts'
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
  view: RunView
  applying: boolean
}

type ChainIds = Pick<RunView, 'chainRunId' | 'jobId'>
type RunUpdate = ChainIds & Pick<RunView, 'usage' | 'chainErrorCode' | 'errorCode'>

function failure(cause: unknown): PlaybookError {
  if (cause instanceof PlaybookError) return cause
  if (cause instanceof DocumentError) {
    const code = cause.code === 'HUA_DOC_STORAGE_FAILED' ? 'HUA_PLY_STORAGE_FAILED' : 'HUA_PLY_STALE_INPUT'
    return new PlaybookError(code, { causeCode: cause.code }, { cause })
  }
  if (!(cause instanceof ChainError)) return new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', {}, { cause })
  let code: PlaybookErrorCode
  switch (cause.code) {
    case 'HUA_CHAIN_FORBIDDEN':
    case 'HUA_CHAIN_RUN_NOT_FOUND': return new PlaybookError('HUA_PLY_NOT_FOUND', {}, { cause })
    case 'HUA_CHAIN_ESTIMATE_UNAVAILABLE':
    case 'HUA_CHAIN_BUDGET_EXCEEDED':
    case 'HUA_CHAIN_APPROVAL_REQUIRED': code = 'HUA_PLY_APPROVAL_REQUIRED'; break
    case 'HUA_CHAIN_KEY_CONFLICT': code = 'HUA_PLY_REQUEST_CONFLICT'; break
    case 'HUA_CHAIN_WRITE_CONFLICT':
    case 'HUA_CHAIN_STALE_INPUT': code = 'HUA_PLY_STALE_INPUT'; break
    case 'HUA_CHAIN_OUTCOME_UNKNOWN': code = 'HUA_PLY_OUTCOME_UNKNOWN'; break
    default: code = 'HUA_PLY_CHAIN_FAILED'
  }
  return new PlaybookError(code, { causeCode: cause.code }, { cause })
}

function isActive(state: RunState): boolean {
  return state === 'queued' || state === 'running' || state === 'awaiting_checkpoint' || state === 'applying' || state === 'unknown'
}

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

  function transition(entry: Entry, state: RunState, fields: RunUpdate = {}) {
    const { errorCode: _oldError, chainErrorCode: _oldCause, ...prior } = entry.view
    const next = { ...prior, state, ...fields }
    const changed = !isDeepStrictEqual(entry.view, next) || entry.script.active === null
    entry.view = next
    entry.script.active = isActive(state) ? { view: next, quote: entry.quote } : null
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
    script.check(step.expectedRevision)
    const slot = locate(script.slots, step)
    const { intent, materials } = script.prepare(slot)
    const { scope, language: locale } = script.method
    const request: ChainRequest<'screenplay'> = {
      chain: 'screenplay', scope, locale, intent, idempotencyKey: `ply:estimate:${script.id}`,
    }
    let ceiling
    try {
      ceiling = chains.estimate(request)
    } catch (cause) {
      throw failure(cause)
    }
    const edit = { scriptId: script.id, expectedRevision: script.revision, ...slot.position }
    const requestDigest = createHash('sha256').update(JSON.stringify([edit, request, materials, ceiling])).digest('hex')
    const id = brandString<QuoteId>(requestDigest)
    const quote: Quote = { id, step: edit, requestDigest, materials, target: intent.target, ceiling }
    quotes.set(id, quote)
    return { quote, request, slot }
  }

  function start(script: ScriptState, step: Step, quoteId: QuoteId, requestId: RequestId): RunView {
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
    const { quote, request, slot } = estimate(script, step)
    if (quote.id !== quoteId) {
      const priceChanged = !isDeepStrictEqual(approved.ceiling, quote.ceiling)
      throw new PlaybookError(priceChanged ? 'HUA_PLY_APPROVAL_REQUIRED' : 'HUA_PLY_STALE_INPUT')
    }
    if (!options.approved(structuredClone(quote))) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
    script.check(step.expectedRevision)
    const id = brandString<RunId>(uuidv7())
    const view: RunView = { id, scriptId: script.id, position: slot.position, quoteId, requestId, state: 'queued' }
    const entry: Entry = { script, slot, quote, key: `ply:${id}`, view, applying: false }
    runs.set(id, entry)
    requests.set(requestKey, entry)
    transition(entry, 'queued')
    let chain: ChainRun
    try {
      authorize(script)
      script.checkQuote(slot, quote)
      chain = playbookChains.run(id, { ...request, idempotencyKey: entry.key }, options.owner)
    } catch (cause) {
      const error = failure(cause)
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
    const result = transition(entry, 'adopted', ids)
    committed(script, cp)
    return result
  }

  function reconcile(runId: RunId, cancel = false): RunView {
    const entry = lookup(runId)
    const { script, view, quote } = entry
    if (!isActive(view.state)) return structuredClone(view)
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
      if (cause instanceof ChainError && cause.code === 'HUA_CHAIN_FORBIDDEN') throw failure(cause)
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
    if (outcome.candidate.chain !== 'screenplay' || !sameBasis(outcome.candidate.basisRefs, quote.materials)) {
      return transition(entry, 'failed', { ...ids, usage, errorCode: 'HUA_PLY_CHAIN_FAILED', chainErrorCode: 'HUA_CHAIN_OUTPUT_INVALID' })
    }
    const receipt = outcome.receipts.find(item => item.kind === 'document')
    if (receipt) return record(entry, receipt, ids)
    if (entry.applying) return uncertain(entry, ids)
    return transition(entry, 'awaiting_checkpoint', { ...ids, usage })
  }

  function decide(edit: Edit, runId: RunId, action: 'adopt' | 'reject') {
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
    if (action === 'reject') {
      transition(entry, 'rejected')
      return result()
    }
    script.checkQuote(slot, quote)
    const origin = options.origin()
    entry.applying = true
    transition(entry, 'applying')
    let receipt
    try {
      authorize(script)
      script.checkQuote(slot, quote)
      receipt = playbookChains.apply(runId, view.chainRunId, origin)
    } catch (cause) {
      const error = failure(cause)
      if (error.code === 'HUA_PLY_OUTCOME_UNKNOWN' || error.code === 'HUA_PLY_STORAGE_FAILED') uncertain(entry, { cause })
      else {
        entry.applying = false
        transition(entry, 'awaiting_checkpoint', { errorCode: error.code })
      }
      throw error
    }
    if (record(entry, receipt).state === 'unknown') throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { runId })
    return result()
  }

  return {
    estimate: (script: ScriptState, step: Step) => structuredClone(estimate(script, step).quote),
    start, reconcile, decide,
  }
}
