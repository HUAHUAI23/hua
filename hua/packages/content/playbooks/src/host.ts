/** 产品 Host 文字创作装配：接入独立作品会话、CHN 工作台链、Peer 报价台账、工具花费凭据与单实例冷启动恢复。 */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JobId, JobOutcome, JobToolCall } from '@deepseek-ai/dsh-jobs'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { isWritingSession } from '@hua/documents/types'
import { WRITING_SCOPE, writingSessionId, type ScriptId } from './types.ts'
import { mountCharacterJobs } from './character-jobs.ts'
import { writingSessions } from './writing-sessions.ts'
import type {} from '@hua/chains'
import { writingReasons } from '@hua/chains/types'
import { resolveLiveChatModelPrice } from '@hua/connections'
import type { TaskInitiator } from '@hua/contracts'
import type { DocumentScope } from '@hua/documents'
import type { SpendDecision } from '@hua/policy'
import type { Playbooks } from './contract.ts'
import { isOwnerPrincipal, PlaybooksController } from './controller.ts'
import { PlaybookError } from './errors.ts'
import {
  exitPlaybookRemoteContext,
  getPlaybookToolInvocation,
  type PlaybookRemoteContext,
  type ResolvedPlaybookAccess,
} from './remote-context.ts'
import { findAutoWriteByRequest } from './stored-auto-writes.ts'
import { acknowledgeWritingNotice, findRunByRequest } from './stored-runs.ts'
import { writingKnowledge } from './writing-knowledge.ts'
import { canonicalDigest, mapRunError } from './step-request.ts'
import { createPlaybookRunner } from './runner.ts'
import type { AutoWriteId, AutoWriteQuote, AutoWriteView, Quote, QuoteId, StepDefinition } from './types.ts'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    'hua-playbook-auto-write': 'hua-playbook-auto-write'
  }
}

const MAX_QUOTES_PER_PEER = 64

interface RouteStamp {
  readonly sessionId: SessionId
  readonly provider: string
  readonly model: string
  readonly quotaSource: 'byok' | 'cloud'
  readonly priceStamp: string
}

interface RecordedPeerQuote extends RouteStamp {
  readonly quote: Quote
  readonly scope: DocumentScope
}

interface RecordedPeerAutoWriteQuote {
  readonly quote: AutoWriteQuote
  readonly scope: DocumentScope
  readonly stamps: readonly RouteStamp[]
}

interface PeerQuoteLedger {
  readonly quotes: Map<QuoteId, RecordedPeerQuote>
  readonly autoQuotes: Map<QuoteId, RecordedPeerAutoWriteQuote>
  readonly detachAbort: () => void
}

interface ResolvedSessionBinding {
  readonly session: Session
  readonly owner?: Agent
  readonly toolCall?: JobToolCall
}

function sameScope(left: DocumentScope, right: DocumentScope): boolean {
  return left.kind === right.kind && left.id === right.id
}

function isLiveOwnerPeer(peer: PeerScope): boolean {
  return isOwnerPrincipal(peer.principal) && !peer.signal.aborted
}

/**
 * 在 CHN、DOC 服务就绪后，向 Host 挂载唯一的 `ctx.playbooks` 实例（含单实例 `recoverOnStart: true`）与 `PlaybooksController`。
 * @param ctx - 已登记 `playbooks` 数据库迁移的 Host 上下文。
 */
export function mountPlaybooksHost(ctx: Context): void {
  ctx.inject(['documents', 'chains', 'playbookChains', 'jobs'], host => {
    const sessions = writingSessions(host)
    const knowledge = writingKnowledge(host)
    const peerLedgers = new Map<string, PeerQuoteLedger>()
    const activePeers = new Map<string, PeerScope>()
    const autoWriteWaiters = new Map<AutoWriteId, (view: AutoWriteView & { readonly terminal?: 'completed' | 'cancelled' }) => void>()
    let activeRemoteCall: PlaybookRemoteContext | undefined
    let activeBackgroundOrigin: TaskInitiator | undefined
    const controller = new AbortController()

    host.effect(() => () => {
      controller.abort()
      autoWriteWaiters.clear()
      for (const ledger of peerLedgers.values()) {
        ledger.detachAbort()
        ledger.quotes.clear()
        ledger.autoQuotes.clear()
      }
      peerLedgers.clear()
      activePeers.clear()
    }, 'playbooks: peer quote ledgers')

    // 工作台从链终态事件更新稿件。同步登记等待者，避免 ToolJobs 再把完成消息发给会话。
    async function collectWritingJob(id: JobId, sessionId: SessionId) {
      try {
        while (!controller.signal.aborted) {
          const job = await host.jobs.wait(id, 2_147_483_647, sessionId, controller.signal)
          if (job.status !== 'running' && job.status !== 'stopping') return
        }
      } catch (error) {
        if (!controller.signal.aborted) host.logger('hua-playbooks').warn('等待工作台写作任务结算失败', id, error)
      }
    }

    function scopeExists(scope: DocumentScope): boolean {
      return sameScope(scope, WRITING_SCOPE)
    }

    function toolMatchesScope(scope: DocumentScope): boolean {
      const tool = getPlaybookToolInvocation()
      if (!tool || !scopeExists(scope) || !sameScope(tool.scope, scope)) return false
      const session = tool.owner?.session ?? lookupLiveSession(tool.author.sessionId)?.session
      return session?.id === tool.author.sessionId
    }

    function canAccess(scope: DocumentScope): boolean {
      const tool = getPlaybookToolInvocation()
      if (tool) return toolMatchesScope(scope)
      if (activeRemoteCall) return activeRemoteCall.canAccess(scope)
      return scopeExists(scope)
    }

    function lookupLiveSession(sessionId: SessionId): { readonly session: Session; readonly owner?: Agent } | undefined {
      const owner = host.get('agents')?.get(sessionId)
      const session = owner?.session ?? host.get('sessions')?.get(sessionId)
      if (!session) return undefined
      return { session, ...(owner ? { owner } : {}) }
    }

    function resolveSessionBinding(id: SessionId, explicitOrigin = activeBackgroundOrigin): ResolvedSessionBinding {
      const tool = getPlaybookToolInvocation()
      if (!canAccess(WRITING_SCOPE) || !isWritingSession(id)
        || (tool && isWritingSession(tool.author.sessionId) && tool.author.sessionId !== id)
        || (explicitOrigin?.author === 'agent' && explicitOrigin.sessionId !== id)) {
        throw new PlaybookError('HUA_PLY_NOT_FOUND')
      }
      const binding = lookupLiveSession(id)
      if (!binding) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
      return tool?.author.sessionId === id && tool.toolCall ? { ...binding, toolCall: tool.toolCall } : binding
    }

    // 同步报价和派发复核只接受本轮准备时查到的目录，连接变更后必须重新准备。
    const catalogs = new Map<string, Set<string>>()
    let generation = 0
    host.on('llm/adapters-updated', () => { generation++; catalogs.clear() })
    host.on('llm/models-updated', provider => { generation++; catalogs.delete(provider) })

    function resolveRoute(scriptId: ScriptId, requested: StepDefinition['model']): NonNullable<Quote['route']> {
      if (requested) {
        const models = catalogs.get(requested.provider)
        if (!models) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
        if (models.has(requested.model)) return { ...requested, mode: 'step' }
      }
      const { session, owner } = resolveSessionBinding(writingSessionId(scriptId))
      const selected = owner?.model.current() ?? session.requestHeader()?.config
      if (!selected?.provider || !selected.model) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
      return { provider: selected.provider, model: selected.model, mode: requested ? 'fallback' : 'work' }
    }

    function currentRoute(quote: Quote): { session: Session; stamp: RouteStamp } | undefined {
      let binding: ResolvedSessionBinding
      try {
        binding = resolveSessionBinding(writingSessionId(quote.step.scriptId))
      } catch (_error) {
        // 会话尚未绑定或已不可访问时视为无有效路由快照。
        return undefined
      }
      const selected = quote.route?.mode === 'step' ? quote.route
        : binding.owner?.model.current() ?? binding.session.requestHeader()?.config
      if (!selected?.provider || !selected.model) return undefined
      const quotaSource = host.get('connections')?.sourceFor('llm') ?? 'byok'
      const livePrice = resolveLiveChatModelPrice(host, selected.provider, selected.model)
      const stamp = {
        sessionId: binding.session.id,
        provider: selected.provider,
        model: selected.model,
        quotaSource,
        priceStamp: JSON.stringify(livePrice ?? null),
      }
      return { session: binding.session, stamp }
    }

    function ensurePeerLedger(peer: PeerScope): PeerQuoteLedger {
      const existing = peerLedgers.get(peer.id)
      if (existing) return existing
      const quotes = new Map<QuoteId, RecordedPeerQuote>()
      const autoQuotes = new Map<QuoteId, RecordedPeerAutoWriteQuote>()
      const onAbort = (): void => {
        quotes.clear()
        autoQuotes.clear()
        peerLedgers.delete(peer.id)
        activePeers.delete(peer.id)
      }
      peer.signal.addEventListener('abort', onAbort, { once: true })
      const ledger: PeerQuoteLedger = {
        quotes,
        autoQuotes,
        detachAbort: () => { peer.signal.removeEventListener('abort', onAbort) },
      }
      peerLedgers.set(peer.id, ledger)
      return ledger
    }

    function recordPeerQuote(peer: PeerScope, scope: DocumentScope, quote: Quote): void {
      if (!isLiveOwnerPeer(peer)) return
      const route = currentRoute(quote)
      if (!route) return
      const ledger = ensurePeerLedger(peer)
      ledger.quotes.delete(quote.id)
      ledger.quotes.set(quote.id, {
        quote: structuredClone(quote),
        scope,
        ...route.stamp,
      })
      while (ledger.quotes.size > MAX_QUOTES_PER_PEER) {
        const oldest = ledger.quotes.keys().next().value
        if (oldest === undefined) break
        ledger.quotes.delete(oldest)
      }
    }

    function approvePeerQuote(peer: PeerScope, quote: Quote): boolean {
      if (!isLiveOwnerPeer(peer)) return false
      const ledger = peerLedgers.get(peer.id)
      const recorded = ledger?.quotes.get(quote.id)
      if (!recorded || !isDeepStrictEqual(recorded.quote, quote)) return false
      if (!scopeExists(recorded.scope)) return false
      const route = currentRoute(quote)
      if (!route) return false
      const { session, stamp } = route
      if (stamp.sessionId !== recorded.sessionId
        || stamp.provider !== recorded.provider
        || stamp.model !== recorded.model
        || stamp.quotaSource !== recorded.quotaSource
        || stamp.priceStamp !== recorded.priceStamp) {
        return false
      }
      ledger?.quotes.delete(quote.id)
      const policy = host.get('huaPolicy')
      if (policy?.hasSessionBudget()) {
        let decision: SpendDecision
        try {
          decision = policy.evaluate(session, 'playbook_run', quote.ceiling)
        } catch (cause) {
          throw new PlaybookError('HUA_PLY_BUDGET_UNAVAILABLE', {}, { cause })
        }
        if (decision.kind === 'deny_budget') throw new PlaybookError('HUA_PLY_BUDGET_EXCEEDED')
      }
      return true
    }

    function stageRouteStamps(quote: AutoWriteQuote): { session: Session; stamps: RouteStamp[] } | undefined {
      let binding: ResolvedSessionBinding
      try {
        binding = resolveSessionBinding(writingSessionId(quote.request.scriptId))
      } catch (_error) {
        // 会话未绑定时无法固定路由快照。
        return undefined
      }
      let view
      try {
        view = runner.read(quote.request.scriptId)
      } catch (_error) {
        // 作品已不可读时不记录报价。
        return undefined
      }
      const stage = view.method.stages.find(item => item.id === quote.request.stageId)
      if (!stage) return undefined
      const quotaSource = host.get('connections')?.sourceFor('llm') ?? 'byok'
      const seen = new Set<string>()
      const stamps: RouteStamp[] = []
      for (const step of stage.steps) {
        let route: NonNullable<Quote['route']>
        try {
          route = resolveRoute(quote.request.scriptId, step.model)
        } catch (_error) {
          // 模型目录未准备完成时不记录报价。
          return undefined
        }
        const key = `${route.provider}/${route.model}`
        if (seen.has(key)) continue
        seen.add(key)
        const livePrice = resolveLiveChatModelPrice(host, route.provider, route.model)
        stamps.push({
          sessionId: binding.session.id,
          provider: route.provider,
          model: route.model,
          quotaSource,
          priceStamp: JSON.stringify(livePrice ?? null),
        })
      }
      return { session: binding.session, stamps }
    }

    function recordPeerAutoWriteQuote(peer: PeerScope, scope: DocumentScope, quote: AutoWriteQuote): void {
      if (!isLiveOwnerPeer(peer)) return
      const resolved = stageRouteStamps(quote)
      if (!resolved) return
      const ledger = ensurePeerLedger(peer)
      ledger.autoQuotes.delete(quote.id)
      ledger.autoQuotes.set(quote.id, {
        quote: structuredClone(quote),
        scope,
        stamps: resolved.stamps,
      })
      while (ledger.autoQuotes.size > MAX_QUOTES_PER_PEER) {
        const oldest = ledger.autoQuotes.keys().next().value
        if (oldest === undefined) break
        ledger.autoQuotes.delete(oldest)
      }
    }

    function evaluateAutoWriteBudget(session: Session, quote: AutoWriteQuote, requestKey?: string): void {
      const policy = host.get('huaPolicy')
      if (!policy?.hasSessionBudget()) return
      if (quote.ceiling.currency === 'UNPRICED' || quote.ceiling.metrics.unpriced) throw new PlaybookError('HUA_PLY_BUDGET_UNAVAILABLE')
      const items = quote.ceilings?.length ? quote.ceilings : [quote.ceiling]
      for (const ceiling of items) {
        let decision: SpendDecision
        try {
          decision = policy.evaluate(session, 'playbook_auto_write', ceiling, requestKey)
        } catch (cause) {
          throw new PlaybookError('HUA_PLY_BUDGET_UNAVAILABLE', {}, { cause })
        }
        if (decision.kind === 'deny_budget') throw new PlaybookError('HUA_PLY_BUDGET_EXCEEDED')
      }
    }

    function approvePeerAutoWriteQuote(peer: PeerScope, quote: AutoWriteQuote): boolean {
      if (!isLiveOwnerPeer(peer)) return false
      const ledger = peerLedgers.get(peer.id)
      const recorded = ledger?.autoQuotes.get(quote.id)
      if (!recorded || !isDeepStrictEqual(recorded.quote, quote)) return false
      if (!scopeExists(recorded.scope)) return false
      const resolved = stageRouteStamps(quote)
      if (!resolved || !isDeepStrictEqual(resolved.stamps, recorded.stamps)) return false
      ledger?.autoQuotes.delete(quote.id)
      evaluateAutoWriteBudget(resolved.session, quote)
      return true
    }

    function resolveOrigin(scriptId: ScriptId): TaskInitiator {
      const tool = getPlaybookToolInvocation()
      if (tool) {
        if (!toolMatchesScope(tool.scope)
          || (isWritingSession(tool.author.sessionId) && tool.author.sessionId !== writingSessionId(scriptId))) {
          throw new PlaybookError('HUA_PLY_NOT_FOUND')
        }
        return { ...tool.author, sessionId: writingSessionId(scriptId) }
      }
      if (activeRemoteCall) return activeRemoteCall.author
      if (activeBackgroundOrigin) return activeBackgroundOrigin
      throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
    }

    function withBackgroundOrigin<T>(origin: TaskInitiator, fn: () => T): T {
      const previous = activeBackgroundOrigin
      activeBackgroundOrigin = origin
      try {
        return fn()
      } finally {
        activeBackgroundOrigin = previous
      }
    }

    const runner = createPlaybookRunner({
      ctx: host,
      database: host.huaDb,
      documents: host.documents,
      logger: host.logger('hua-playbooks'),
      recoverOnStart: true,
      characterOrigin(id) {
        if (getPlaybookToolInvocation() || activeRemoteCall || activeBackgroundOrigin) return resolveOrigin(id)
        return { author: 'person' }
      },
      knowledge: id => knowledge.read(id),
      canAccess,
      approved(quote) {
        const tool = getPlaybookToolInvocation()
        if (tool) return toolMatchesScope(tool.scope) && tool.approved(quote)
        if (activeRemoteCall) return activeRemoteCall.approved?.(quote) === true
        return false
      },
      approvedAutoWrite(quote) {
        const tool = getPlaybookToolInvocation()
        if (tool) {
          if (!toolMatchesScope(tool.scope) || !tool.approvedAutoWrite?.(quote)) return false
          const { session } = resolveSessionBinding(writingSessionId(quote.request.scriptId))
          evaluateAutoWriteBudget(session, quote, `${session.id}:${tool.author.callId}`)
          return true
        }
        if (activeRemoteCall) return activeRemoteCall.approvedAutoWrite?.(quote) === true
        return false
      },
      withAutoOrigin: withBackgroundOrigin,
      autoWriteStamp(scriptId, route) {
        const { session } = resolveSessionBinding(writingSessionId(scriptId))
        const source = host.get('connections')?.sourceFor('llm') ?? 'byok'
        const price = route && resolveLiveChatModelPrice(host, route.provider, route.model)
        return JSON.stringify([session.id, source, price, canonicalDigest(knowledge.read(scriptId))])
      },
      async beforeAutoWriteStep(scope, step, origin) {
        await withBackgroundOrigin(origin, () => prepareModelsForStep(scope, step.scriptId, step.stageId, step.stepId))
      },
      checkAutoWriteBudget(_scope, quote, origin) {
        const policy = host.get('huaPolicy')
        if (!policy?.hasSessionBudget()) return
        const { session } = resolveSessionBinding(writingSessionId(quote.step.scriptId), origin)
        let decision: SpendDecision
        try {
          const key = origin.author === 'agent' ? `${origin.sessionId}:${origin.callId}` : undefined
          decision = policy.evaluate(session, 'playbook_auto_write', quote.ceiling, key)
        } catch (cause) {
          throw new PlaybookError('HUA_PLY_BUDGET_UNAVAILABLE', {}, { cause })
        }
        if (decision.kind === 'deny_budget') throw new PlaybookError('HUA_PLY_BUDGET_EXCEEDED')
      },
      onAutoWriteSettled(view) {
        const waiter = autoWriteWaiters.get(view.id)
        if (waiter) {
          autoWriteWaiters.delete(view.id)
          waiter(view)
        }
      },
      origin: resolveOrigin,
      resolveRoute,
      chains: {
        estimate(request, sessionId, stepModel) {
          if (request.chain !== 'screenplay' || !sessionId) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
          const { session, owner } = resolveSessionBinding(sessionId)
          return host.playbookChains.estimate(request, session, owner, stepModel)
        },
        get: id => host.chains.get(id),
        outcome: id => host.chains.outcome(id),
        findByKey: (scope, key) => host.chains.findByKey(scope, key),
        cancel: id => host.chains.cancel(id),
      },
      playbookChains: {
        run(playbookRunId, request, _owner, stepModel, preview, explicitOrigin, scriptId) {
          return withBackgroundOrigin(explicitOrigin ?? resolveOrigin(scriptId), () => {
            const { session, owner, toolCall } = resolveSessionBinding(writingSessionId(scriptId))
            const initiator = explicitOrigin ?? resolveOrigin(scriptId)
            const isAutoWriteStep = explicitOrigin !== undefined
            const chain = exitPlaybookRemoteContext(() => host.playbookChains.run(playbookRunId, request, {
              session,
              initiator,
              preview,
              ...(stepModel && { stepModel }),
              ...(owner ? { owner } : {}),
              ...(!isAutoWriteStep && toolCall ? { toolCall } : {}),
            }))
            if (chain.status !== 'running' || !chain.jobId) return chain
            if (initiator.author === 'person' || isAutoWriteStep) {
              void collectWritingJob(chain.jobId, session.id)
            }
            if (initiator.author === 'agent') {
              const detach = host.jobs.events.subscribe({ owner: session.id }, event => {
                if (event.type !== 'settled' || event.job.id !== chain.jobId) return
                detach()
                if (event.cause !== 'teardown') acknowledgeWritingNotice(host.huaDb, playbookRunId, session.id)
              })
            }
            return chain
          })
        },
        apply(playbookRunId, chainRunId, initiator, reviewedContent) {
          return host.playbookChains.apply(playbookRunId, chainRunId, initiator, reviewedContent)
        },
      },
    })

    async function prepareModelsForStep(
      scope: DocumentScope,
      scriptId: Quote['step']['scriptId'],
      stageId: Quote['step']['stageId'],
      stepId?: Quote['step']['stepId'],
    ): Promise<void> {
      if (!canAccess(scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      const view = runner.read(scriptId)
      if (!sameScope(scope, view.scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      const tool = getPlaybookToolInvocation()
      if (tool && isWritingSession(tool.author.sessionId) && tool.author.sessionId !== writingSessionId(scriptId)) {
        throw new PlaybookError('HUA_PLY_NOT_FOUND')
      }
      const sessionId = await sessions.ensure(scriptId)
      const { session, owner } = resolveSessionBinding(sessionId)
      try {
        await knowledge.prepare(scriptId, controller.signal)
        const stage = view.method.stages.find(item => item.id === stageId)
        const targets = stepId
          ? stage?.steps.filter(item => item.id === stepId) ?? []
          : stage?.steps ?? []
        const seenProviders = new Set<string>()
        for (const item of targets) {
          const requested = item.model
          if (requested && !seenProviders.has(requested.provider)) {
            seenProviders.add(requested.provider)
            const version = generation
            const llm = host.get('llm')
            const models = llm?.listProviders().some(p => p.id === requested.provider)
              ? await llm.listModels(requested.provider) : []
            if (generation !== version) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
            catalogs.set(requested.provider, new Set(models.map(m => m.id)))
          }
        }
        const preparedRoutes = new Set<string>()
        for (const item of targets.length ? targets : [undefined]) {
          const requested = item?.model
          const route = resolveRoute(scriptId, requested)
          const routeKey = `${route.mode}:${route.provider}/${route.model}`
          if (preparedRoutes.has(routeKey)) continue
          preparedRoutes.add(routeKey)
          await host.playbookChains.prepareModel(session, owner, route.mode === 'step' ? requested : undefined)
        }
      } catch (cause) {
        throw mapRunError(cause)
      }
    }

    mountCharacterJobs(host, async id => {
      const sessionId = writingSessionId(id)
      if (!lookupLiveSession(sessionId)) await sessions.ensure(id)
      const { session, owner } = resolveSessionBinding(sessionId)
      await host.playbookChains.prepareModel(session, owner)
    }, (id, job, request) => {
      const binding = resolveSessionBinding(writingSessionId(id), job.origin)
      const { session, owner } = binding
      const policy = host.get('huaPolicy')
      if (policy?.hasSessionBudget()) {
        const estimate = host.playbookChains.estimate(request, session, owner)
        if (estimate.currency === 'UNPRICED' || estimate.metrics.unpriced) throw new PlaybookError('HUA_PLY_BUDGET_UNAVAILABLE')
        let decision: SpendDecision
        try {
          decision = policy.evaluate(session, 'playbook_character_retry', estimate)
        } catch (cause) {
          throw new PlaybookError('HUA_PLY_BUDGET_UNAVAILABLE', {}, { cause })
        }
        if (decision.kind === 'deny_budget') throw new PlaybookError('HUA_PLY_BUDGET_EXCEEDED')
      }
      const run = exitPlaybookRemoteContext(() => host.playbookChains.run(job.runId, request, {
        ...binding, initiator: job.origin,
      }))
      if (run.status === 'running' && run.jobId) void collectWritingJob(run.jobId, session.id)
      return run
    }, controller.signal)

    const service: Playbooks = {
      ...runner,
      ensureSession: id => sessions.ensure(id),
      update(edit, change, author) {
        const view = runner.update(edit, change, author)
        if (change.kind === 'archive' || change.kind === 'unarchive') sessions.changed(edit.scriptId)
        return view
      },
      remove(edit) {
        runner.remove(edit)
        knowledge.remove(edit.scriptId)
        sessions.changed(edit.scriptId)
      },
      async listModels(scope) {
        if (!canAccess(scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
        const llm = host.get('llm')
        if (!llm) return []
        const groups = await Promise.allSettled(llm.listProviders().map(async provider => {
          const models = await llm.listModels(provider.id)
          return models.map(item => ({
            provider: provider.id, providerName: provider.name, model: item.id, name: item.name,
          }))
        }))
        return groups.flatMap(group => group.status === 'fulfilled' ? group.value : [])
      },
      async verifyWritingInputs(id, kind, requestId) {
        const find = kind === 'step' ? findRunByRequest : findAutoWriteByRequest
        if (host.huaDb.read(db => find(db, id, requestId))) return
        await knowledge.verify(id, controller.signal)
      },
      async prepareModel(scope, step) {
        await prepareModelsForStep(scope, step.scriptId, step.stageId, step.stepId)
      },
      async prepareAutoWrite(scope, request) {
        await prepareModelsForStep(scope, request.scriptId, request.stageId)
      },
      estimate(step) {
        const quote = runner.estimate(step)
        if (activeRemoteCall) {
          const peer = activePeers.get(activeRemoteCall.peerId)
          if (peer) {
            const view = runner.read(step.scriptId)
            recordPeerQuote(peer, view.scope, quote)
          }
        }
        return quote
      },
      estimateAutoWrite(request) {
        const quote = runner.estimateAutoWrite(request)
        if (activeRemoteCall) {
          const peer = activePeers.get(activeRemoteCall.peerId)
          if (peer) {
            const view = runner.read(request.scriptId)
            recordPeerAutoWriteQuote(peer, view.scope, quote)
          }
        }
        return quote
      },
      startAutoWrite(request, quoteId, requestId) {
        const tool = getPlaybookToolInvocation()
        const view = runner.startAutoWrite(request, quoteId, requestId)
        if (tool && view.state === 'running' && !autoWriteWaiters.has(view.id)) {
          const { session, toolCall } = resolveSessionBinding(writingSessionId(request.scriptId))
          exitPlaybookRemoteContext(() => {
            host.jobs.start({
              kind: 'hua-playbook-auto-write',
              owner: session.id,
              label: `playbook_auto_write ${view.id}`,
              ...(toolCall && { toolCall }),
              run() {
                const { promise: done, resolve } = Promise.withResolvers<JobOutcome>()
                let closed = false
                const finish = (outcome: JobOutcome) => {
                  if (closed) return
                  closed = true
                  controller.signal.removeEventListener('abort', onAbort)
                  autoWriteWaiters.delete(view.id)
                  resolve(outcome)
                }
                const onAbort = () => { finish({ status: 'failed', detail: 'teardown' }) }
                controller.signal.addEventListener('abort', onAbort, { once: true })
                autoWriteWaiters.set(view.id, settled => {
                  if (settled.terminal === 'cancelled') {
                    finish({ status: 'killed', detail: `${view.id} cancelled` })
                    return
                  }
                  if (settled.terminal === 'completed') {
                    finish({
                      status: 'completed',
                      detail: `第 ${String(settled.fromEpisode)}–${String(settled.toEpisode)} 集已完成（${String(settled.completedSteps)}/${String(settled.totalSteps)} 步）`,
                    })
                    return
                  }
                  if (settled.reason) {
                    finish({
                      status: 'failed',
                      detail: `${settled.reason} ${writingReasons[settled.reason]}（第 ${String(settled.position.episode ?? settled.fromEpisode)} 集），勿自动重试`,
                    })
                    return
                  }
                  finish({
                    status: settled.pauseReason === 'failed' || settled.pauseReason === 'outcome_unknown' ? 'failed' : 'completed',
                    detail: `停在第 ${String(settled.position.episode ?? settled.fromEpisode)} 集（${settled.pauseReason ?? 'paused'}，${String(settled.completedSteps)}/${String(settled.totalSteps)} 步），请核对状态，勿自动重试`,
                  })
                })
                const current = runner.reconcileAutoWrite?.(view.id)
                if (current && (current.terminal !== undefined || current.state !== 'running')) {
                  const waiter = autoWriteWaiters.get(view.id)
                  if (waiter) {
                    autoWriteWaiters.delete(view.id)
                    waiter(current)
                  }
                }
                return {
                  done,
                  cancel(reason) {
                    if (reason === 'owner disposed' || reason === 'jobs service disposed') {
                      finish({ status: 'failed', detail: 'teardown' })
                      return
                    }
                    try {
                      runner.stopAutoWrite(request.scriptId, view.id)
                    } catch (_error) {
                      // 停止失败时保持等待或以未知状态失败收尾。
                      finish({ status: 'failed', detail: `${view.id} 未确认停止，请核对状态` })
                    }
                  },
                }
              },
            })
          })
        }
        return view
      },
    }

    function resolveContext(peer: PeerScope): ResolvedPlaybookAccess | undefined {
      if (!isLiveOwnerPeer(peer)) return undefined
      activePeers.set(peer.id, peer)
      ensurePeerLedger(peer)
      return {
        scope: WRITING_SCOPE,
        canAccess: scope => isLiveOwnerPeer(peer) && scopeExists(scope),
        approved: quote => approvePeerQuote(peer, quote),
        approvedAutoWrite: quote => approvePeerAutoWriteQuote(peer, quote),
      }
    }

    host.provide('playbooks', service)
    new PlaybooksController(host, {
      service,
      resolveContext,
      runWithContext(remoteCtx, fn) {
        const previous = activeRemoteCall
        activeRemoteCall = remoteCtx
        try {
          return fn()
        } finally {
          activeRemoteCall = previous
        }
      },
    })
  })
}
