/** 持久化的单步写作报价冻结与幂等启动服务：先在 SQLite 占位再派发 screenplay 链。 */
import { isDeepStrictEqual } from 'node:util'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ChainError, type ChainRun, type Chains, type PlaybookChains } from '@hua/chains'
import { uuidv7 } from '@hua/ids'
import { createPlaybookCatalogCore, type PlaybookCatalogOptions } from './catalog.ts'
import type { PlaybookRunEvent, Playbooks } from './contract.ts'
import { PlaybookError, type PlaybookErrorCode } from './errors.ts'
import { locate } from './positions.ts'
import { mapRunError, quoteStep, runIdempotencyKey, samePosition } from './step-request.ts'
import {
  findActiveRun, findRunByRequest, insertQueuedRun, toRunView, updateRunState,
  type RunRuntimeMeta, type StoredScriptRun,
} from './stored-runs.ts'
import type { Quote, QuoteId, RunId, RunState, Step } from './types.ts'

const MAX_CACHED_QUOTES = 512
const MAX_CACHED_META = 1024

/** Host 为单步写作运行服务注入数据库、DOC、CHN、审批与运行通知。 */
export interface PlaybookRunnerOptions extends PlaybookCatalogOptions {
  readonly chains: Pick<Chains, 'estimate'>
  readonly playbookChains: Pick<PlaybookChains, 'run'>
  readonly approved: (quote: Quote) => boolean
  readonly owner?: Parameters<PlaybookChains['run']>[2]
  readonly onRun?: (event: PlaybookRunEvent) => void
}

/** 持久化的目录、检查点与单步估价/启动服务接口。 */
export type PlaybookRunner = Pick<
  Playbooks,
  'publish' | 'listMethods' | 'method' | 'create' | 'list' | 'read' | 'handoff' | 'amend' | 'estimate' | 'run'
>

/**
 * 构建带 SQLite 持久化单步运行能力的工作台服务。
 * @param options - 绑定数据库、文档服务、单链估价/派发入口、权限和审批检查。
 * @returns 具备报价冻结、幂等占位和活动运行读取能力的 Host 服务。
 */
export function createPlaybookRunner(options: PlaybookRunnerOptions): PlaybookRunner {
  const { database } = options
  const quotes = new Map<QuoteId, Quote>()
  const runMeta = new Map<RunId, RunRuntimeMeta>()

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
      view: toRunView(active, runMeta.get(active.id)),
      quote: { materials: active.materials, target: active.target },
    }
  })

  function emitRun(stored: StoredScriptRun): void {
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

  function matchesRequest(prior: StoredScriptRun, step: Step, quoteId: QuoteId): boolean {
    if (prior.quoteId !== quoteId || !samePosition(prior.position, step)) return false
    if (!Number.isSafeInteger(step.expectedRevision) || step.expectedRevision < 1) return false
    if (prior.expectedRevision !== step.expectedRevision) return false
    const knownStep = runMeta.get(prior.id)?.step ?? quotes.get(quoteId)?.step
    if (knownStep) return isDeepStrictEqual(knownStep, step)
    return true
  }

  function prepareStep(step: Step) {
    const work = storage(() => database.read(db => script(db, step.scriptId)))
    return quoteStep(work, step, options.chains)
  }

  function markState(
    id: RunId,
    patch: Parameters<typeof updateRunState>[2],
  ): StoredScriptRun {
    return storage(() => database.transaction(db => updateRunState(db, id, patch)))
  }

  return {
    ...catalog,
    estimate(step) {
      const prepared = prepareStep(step)
      rememberQuote(prepared.quote)
      return structuredClone(prepared.quote)
    },
    run(step, quoteId, requestId) {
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
        return toRunView(found.prior, runMeta.get(found.prior.id))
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
      const { quote, request, slot } = prepared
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

      const reservation = storage(() => database.transaction(db => {
        const work = script(db, step.scriptId)
        const prior = findRunByRequest(db, step.scriptId, requestId)
        if (prior) {
          if (!matchesRequest(prior, step, quoteId)) {
            throw new PlaybookError('HUA_PLY_REQUEST_CONFLICT', { scriptId: step.scriptId, runId: prior.id })
          }
          return { created: false as const, stored: prior, scope: work.method.scope }
        }
        work.check(step.expectedRevision)
        const currentSlot = locate(work.slots, step)
        work.checkQuote(currentSlot, quote)
        const id = brandString<RunId>(uuidv7())
        const stored = insertQueuedRun(db, {
          id, scriptId: work.id, requestId, quote, expectedRevision: step.expectedRevision, now: Date.now(),
        })
        return { created: true as const, stored, scope: work.method.scope }
      }))

      if (!reservation.created) {
        return toRunView(reservation.stored, runMeta.get(reservation.stored.id))
      }

      const { stored: queued, scope } = reservation
      rememberMeta(queued.id, { step: quote.step })
      emitRun(queued)

      let chain: ChainRun
      try {
        const work = storage(() => database.read(db => script(db, step.scriptId)))
        if (work.active?.view.id !== queued.id || work.active.view.state !== 'queued') {
          throw new PlaybookError('HUA_PLY_BUSY', { scriptId: step.scriptId, runId: queued.id })
        }
        work.checkQuote(locate(work.slots, step), quote)
        chain = options.playbookChains.run(
          queued.id,
          { ...request, idempotencyKey: runIdempotencyKey(queued.id) },
          options.owner,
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
          return toRunView(unknown, runMeta.get(queued.id))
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
        return toRunView(unknown, runMeta.get(queued.id))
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
          errorCode: nextErrorCode,
          now: Date.now(),
        })
      } catch (cause) {
        throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', { scriptId: step.scriptId, runId: queued.id }, { cause })
      }
      rememberMeta(queued.id, { step: quote.step, jobId: chain.jobId })
      emitRun(persisted)
      return toRunView(persisted, runMeta.get(queued.id))
    },
  }
}
