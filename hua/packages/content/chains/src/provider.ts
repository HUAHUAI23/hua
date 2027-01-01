/** 本机单链服务。预览只有同步编译路径，模型派发必须另行绑定审批。 */
import { isWritingSession, WRITING_SCOPE } from '@hua/documents/types'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@hua/canvas/selection'
import {
  formatChatModelKey,
  LlmModelPricingError,
  resolveChatModelRuntime,
  resolveChatModelRuntimeSync,
  resolveLiveChatModelPrice,
} from '@hua/connections'
import type { TaskInitiator } from '@hua/contracts'
import type { CanvasId } from '@hua/ids'
import type {} from '@hua/policy'
import { recordUsage } from '@hua/usage'
import { applyStoredCandidate, recoverStoredApplications, type ChainApplicationHost } from './apply.ts'
import { compileDraft } from './chains/shots-compile/chain.ts'
import type { Chains, PlaybookRunId } from './contract.ts'
import { ChainError } from './errors.ts'
import type { ChainPreview, ChainSpend, PlaybookChainBinding, PlaybookChainHost } from './host.ts'
import { extractionContext, resolveContext, type ChainInputServices } from './input.ts'
import { localChains } from './local.ts'
import { prepareScreenplayQuote, type ChainLimits, type ChainPrice, type ChainPricing } from './quote.ts'
import type { ChainRequest, ChainRunId } from './requests.ts'
import type { Selection } from './results.ts'
import { createSpendHandler, normalizeChainSpendConfig, type ChainSpendConfig, type Routes } from './spend.ts'
import type { StoredChainRun } from './store.ts'
import { fingerprint, requestHash } from './stored-input.ts'
import { workUnits } from './work-units.ts'

const compilerVersion = 'hua-1'

function checkCanvas(ctx: Context, request: ChainRequest, id: CanvasId) {
  const canvas = ctx.canvas.get(id)
  const { scope } = request
  if (canvas.id !== id
    || (canvas.projectId ? scope.kind !== 'project' || scope.id !== canvas.projectId : scope.kind !== 'canvas' || scope.id !== id)
    || (request.chain === 'shots_compile' && request.intent.canvasId !== id)) throw new ChainError('HUA_CHAIN_FORBIDDEN')
  return canvas
}

function authorize(ctx: Context, request: ChainRequest, sessionId: SessionId | undefined) {
  const target = sessionId && ctx.get('canvasSelection')?.active(sessionId)
  const id = target || (sessionId && ctx.canvas.canvasForSession(sessionId))
  if (!id) throw new ChainError('HUA_CHAIN_FORBIDDEN')
  const canvas = checkCanvas(ctx, request, id)
  if (!target && canvas.sessionId !== sessionId) throw new ChainError('HUA_CHAIN_FORBIDDEN')
  return id
}

// 文字创作可以只有工作区会话。分镜编译等画布链仍须核验实际目标。
function authorizeWriting(ctx: Context, request: ChainRequest, sessionId: SessionId, cwd?: string) {
  if (isWritingSession(sessionId)) {
    if (request.chain !== 'screenplay' || request.scope.kind !== 'project' || request.scope.id !== WRITING_SCOPE.id) {
      throw new ChainError('HUA_CHAIN_FORBIDDEN')
    }
    return {}
  }
  const bound = ctx.canvas.projectForSession?.(sessionId)
  const project = bound ?? (cwd === undefined ? undefined : ctx.canvas.projectForSession?.(sessionId, cwd))
  if (project) {
    if (request.chain !== 'screenplay' || request.scope.kind !== 'project' || request.scope.id !== project) {
      throw new ChainError('HUA_CHAIN_FORBIDDEN')
    }
    const selected = ctx.get('canvasSelection')?.active(sessionId)
    if (selected) checkCanvas(ctx, request, selected)
    return {
      ...(!bound && { writingByCwd: true as const }),
      ...(selected && selected !== ctx.canvas.canvasForSession(sessionId) && { canvasId: selected }),
    }
  }
  const canvasId = authorize(ctx, request, sessionId)
  return ctx.canvas.canvasForSession(sessionId) === canvasId ? {} : { canvasId }
}

// 后台结算和冷启动只复核当时的授权目标，不使用其他工具调用当前选中的画布。
function authorizeStoredWriting(ctx: Context, { request, basis, sessionId }: StoredChainRun) {
  if (isWritingSession(sessionId)) {
    authorizeWriting(ctx, request, sessionId)
    return
  }
  if (basis?.canvasId) checkCanvas(ctx, request, basis.canvasId)
  const { scope } = request
  if (scope.kind === 'project') {
    const project = ctx.canvas.projectForSession?.(sessionId)
    if (project === scope.id) return
    if (project) throw new ChainError('HUA_CHAIN_FORBIDDEN')
    if (basis?.writingByCwd) {
      if (ctx.canvas.workspaces?.().some(item => item.projectId === scope.id)) return
      throw new ChainError('HUA_CHAIN_FORBIDDEN')
    }
  }
  if (basis?.canvasId) return
  const main = ctx.canvas.canvasForSession(sessionId)
  if (!main || checkCanvas(ctx, request, main).sessionId !== sessionId) throw new ChainError('HUA_CHAIN_FORBIDDEN')
}

function authorizeCard(ctx: Context, entry: StoredChainRun, sessionId: SessionId) {
  const { request, initiator, basis } = entry
  if (entry.sessionId !== sessionId || initiator.author !== 'agent' || initiator.sessionId !== sessionId) {
    throw new ChainError('HUA_CHAIN_FORBIDDEN')
  }
  const id = request.scope.kind === 'canvas' ? request.scope.id : basis?.canvasId ?? entry.run.targetCanvasId
  // 旧项目记录没有保存画布，只允许沿用原主会话绑定。
  if (!id) {
    const main = ctx.canvas.canvasForSession(sessionId)
    if (!main || checkCanvas(ctx, request, main).sessionId !== sessionId) throw new ChainError('HUA_CHAIN_FORBIDDEN')
    return
  }
  checkCanvas(ctx, request, id)
}

function resources(ctx: Context): NonNullable<ChainInputServices['shotResources']> {
  return (_scope, { canvasId, uploads = [] }) => {
    if (!uploads.length) return { voices: [] }
    const nodes = ctx.canvas.read(canvasId).nodes
    const uploadKinds = uploads.map(id => {
      for (const { data } of nodes) {
        if (data.nodeType === 'local_upload' && data.media?.mediaObjectId === id) return data.media.kind
      }
      throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE')
    })
    return { voices: [], uploadKinds }
  }
}

/** 在 Cordis 注入域内捕获持久服务，运行和应用均复核画布归属。 */
export function createChains(ctx: Context, routesOrConfig: Routes | ChainSpendConfig = []): {
  chains: Chains
  chainPreview: ChainPreview
  chainSpend: ChainSpend
  playbookChains: PlaybookChainHost
} {
  const spendConfig = normalizeChainSpendConfig(routesOrConfig)
  const store = ctx.chainStore
  const jobs = ctx.chainJobs
  const readers = {
    documents: ctx.documents, storyAssets: ctx.storyAssets, styleProfiles: ctx.styleProfiles,
    generation: ctx.generation, shotResources: resources(ctx),
  }

  function access(id: ChainRunId) {
    const entry = store.get(id)
    if (entry.playbookRunId) authorizeStoredWriting(ctx, entry)
    else authorize(ctx, entry.request, entry.sessionId)
    return entry
  }

  function applicationHost(entry: StoredChainRun, expectedOwner?: PlaybookRunId): ChainApplicationHost {
    const { request, basis, sessionId } = entry
    return {
      authorize(input, caller, owner) {
        if (owner !== expectedOwner) throw new ChainError('HUA_CHAIN_FORBIDDEN')
        if (!owner && caller.author === 'person' && entry.initiator.author === 'agent') {
          authorizeCard(ctx, entry, sessionId)
        } else if (owner) {
          if (caller.author === 'agent' && caller.sessionId !== sessionId) authorizeWriting(ctx, input, caller.sessionId)
          else authorizeStoredWriting(ctx, entry)
        } else {
          authorize(ctx, input, caller.author === 'agent' ? caller.sessionId : sessionId)
        }
      },
      verify: () => undefined,
      context() {
        if (request.chain === 'assets_extract' && basis?.extraction) {
          return extractionContext(request, { ...readers, chains }, basis.extraction)
        }
        const { context } = resolveContext(request, { ...readers, chains })
        if (request.chain === 'shots_compile' && basis?.canvasFingerprint !== ctx.canvas.fingerprint(request.intent.canvasId)) {
          throw new ChainError('HUA_CHAIN_STALE_INPUT')
        }
        if (basis?.contextHash !== fingerprint(context)) throw new ChainError('HUA_CHAIN_STALE_INPUT')
        return context
      },
      targets: {
        ...readers,
        // 整份引用快照和原文已经通过摘要复核，沿用该节点按文本状态解析的绑定。
        resolveBinding: (_request, _item, key, node) => node.bindings.find(b => b.refKeys.includes(key))?.mediaObjectId,
        insertPlan(canvasId, graph, planRunId) {
          if (!ctx.canvas.insertPlan || !basis?.canvasFingerprint) throw new ChainError('HUA_CHAIN_PLAN_BLOCKED')
          return ctx.canvas.insertPlan(canvasId, {
            canvasId, scope: request.scope, graph, expectedFingerprint: basis.canvasFingerprint,
          }, { author: 'plan', planRunId })
        },
      },
    }
  }

  function draft(request: ChainRequest<'shots_compile'>) {
    localChains.resolve(request.chain, request.locale)
    workUnits(request)
    const doc = readers.documents.list(request.scope, { kind: 'storyboard' })
      .find(item => item.id === request.intent.storyboard.documentId)
    if (!doc) throw new ChainError('HUA_CHAIN_FORBIDDEN')
    if (doc.currentVersion !== request.intent.storyboard.version) throw new ChainError('HUA_CHAIN_STALE_INPUT')
    const { context } = resolveContext(request, { ...readers, chains })
    const result = compileDraft(request, context, compilerVersion)
    if (result.status !== 'succeeded') throw new ChainError('HUA_CHAIN_INVALID_INPUT', { diagnostics: result.diagnostics })
    return { result, context }
  }

  function preview(request: ChainRequest<'shots_compile'>, sessionId: SessionId, initiator: TaskInitiator) {
    authorize(ctx, request, sessionId)
    const prior = store.findByKey(request.scope, request.idempotencyKey)
    if (prior) {
      if (!prior.basis?.draft || requestHash(prior) !== requestHash({ ...prior, request })) {
        throw new ChainError('HUA_CHAIN_KEY_CONFLICT')
      }
      return prior.run
    }
    const { context, result } = draft(request)
    const basis = {
      draft: true as const, contextHash: fingerprint(context),
      canvasFingerprint: ctx.canvas.fingerprint(request.intent.canvasId),
    }
    const { run, created } = store.saveDraft({
      request, initiator, basis, packDigest: fingerprint({ compilerVersion }),
    }, sessionId, result, compilerVersion)
    if (created) ctx.emit('hua/chains/settled', {
      runId: run.id, scope: run.scope, seq: run.seq, state: 'succeeded', resultKind: 'plan',
    })
    return run
  }

  function applyDirect(entry: StoredChainRun, selection: Selection, origin: TaskInitiator) {
    const host = applicationHost(entry)
    recoverStoredApplications(store, host, entry.run.id)
    return applyStoredCandidate(store, host, entry.run.id, selection, origin)
  }

  const chains: Chains = {
    agentCard(sessionId, id) {
      const entry = store.get(id)
      if (entry.initiator.author !== 'agent' || entry.playbookRunId) return undefined
      authorizeCard(ctx, entry, sessionId)
      return {
        run: entry.run,
        outcome: () => store.outcome(id),
        apply: selection => applyDirect(entry, selection, { author: 'person' }),
      }
    },
    list: () => localChains.list(),
    estimate(request, sessionId) {
      authorize(ctx, request, sessionId)
      if (request.chain !== 'shots_compile') throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
      return draft(request).result.usage
    },
    run(request, owner, sessionId) {
      if (owner || !sessionId || request.chain !== 'shots_compile') throw new ChainError('HUA_CHAIN_APPROVAL_REQUIRED')
      return preview(request, sessionId, { author: 'person' })
    },
    get(id, writingSession) {
      const entry = access(id)
      if (writingSession && (!entry.playbookRunId || entry.sessionId !== writingSession)) {
        throw new ChainError('HUA_CHAIN_FORBIDDEN')
      }
      return entry.run
    },
    findByKey(scope, key) {
      const entry = store.findByKey(scope, key)
      return entry && access(entry.run.id).run
    },
    outcome(id) {
      access(id)
      return store.outcome(id)
    },
    cancel(id) {
      access(id)
      return jobs.cancel(id)
    },
    apply(id, selection, origin) {
      return applyDirect(access(id), selection, origin)
    },
  }
  for (const pendingId of store.pendingApplicationRuns()) {
    try {
      const entry = store.get(pendingId)
      recoverStoredApplications(store, applicationHost(entry, entry.playbookRunId), pendingId)
    } catch (cause) {
      ctx.logger('hua-chains').warn('冷启动补记待确认链应用回执失败', { runId: pendingId, cause })
    }
  }
  const modelLimits = { maxInputTokens: spendConfig.maxInputTokens, maxOutputTokens: spendConfig.maxTokens }
  function screenplaySelection(session: Session, owner?: Agent, stepModel?: PlaybookChainBinding['stepModel']) {
    const current = () => stepModel ?? (owner ?? ctx.get('agents')?.get(session.id))?.model.current()
      ?? session.requestHeader()?.config
    const selected = current()
    const explicit = spendConfig.routes.find(row => row.provider === selected?.provider && row.model === selected.model)

    return { current, selected, explicit }
  }

  function selectScreenplayRoute(session: Session, owner?: Agent, stepModel?: PlaybookChainBinding['stepModel']) {
    const { current, selected, explicit } = screenplaySelection(session, owner, stepModel)
    const promptPacks = ctx.get('promptPacks')
    let provider: string
    let modelId: string
    let livePrice: () => ChainPrice | undefined
    let limits: ChainLimits
    let model: LlmResolvedModelInfo
    let messageOverheadTokens: number

    if (explicit) {
      if (!promptPacks) {
        throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', {
          model: formatChatModelKey(explicit.provider, explicit.model),
        })
      }
      provider = explicit.provider
      modelId = explicit.model
      livePrice = () => explicit.price
      limits = explicit.limits
      messageOverheadTokens = explicit.messageOverheadTokens
      model = {
        provider: explicit.provider,
        id: explicit.model,
        name: explicit.model,
        inputModalities: ['text'],
      }
    } else {
      let resolved
      try {
        resolved = resolveChatModelRuntimeSync(ctx, selected, modelLimits)
      } catch (error) {
        if (error instanceof LlmModelPricingError) {
          throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', {
            ...(error.modelKey ? { model: error.modelKey } : {}),
            priceMissing: error.code === 'HUA_LLM_PRICE_UNAVAILABLE',
            cause: error,
          })
        }
        throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', { cause: error })
      }
      if (!promptPacks) {
        throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', { model: resolved.modelKey })
      }
      provider = resolved.provider
      modelId = resolved.model
      limits = {
        maxRepairs: spendConfig.maxRepairs,
        maxInputTokens: resolved.limits.maxInputTokens,
        maxTokens: resolved.limits.maxOutputTokens,
      }
      messageOverheadTokens = spendConfig.messageOverheadTokens
      model = resolved.info
      livePrice = () => resolveLiveChatModelPrice(ctx, provider, modelId, limits.maxInputTokens)?.price
    }

    if (!livePrice() && ctx.get('huaPolicy')?.hasSessionBudget()) {
      throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', { model: formatChatModelKey(provider, modelId), priceMissing: true })
    }
    const pricing: ChainPricing = {
      price: item => item.provider === provider && item.id === modelId ? livePrice() : undefined,
      inputTokens(input) {
        return Buffer.byteLength(JSON.stringify(input)) + (input.messages.length + 1) * messageOverheadTokens
      },
    }
    return { provider, modelId, limits, pricing, model, promptPacks, current }
  }
  const playbookChains: PlaybookChainHost = {
    async prepareModel(session, owner, stepModel) {
      const { selected, explicit } = screenplaySelection(session, owner, stepModel)
      if (explicit) return
      try {
        await resolveChatModelRuntime(ctx, selected, modelLimits)
      } catch (cause) {
        throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', { cause })
      }
    },
    estimate(request, session, owner, stepModel) {
      authorizeWriting(ctx, request, session.id, session.header.cwd)
      const { limits, pricing, model, promptPacks } = selectScreenplayRoute(session, owner, stepModel)
      return prepareScreenplayQuote({ request, initiator: { author: 'person' } }, {
        ...pricing,
        session,
        ...(owner && { owner }),
        limits,
        model,
        protocols: localChains.resolve('screenplay', request.locale).protocols,
        services: { ...readers, promptPacks, chains },
      }).estimate
    },
    run(playbookRunId, request, { session, initiator, owner, toolCall, stepModel, preview }) {
      const target = authorizeWriting(ctx, request, session.id, session.header.cwd)
      const prior = store.findByKey(request.scope, request.idempotencyKey)
      if (prior) {
        if (prior.playbookRunId !== playbookRunId || requestHash(prior) !== requestHash({ ...prior, request, playbookRunId })) {
          throw new ChainError('HUA_CHAIN_KEY_CONFLICT')
        }
        return prior.run
      }
      const llm = ctx.get('llm')
      const sessions = ctx.get('sessions')
      const connections = ctx.get('connections')
      if (!llm || !sessions || !connections || !ctx.get('huaUsage')) {
        throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')
      }
      const { provider, modelId, limits, pricing, model, promptPacks, current } = selectScreenplayRoute(session, owner, stepModel)
      const source = connections.sourceFor('llm')
      const { context } = resolveContext(request, { ...readers, chains })
      const basis = { contextHash: fingerprint(context), ...target }
      const quote = prepareScreenplayQuote({ request, initiator, playbookRunId, basis }, {
        ...pricing,
        session,
        ...(owner && { owner }),
        limits,
        model,
        protocols: localChains.resolve('screenplay', request.locale).protocols,
        services: { ...readers, promptPacks, chains },
      })
      const checkRoute = () => {
        const active = current()
        if (active?.provider !== provider || active.model !== modelId || connections.sourceFor('llm') !== source) {
          throw new ChainError('HUA_CHAIN_APPROVAL_REQUIRED')
        }
      }
      return jobs.run(quote.input, {
        sessionId: session.id,
        ...(owner && { owner }),
        ...(toolCall && { toolCall }),
        registry: localChains,
        currency: quote.price?.currency ?? 'unknown',
        model: {
          ctx: { llm, sessions },
          session,
          source,
          recordUsage: usage => { recordUsage(ctx, usage) },
          ...(preview && { preview }),
          ...(quote.price ? {
            quote,
            policy: {
              ...pricing,
              approval() {
                checkRoute()
                return { digest: quote.digest, ...quote.estimate }
              },
            },
          } : {
            conversation: true,
            quote,
            policy: { ...pricing, checkRoute },
          }),
        },
      })
    },
    apply(playbookRunId, id, origin, reviewedContent) {
      const host = applicationHost(access(id), playbookRunId)
      recoverStoredApplications(store, host, id)
      const receipt = applyStoredCandidate(store, host, id, { kind: 'all' }, origin, playbookRunId, reviewedContent)
      if (receipt.kind !== 'document') throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
      return receipt
    },
  }
  function adjustDurations(sessionId: SessionId, id: ChainRunId, expected?: ChainRequest<'shots_compile'>) {
    const entry = store.get(id)
    const { request, basis, run } = entry
    if (entry.sessionId !== sessionId || request.chain !== 'shots_compile' || !basis?.draft || run.application !== 'direct') {
      throw new ChainError('HUA_CHAIN_FORBIDDEN')
    }
    if (!expected && entry.initiator.author === 'agent') authorizeCard(ctx, entry, sessionId)
    else authorize(ctx, request, sessionId)
    if (expected && fingerprint({ ...expected, idempotencyKey: request.idempotencyKey }) !== fingerprint(request)) {
      throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    }
    const saved = store.outcome(id)
    if (saved?.status !== 'succeeded' || saved.candidate.chain !== 'shots_compile') throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    const durations = new Map(saved.candidate.graph.items.flatMap(({ identity, report }) =>
      report.durationSeconds && report.adjustments.some(a => a.code === 'duration_clamped')
        ? [[identity.shotId, report.durationSeconds] as const] : []))
    if (!durations.size) return run

    const { context, result } = draft(request)
    if (basis.contextHash !== fingerprint(context) || basis.canvasFingerprint !== ctx.canvas.fingerprint(request.intent.canvasId)
      || fingerprint(result.candidate) !== fingerprint(saved.candidate)) throw new ChainError('HUA_CHAIN_STALE_INPUT')
    const adjusted = compileDraft(request, context, compilerVersion, durations)
    if (adjusted.status !== 'succeeded' || adjusted.candidate.chain !== 'shots_compile') throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
    const next = store.adjustDraft(run, adjusted.candidate.graph, compilerVersion)
    ctx.emit('hua/chains/plan-adjusted', { runId: id, scope: next.scope, seq: next.seq })
    return next
  }

  const chainPreview: ChainPreview = {
    adjustDurations,
    preview(request, origin, adjustRunId) {
      const run = adjustRunId ? adjustDurations(origin.sessionId, adjustRunId, request) : preview(request, origin.sessionId, origin)
      return { run, planId: store.planId(run.id) }
    },
  }
  const chainSpend = createSpendHandler(ctx, spendConfig, {
    ...readers, chains,
  }, compilerVersion, (request, sessionId) => authorize(ctx, request, sessionId))
  return { chains, chainPreview, chainSpend, playbookChains }
}
