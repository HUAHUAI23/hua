/** 本机单链服务。预览只有同步编译路径，模型派发必须另行绑定审批。 */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { episodeSectionTitle } from '@hua/canvas'
import type { TaskInitiator } from '@hua/contracts'
import { applyStoredCandidate, recoverStoredApplications, type ChainApplicationHost } from './apply.ts'
import { compileDraft } from './chains/shots-compile/chain.ts'
import type { Chains } from './contract.ts'
import { ChainError } from './errors.ts'
import type { ChainPreview, ChainSpend } from './host.ts'
import { extractionContext, resolveContext, type ChainInputServices } from './input.ts'
import { localChains } from './local.ts'
import type { ChainRequest, ChainRunId } from './requests.ts'
import { createSpendHandler, type Routes } from './spend.ts'
import { fingerprint, requestHash } from './stored-input.ts'
import { workUnits } from './work-units.ts'

const compilerVersion = 'hua-1'

function authorize(ctx: Context, request: ChainRequest, sessionId: SessionId | undefined) {
  const id = sessionId && ctx.canvas.canvasForSession(sessionId)
  if (!id) throw new ChainError('HUA_CHAIN_FORBIDDEN')
  const canvas = ctx.canvas.get(id)
  const { scope } = request
  if (canvas.id !== id || canvas.sessionId !== sessionId
    || (canvas.projectId ? scope.kind !== 'project' || scope.id !== canvas.projectId : scope.kind !== 'canvas' || scope.id !== id)
    || (request.chain === 'shots_compile' && request.intent.canvasId !== id)) throw new ChainError('HUA_CHAIN_FORBIDDEN')
  return canvas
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
export function createChains(ctx: Context, routes: Routes): {
  chains: Chains
  chainPreview: ChainPreview
  chainSpend: ChainSpend
} {
  const store = ctx.chainStore
  const jobs = ctx.chainJobs
  const readers = {
    documents: ctx.documents, storyAssets: ctx.storyAssets, styleProfiles: ctx.styleProfiles,
    generation: ctx.generation, shotResources: resources(ctx),
  }

  function access(id: ChainRunId) {
    const entry = store.get(id)
    authorize(ctx, entry.request, entry.sessionId)
    return entry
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

  const chains: Chains = {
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
    get: id => access(id).run,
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
      const { request, basis, sessionId } = access(id)
      const host: ChainApplicationHost = {
        authorize(input, caller) {
          authorize(ctx, input, caller.author === 'agent' ? caller.sessionId : sessionId)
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
            const episodeId = request.chain === 'shots_compile' ? request.intent.episodeId : undefined
            const target = episodeId && { kind: 'episode_shots' as const, episodeId }
            return ctx.canvas.insertPlan(canvasId, {
              canvasId, scope: request.scope, graph, expectedFingerprint: basis.canvasFingerprint,
              ...(target && { section: { target, title: episodeSectionTitle(target, request.locale) } }),
            }, { author: 'plan', planRunId })
          },
        },
      }
      recoverStoredApplications(store, host, id)
      return applyStoredCandidate(store, host, id, selection, origin)
    },
  }
  const chainPreview: ChainPreview = {
    preview(request, origin) {
      const run = preview(request, origin.sessionId, origin)
      return { run, planId: store.planId(run.id) }
    },
  }
  const chainSpend: ChainSpend = {
    prepareSpend: createSpendHandler(ctx, routes, {
      ...readers, chains,
    }, compilerVersion, (request, sessionId) => authorize(ctx, request, sessionId)),
  }
  return { chains, chainPreview, chainSpend }
}
