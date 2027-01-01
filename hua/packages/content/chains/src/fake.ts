/** 内存单链服务，先登记再执行，测试方可控制授权、报价、执行与写入。 */
import { workUnits } from './work-units.ts'
import { isDeepStrictEqual } from 'node:util'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import type { TaskInitiator } from '@hua/contracts'
import type { CostEstimate } from '@hua/generation'
import type { Chains, PlaybookChains, PlaybookRunId } from './contract.ts'
import { ChainError } from './errors.ts'
import { resolveContext, type ChainContext } from './input.ts'
import { revalidate } from './revalidate.ts'
import { documentKinds, reviewedCandidate, writeCandidate, type ChainTargets } from './write-candidate.ts'
import type { ChainRegistry } from './registry.ts'
import { newChainRunId, type ChainRequest, type ChainRunId, type ChainScope } from './requests.ts'
import type { ApplyReceipt, AssetCandidateId, ChainCompletion, ChainOutcome, ChainRun, Selection } from './results.ts'

/** 所有权限均在 Host 侧注入。canAccess 同时检查域内资源和项目下的目标画布。 */
export interface FakeChainsOptions {
  readonly registry: ChainRegistry
  readonly targets: ChainTargets
  readonly canAccess: (scope: ChainScope, request?: ChainRequest) => boolean
  readonly quote: (request: ChainRequest) => CostEstimate | undefined
  readonly approved: (request: ChainRequest, estimate: CostEstimate, owner?: Agent) => boolean
}

interface Entry {
  readonly context: ChainContext
  readonly request: ChainRequest
  readonly playbookRunId: PlaybookRunId | undefined
  readonly controller: AbortController
  readonly pending: Set<AssetCandidateId | null>
  run: ChainRun
  usage: CostEstimate
  outcome?: ChainOutcome
}

function indexKey(scope: ChainScope, key: string): string {
  return JSON.stringify([scope.kind, scope.id, key])
}

function itemKey(item: Selection | ApplyReceipt): AssetCandidateId | null {
  return item.kind === 'asset' ? item.itemId : null
}

function settle(entry: Entry, completion: ChainCompletion): void {
  if (entry.outcome) return
  const { id, progress } = entry.run
  const completed = completion.status === 'succeeded' ? progress.total : progress.completed
  entry.outcome = { ...structuredClone(completion), runId: id, receipts: [] }
  entry.run = { ...entry.run, seq: entry.run.seq + 1, status: completion.status, progress: { ...progress, completed } }
}

async function dispatch(entry: Entry, module: ReturnType<ChainRegistry['resolve']>, owner?: Agent): Promise<void> {
  try {
    const completion = await module.execute(structuredClone(entry.request), {
      runId: entry.run.id, signal: entry.controller.signal, protocols: module.protocols,
      ...(owner ? { owner } : {}),
      progress(completed, usage, attempt = entry.run.attempt) {
        if (entry.outcome || completed < entry.run.progress.completed || attempt < entry.run.attempt) return
        entry.usage = structuredClone(usage)
        entry.run = {
          ...entry.run, seq: entry.run.seq + 1, stage: attempt > 1 ? 'repair' : 'running', attempt,
          progress: { ...entry.run.progress, completed },
        }
      },
    })
    if (completion.status === 'succeeded' && (
      completion.candidate.chain !== entry.request.chain
      || (completion.candidate.chain === 'style' && completion.candidate.unchanged
        && entry.request.chain === 'style' && !entry.request.intent.current)
    )) {
      settle(entry, { status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID', usage: completion.usage, diagnostics: completion.diagnostics })
    } else {
      settle(entry, completion)
    }
  } catch (error) {
    const failure = error instanceof ChainError
      ? { status: 'failed', errorCode: error.code } as const
      : { status: 'unknown', errorCode: 'HUA_CHAIN_OUTCOME_UNKNOWN' } as const
    settle(entry, { ...failure, usage: entry.usage, diagnostics: [] })
  }
}

/**
 * @param options - 离线执行器、权限检查和应用目标。
 * @returns 共享运行记录的两个入口，只有 chains 可注入 ctx.chains。
 */
export function createFakeChains(options: FakeChainsOptions): { chains: Chains; playbooks: PlaybookChains } {
  const runs = new Map<ChainRunId, Entry>()
  const keys = new Map<string, Entry>()

  function authorize(scope: ChainScope, request?: ChainRequest): void {
    if (!options.canAccess(scope, request) || (request?.chain === 'shots_compile'
      && scope.kind === 'canvas' && scope.id !== request.intent.canvasId)) {
      throw new ChainError('HUA_CHAIN_FORBIDDEN')
    }
    if (request?.chain === 'screenplay' || request?.chain === 'storyboard') {
      const { target } = request.intent
      if (target.kind === 'save') {
        const document = options.targets.documents.list(scope).find(doc => doc.id === target.documentId)
        if (!document) throw new ChainError('HUA_CHAIN_FORBIDDEN')
        if (document.kind !== documentKinds[request.chain]) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
      }
    }
    if (request?.chain === 'review') {
      const { subject } = request.intent
      const source = runs.get(subject.runId)
      if (!source || source.run.scope.kind !== scope.kind || source.run.scope.id !== scope.id
        || !options.canAccess(scope, source.request)) {
        throw new ChainError('HUA_CHAIN_FORBIDDEN')
      }
      const required = subject.kind === 'watch' ? 'watch' : 'shots_compile'
      if (source.run.chain !== required || source.run.status !== 'succeeded') {
        throw new ChainError('HUA_CHAIN_INVALID_INPUT')
      }
    }
  }

  function lookup(id: ChainRunId): Entry {
    const entry = runs.get(id)
    if (!entry) throw new ChainError('HUA_CHAIN_RUN_NOT_FOUND')
    authorize(entry.request.scope, entry.request)
    return entry
  }

  function preflight(input: ChainRequest) {
    const total = workUnits(input)
    const module = options.registry.resolve(input.chain, input.locale)
    const quote = options.quote(input)
    if (!quote || !Number.isFinite(quote.amount) || quote.amount < 0 || !quote.currency.trim()) {
      throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
    }
    return { total, module, quote }
  }

  function start(input: ChainRequest, owner?: Agent, playbookRunId?: PlaybookRunId): ChainRun {
    const request = structuredClone(input)
    const { scope, chain, idempotencyKey } = request
    authorize(scope, request)
    const key = indexKey(scope, idempotencyKey)
    const prior = keys.get(key)
    if (prior) {
      authorize(scope, prior.request)
      if (prior.playbookRunId !== playbookRunId || !isDeepStrictEqual(prior.request, request)) {
        throw new ChainError('HUA_CHAIN_KEY_CONFLICT')
      }
      return structuredClone(prior.run)
    }
    const { total, module, quote } = preflight(request)
    if (!options.approved(request, quote, owner)) throw new ChainError('HUA_CHAIN_APPROVAL_REQUIRED')
    const id = newChainRunId()
    const run: ChainRun = {
      id, jobId: brandString<JobId>(`chain-${id}`), chain, scope,
      ...(request.chain === 'shots_compile' && { targetCanvasId: request.intent.canvasId }),
      ...(request.chain === 'style' && request.intent.current && { styleBaseRev: request.intent.current.rev }),
      application: chain === 'review' || chain === 'watch' ? 'none' : playbookRunId === undefined ? 'direct' : 'playbook',
      status: 'running', seq: 2, stage: 'running', attempt: 1, progress: { completed: 0, total },
    }
    const entry: Entry = {
      context: chain === 'review' || chain === 'watch' ? { documents: [], media: [] }
        : structuredClone(resolveContext(request, { ...options.targets, chains }).context),
      request, playbookRunId, run, controller: new AbortController(), pending: new Set(),
      usage: { currency: quote.currency, amount: 0, metrics: {} },
    }
    runs.set(id, entry)
    keys.set(key, entry)
    void dispatch(entry, module, owner)
    return structuredClone(entry.run)
  }

  function apply(id: ChainRunId, selection: Selection, origin: TaskInitiator, playbookRunId?: PlaybookRunId, reviewedContent?: string): ApplyReceipt {
    const entry = lookup(id)
    if (entry.playbookRunId !== playbookRunId || entry.run.application === 'none') throw new ChainError('HUA_CHAIN_FORBIDDEN')
    if (entry.outcome?.status !== 'succeeded') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    const key = itemKey(selection)
    const prior = entry.outcome.receipts.find(receipt => itemKey(receipt) === key)
    if (prior) return structuredClone(prior)
    if (entry.pending.has(key)) throw new ChainError('HUA_CHAIN_WRITE_CONFLICT')
    entry.pending.add(key)
    try {
      const candidate = reviewedCandidate(entry.outcome.candidate, playbookRunId, reviewedContent)
      revalidate(options.targets, entry.request, entry.context, candidate, selection)
      const receipt = writeCandidate(options.targets, id, entry.request, candidate, selection, origin)
      // 目标提交后的同步通知可能已采纳另一项，须追加到最新回执列表。
      entry.outcome = { ...entry.outcome, receipts: [...entry.outcome.receipts, structuredClone(receipt)] }
      entry.run = { ...entry.run, seq: entry.run.seq + 1 }
      return receipt
    } finally {
      entry.pending.delete(key)
    }
  }

  const chains: Chains = {
    list: () => options.registry.list(),
    estimate(input) {
      authorize(input.scope, input)
      return structuredClone(preflight(input).quote)
    },
    run: (input, owner) => start(input, owner),
    get: id => structuredClone(lookup(id).run),
    outcome: id => structuredClone(lookup(id).outcome),
    findByKey(scope, key) {
      const entry = keys.get(indexKey(scope, key))
      authorize(scope, entry?.request)
      return structuredClone(entry?.run)
    },
    cancel(id) {
      const entry = lookup(id)
      if (!entry.outcome) {
        settle(entry, { status: 'cancelled', usage: entry.usage, diagnostics: [] })
        entry.controller.abort()
      }
      return structuredClone(entry.run)
    },
    apply: (id, selection, origin) => apply(id, selection, origin),
  }
  const playbooks: PlaybookChains = {
    run: (playbookRunId, input, owner) => start(input, owner, playbookRunId),
    apply(playbookRunId, id, origin, reviewedContent) {
      const receipt = apply(id, { kind: 'all' }, origin, playbookRunId, reviewedContent)
      if (receipt.kind !== 'document') throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
      return receipt
    },
  }
  return { chains, playbooks }
}
