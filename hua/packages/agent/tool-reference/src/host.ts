/** 整个 Host 共用一次分析对账、采样缓存与活动作业表。 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@hua/canvas'
import {
  listVisionChatModels,
  LlmModelPricingError,
  parseChatModelKey,
  resolveChatModelRoute,
} from '@hua/connections'
import type { DocumentScope } from '@hua/documents'
import { ReferenceVideoError, type AnalysisInput } from '@hua/reference-video'
import * as local from '@hua/reference-video-local'
import { recordUsageInTransaction } from '@hua/usage'

export const name = 'hua-reference-host'
export const inject = [
  'canvas', 'documents', 'mediaStore', 'mediaDerive', 'ffmpeg', 'storyAssets', 'huaDb',
  'jobs', 'attachments', 'llm', 'sessions', 'huaPolicy', 'huaUsage', 'connections',
]

const count = () => Schema.number().min(1).step(1).required()
/** 每条可外发的路由都必须有明确的计价上界。显式 routes 优先覆盖，未配置时按统一模型价格与上限加默认采样预算解析。 */
export const Config = Schema.object({
  routes: Schema.array(Schema.object({
    provider: Schema.string().required(), model: Schema.string().required(),
    maxFrames: count(), maxOutputTokens: count(), tokensPerFrame: count(), messageOverheadTokens: count(),
    currency: Schema.union(['CNY', 'USD']).required(),
    inputPerMillion: Schema.number().min(0).required(), outputPerMillion: Schema.number().min(0).required(),
  })).default([]),
  maxFrames: Schema.number().min(2).step(1).default(8),
  maxOutputTokens: Schema.number().min(1).step(1).default(4_096),
  tokensPerFrame: Schema.number().min(1).step(1).default(1_024),
  messageOverheadTokens: Schema.number().min(1).step(1).default(32),
})

type Invocation = Partial<Pick<ToolExecution, 'callId' | 'rootCallId'>> & {
  session: NonNullable<ToolExecution['agent']>['session']
  route?: local.VisionRoute
  quotaSource?: 'byok' | 'cloud'
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    referenceTools: ReturnType<typeof runtime>
  }
}

function runtime(ctx: Context, config: ReturnType<typeof Config>) {
  const calls = new AsyncLocalStorage<Invocation>()
  function call() {
    const invocation = calls.getStore()
    if (!invocation) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    return invocation
  }

  function canvas() {
    const { session } = call()
    const id = ctx.canvas.canvasForSession(session.id)
    if (!id) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    const meta = ctx.canvas.get(id)
    if (meta.id !== id || meta.sessionId !== session.id) throw new ReferenceVideoError('HUA_REF_NOT_FOUND')
    return meta
  }

  function current(): DocumentScope {
    const { id, projectId } = canvas()
    return projectId ? { kind: 'project', id: projectId } : { kind: 'canvas', id }
  }

  const storage = local.createReferenceStorage(ctx, {
    current,
    canReadMedia(scope, id) {
      const canvases = scope.kind === 'project' ? ctx.canvas.list({ projectId: scope.id }) : [canvas()]
      return canvases.some(item => ctx.canvas.read(item.id).nodes.some(({ data }) =>
        (data.nodeType === 'local_upload' && data.media?.mediaObjectId === id)
        || (data.nodeType === 'video_generation' && data.mediaView.versions.some(version => version.mediaIds.includes(id)))))
    },
  })
  ctx.effect(() => ctx.huaUsage.registerReservations(local.readReferenceReservations), 'reference reservations')
  const analysis = local.createReferenceAnalysis(ctx, {
    huaDb: ctx.huaDb, jobs: ctx.jobs, attachments: ctx.attachments, llm: ctx.llm,
    sessions: ctx.sessions, huaPolicy: ctx.huaPolicy, logger: ctx.logger(name),
  }, storage, {
    current, session: () => call().session,
    toolCall: () => {
      const { callId, rootCallId } = call()
      return callId && rootCallId ? { callId, rootCallId } : undefined
    },
  }, key => {
    const { route, quotaSource } = call()
    if (route && key === `${route.model.provider}/${route.model.id}` && quotaSource === ctx.connections.sourceFor('llm')) return route
  }, {
    accounting: {
      quotaSource() {
        const { quotaSource } = call()
        if (!quotaSource) throw new ReferenceVideoError('HUA_REF_APPROVAL_REQUIRED')
        return quotaSource
      },
      record(db, { runId, sessionId, model, source, state, usage, latencyMs }) {
        recordUsageInTransaction(db, {
          callRef: `reference:${runId}`, operation: 'llm', sessionId, source, modelKey: model,
          currency: usage.currency, costRef: usage.actualAmount, latencyMs,
          metric: 'token', quantity: usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
          outcome: usage.unknownSpend || state === 'interrupted' ? 'unknown' : state,
        })
      },
    },
  })
  ctx.effect(() => () => { analysis.dispose() }, 'reference analysis jobs')
  ctx.provide('referenceVideo', { ...storage, ...analysis })

  async function invoke<T>(exec: ToolExecution, run: (scope: DocumentScope) => T): Promise<Awaited<T>> {
    if (!exec.agent) throw new ToolArgsError(['请先绑定画布会话。'])
    const { agent, callId, rootCallId } = exec
    return await calls.run({ session: agent.session, callId, rootCallId }, () => run(current()))
  }

  async function quote(input: AnalysisInput, signal: AbortSignal) {
    const quotaSource = ctx.connections.sourceFor('llm')
    const explicit = config.routes.find(row => `${row.provider}/${row.model}` === input.model)
    let route: local.VisionRoute
    if (explicit) {
      const model = await ctx.llm.resolveModelInfo(explicit.provider, explicit.model, signal)
      signal.throwIfAborted()
      route = { ...explicit, model }
    } else {
      const registeredProviders = ctx.llm.listProviders().map(item => item.id)
      const parsed = parseChatModelKey(input.model, registeredProviders)
      if (!parsed) {
        throw new ReferenceVideoError('HUA_REF_INPUT_LIMIT', { model: input.model })
      }
      let resolved
      try {
        resolved = await resolveChatModelRoute(
          ctx,
          parsed,
          { maxOutputTokens: config.maxOutputTokens },
          signal,
        )
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof LlmModelPricingError) {
          const code = error.code === 'HUA_LLM_PRICE_UNAVAILABLE'
            ? 'HUA_REF_APPROVAL_REQUIRED'
            : 'HUA_REF_INPUT_LIMIT'
          throw new ReferenceVideoError(code, {
            model: error.modelKey || input.model,
            priceMissing: error.code === 'HUA_LLM_PRICE_UNAVAILABLE',
            cause: error,
          })
        }
        throw new ReferenceVideoError('HUA_REF_INPUT_LIMIT', {
          model: input.model,
          cause: error,
        })
      }
      signal.throwIfAborted()
      if (!resolved.vision) {
        throw new ReferenceVideoError('HUA_REF_INPUT_LIMIT', { model: resolved.modelKey })
      }
      route = {
        model: resolved.info,
        maxFrames: config.maxFrames,
        maxOutputTokens: resolved.limits.maxOutputTokens,
        tokensPerFrame: config.tokensPerFrame,
        messageOverheadTokens: config.messageOverheadTokens,
        currency: resolved.price.currency,
        inputPerMillion: Math.max(resolved.price.input, resolved.price.cacheRead, resolved.price.cacheWrite),
        outputPerMillion: resolved.price.output,
      }
    }
    const invocation = call()
    invocation.route = route
    invocation.quotaSource = quotaSource
    const { sample } = storage.currentSample(input.referenceId, input.sampleId)
    return { ...analysis.estimate(input), quotaSource, range: sample.range }
  }

  function listPanelModels(session: Session): string[] {
    const agents = ctx.get('agents') as { get?: (id: SessionId) => Agent | undefined } | undefined
    const selected = agents?.get?.(session.id)?.model.current() ?? session.requestHeader()?.config
    const merged = new Set(config.routes.map(row => `${row.provider}/${row.model}`))
    for (const key of listVisionChatModels(ctx, selected)) {
      merged.add(key)
    }
    return [...merged]
  }

  new local.ReferenceController(ctx, {
    models: listPanelModels,
    invoke: (session, run) => calls.run({ session }, () => run(current())),
    readBrief: storage.readBrief, updateBrief: storage.updateBrief,
    readEditor: storage.readEditor, previewSave: storage.previewSave,
    quote, readPanel: storage.readPanel, getRun: analysis.getRun,
  })
  return { invoke, quote, currentSample: storage.currentSample, previewSave: storage.previewSave, getRun: analysis.getRun }
}

/**
 * @param ctx - 为所有 Agent 提供同一套参考片服务的 Host。
 * @param config - 允许使用的视觉路由和价格。
 */
export async function apply(ctx: Context, config: ReturnType<typeof Config>): Promise<void> {
  await ctx.plugin(local)
  ctx.provide('referenceTools', runtime(ctx, config))
}
