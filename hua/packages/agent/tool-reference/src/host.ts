/** 整个 Host 共用一次分析对账、采样缓存与活动作业表。 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@hua/canvas'
import type {} from '@hua/connections'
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
/** 每条可外发的路由都必须有明确的计价上界。 */
export const Config = Schema.object({
  routes: Schema.array(Schema.object({
    provider: Schema.string().required(), model: Schema.string().required(),
    maxFrames: count(), maxOutputTokens: count(), tokensPerFrame: count(), messageOverheadTokens: count(),
    currency: Schema.union(['CNY', 'USD']).required(),
    inputPerMillion: Schema.number().min(0).required(), outputPerMillion: Schema.number().min(0).required(),
  })).default([]),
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
    const limits = config.routes.find(row => `${row.provider}/${row.model}` === input.model)
    if (!limits) throw new ToolArgsError(['该视觉模型缺少 Host 计价配置，不能外发。'])
    const quotaSource = ctx.connections.sourceFor('llm')
    const model = await ctx.llm.resolveModelInfo(limits.provider, limits.model, signal)
    signal.throwIfAborted()
    const invocation = call()
    invocation.route = { ...limits, model }
    invocation.quotaSource = quotaSource
    const { sample } = storage.currentSample(input.referenceId, input.sampleId)
    return { ...analysis.estimate(input), quotaSource, range: sample.range }
  }

  new local.ReferenceController(ctx, {
    models: config.routes.map(row => row.provider + '/' + row.model),
    invoke: (session, run) => calls.run({ session }, () => run(current())),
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
