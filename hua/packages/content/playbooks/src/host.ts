/** 产品 Host 文字创作装配：接入真实画布域、CHN 工作台链、Peer 报价台账、工具花费凭据与单实例冷启动恢复。 */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JobId, JobToolCall } from '@deepseek-ai/dsh-jobs'
import { type Session, SessionId } from '@deepseek-ai/dsh-session'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import type { CanvasMeta } from '@hua/canvas'
import type {} from '@hua/canvas/selection'
import type {} from '@hua/chains'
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
import { acknowledgeWritingNotice } from './stored-runs.ts'
import { mapRunError } from './step-request.ts'
import { createPlaybookRunner } from './runner.ts'
import type { Quote, QuoteId, StepDefinition } from './types.ts'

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

interface PeerQuoteLedger {
  readonly quotes: Map<QuoteId, RecordedPeerQuote>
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

function scopeMatchesCanvas(canvas: CanvasMeta, scope: DocumentScope): boolean {
  return canvas.projectId
    ? scope.kind === 'project' && scope.id === canvas.projectId
    : scope.kind === 'canvas' && scope.id === canvas.id
}

function isLiveOwnerPeer(peer: PeerScope): boolean {
  return isOwnerPrincipal(peer.principal) && !peer.signal.aborted
}

/**
 * 在 CHN、DOC 与画布服务就绪后，向 Host 挂载唯一的 `ctx.playbooks` 实例（含单实例 `recoverOnStart: true`）与 `PlaybooksController`。
 * @param ctx - 已登记 `playbooks` 数据库迁移的 Host 上下文。
 */
export function mountPlaybooksHost(ctx: Context): void {
  ctx.inject(['canvas', 'documents', 'chains', 'playbookChains', 'jobs'], host => {
    const peerLedgers = new Map<string, PeerQuoteLedger>()
    const activePeers = new Map<string, PeerScope>()
    let activeRemoteCall: PlaybookRemoteContext | undefined
    const controller = new AbortController()

    host.effect(() => () => {
      controller.abort()
      for (const ledger of peerLedgers.values()) {
        ledger.detachAbort()
        ledger.quotes.clear()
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
      if (scope.kind === 'canvas') {
        const found = host.canvas.list().find(item => item.id === scope.id)
        return found !== undefined && found.projectId === undefined
      }
      return host.canvas.workspaces?.().some(item => item.projectId === scope.id)
        || host.canvas.list({ projectId: scope.id }).length > 0
    }

    function toolMatchesScope(scope: DocumentScope): boolean {
      const tool = getPlaybookToolInvocation()
      if (!tool || !sameScope(tool.scope, scope)) return false
      if (!tool.canvasId) {
        const session = tool.owner?.session ?? lookupLiveSession(tool.author.sessionId)?.session
        return scope.kind === 'project' && host.canvas.projectForSession?.(tool.author.sessionId, session?.header.cwd) === scope.id
      }
      const target = host.get('canvasSelection')?.active(tool.author.sessionId)
      const canvasId = target ?? host.canvas.canvasForSession(tool.author.sessionId)
      if (!canvasId || canvasId !== tool.canvasId) return false
      let meta: CanvasMeta
      try {
        meta = host.canvas.get(canvasId)
      } catch (_error) {
        // 画布不存在或已删除时拒绝该工具调用。
        return false
      }
      return meta.id === canvasId
        && (target === canvasId || meta.sessionId === tool.author.sessionId)
        && scopeMatchesCanvas(meta, scope)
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

    function resolveScopeCanvases(scope: DocumentScope): readonly CanvasMeta[] {
      if (scope.kind === 'canvas') {
        const found = host.canvas.list().find(item => item.id === scope.id && item.projectId === undefined)
        return found ? [found] : []
      }
      return host.canvas.list({ projectId: scope.id })
    }

    function resolveSessionBinding(scope: DocumentScope): ResolvedSessionBinding {
      const tool = getPlaybookToolInvocation()
      if (tool) {
        if (!toolMatchesScope(scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
        const owner = tool.owner ?? host.get('agents')?.get(tool.author.sessionId)
        const session = owner?.session ?? host.get('sessions')?.get(tool.author.sessionId)
        if (!session) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
        return {
          session,
          ...(owner ? { owner } : {}),
          ...(tool.toolCall ? { toolCall: tool.toolCall } : {}),
        }
      }
      if (activeRemoteCall && !activeRemoteCall.canAccess(scope)) {
        throw new PlaybookError('HUA_PLY_NOT_FOUND')
      }
      if (scope.kind === 'project') {
        const workspace = host.canvas.workspaces?.().find(item => item.projectId === scope.id)
        const writing = workspace && lookupLiveSession(SessionId(`writing-${scope.id}`))
        if (writing) return writing
        for (const id of workspace?.sessionIds ?? []) {
          const resolved = lookupLiveSession(id)
          if (resolved) return resolved
        }
      }
      const canvases = resolveScopeCanvases(scope)
      if (canvases.length === 0) throw new PlaybookError('HUA_PLY_NOT_FOUND')
      for (const canvas of canvases) {
        if (!canvas.sessionId) continue
        const resolved = lookupLiveSession(canvas.sessionId)
        if (resolved) return resolved
      }
      throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
    }

    // 同步报价和派发复核只接受本轮准备时查到的目录，连接变更后必须重新准备。
    const catalogs = new Map<string, Set<string>>()
    let generation = 0
    host.on('llm/adapters-updated', () => { generation++; catalogs.clear() })
    host.on('llm/models-updated', provider => { generation++; catalogs.delete(provider) })

    function resolveRoute(scope: DocumentScope, requested: StepDefinition['model']): NonNullable<Quote['route']> {
      if (requested) {
        const models = catalogs.get(requested.provider)
        if (!models) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
        if (models.has(requested.model)) return { ...requested, mode: 'step' }
      }
      const { session, owner } = resolveSessionBinding(scope)
      const selected = owner?.model.current() ?? session.requestHeader()?.config
      if (!selected?.provider || !selected.model) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
      return { provider: selected.provider, model: selected.model, mode: requested ? 'fallback' : 'work' }
    }

    function currentRoute(scope: DocumentScope, quote: Quote): { session: Session; stamp: RouteStamp } | undefined {
      let binding: ResolvedSessionBinding
      try {
        binding = resolveSessionBinding(scope)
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
      const onAbort = (): void => {
        quotes.clear()
        peerLedgers.delete(peer.id)
        activePeers.delete(peer.id)
      }
      peer.signal.addEventListener('abort', onAbort, { once: true })
      const ledger: PeerQuoteLedger = {
        quotes,
        detachAbort: () => { peer.signal.removeEventListener('abort', onAbort) },
      }
      peerLedgers.set(peer.id, ledger)
      return ledger
    }

    function recordPeerQuote(peer: PeerScope, scope: DocumentScope, quote: Quote): void {
      if (!isLiveOwnerPeer(peer)) return
      const route = currentRoute(scope, quote)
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
      const route = currentRoute(recorded.scope, quote)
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

    function resolveOrigin(): TaskInitiator {
      const tool = getPlaybookToolInvocation()
      if (tool) {
        if (!toolMatchesScope(tool.scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
        return tool.author
      }
      if (activeRemoteCall) return activeRemoteCall.author
      throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
    }

    const runner = createPlaybookRunner({
      ctx: host,
      database: host.huaDb,
      documents: host.documents,
      logger: host.logger('hua-playbooks'),
      recoverOnStart: true,
      canAccess,
      approved(quote) {
        const tool = getPlaybookToolInvocation()
        if (tool) return toolMatchesScope(tool.scope) && tool.approved(quote)
        if (activeRemoteCall) return activeRemoteCall.approved?.(quote) === true
        return false
      },
      origin: resolveOrigin,
      resolveRoute,
      chains: {
        estimate(request, _sessionId, stepModel) {
          if (request.chain !== 'screenplay') throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
          const { session, owner } = resolveSessionBinding(request.scope)
          return host.playbookChains.estimate(request, session, owner, stepModel)
        },
        get: id => host.chains.get(id),
        outcome: id => host.chains.outcome(id),
        findByKey: (scope, key) => host.chains.findByKey(scope, key),
        cancel: id => host.chains.cancel(id),
      },
      playbookChains: {
        run(playbookRunId, request, _owner, stepModel, preview) {
          const { session, owner, toolCall } = resolveSessionBinding(request.scope)
          const initiator = resolveOrigin()
          const chain = exitPlaybookRemoteContext(() => host.playbookChains.run(playbookRunId, request, {
            session,
            initiator,
            preview,
            ...(stepModel && { stepModel }),
            ...(owner ? { owner } : {}),
            ...(toolCall ? { toolCall } : {}),
          }))
          if (chain.status !== 'running' || !chain.jobId) return chain
          if (initiator.author === 'person') void collectWritingJob(chain.jobId, session.id)
          else {
            const detach = host.jobs.events.subscribe({ owner: session.id }, event => {
              if (event.type !== 'settled' || event.job.id !== chain.jobId) return
              detach()
              if (event.cause !== 'teardown') acknowledgeWritingNotice(host.huaDb, playbookRunId, session.id)
            })
          }
          return chain
        },
        apply(playbookRunId, chainRunId, initiator) {
          return host.playbookChains.apply(playbookRunId, chainRunId, initiator)
        },
      },
    })

    const service: Playbooks = {
      ...runner,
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
      async prepareModel(scope, step) {
        if (!canAccess(scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
        const { session, owner } = resolveSessionBinding(scope)
        try {
          const view = runner.read(step.scriptId)
          if (!sameScope(scope, view.scope)) throw new PlaybookError('HUA_PLY_NOT_FOUND')
          const requested = view.method.stages.find(stage => stage.id === step.stageId)
            ?.steps.find(item => item.id === step.stepId)?.model
          if (requested) {
            const version = generation
            const llm = host.get('llm')
            const models = llm?.listProviders().some(item => item.id === requested.provider)
              ? await llm.listModels(requested.provider) : []
            if (generation !== version) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
            catalogs.set(requested.provider, new Set(models.map(item => item.id)))
          }
          const route = resolveRoute(scope, requested)
          await host.playbookChains.prepareModel(session, owner, route.mode === 'step' ? requested : undefined)
        } catch (cause) {
          throw mapRunError(cause)
        }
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
    }

    function resolveContext(peer: PeerScope): ResolvedPlaybookAccess | undefined {
      if (!isLiveOwnerPeer(peer)) return undefined
      activePeers.set(peer.id, peer)
      ensurePeerLedger(peer)
      return {
        canAccess: scope => isLiveOwnerPeer(peer) && scopeExists(scope),
        approved: quote => approvePeerQuote(peer, quote),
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
