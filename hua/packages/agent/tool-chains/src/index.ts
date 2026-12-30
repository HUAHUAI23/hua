/** 让一次创作调用交付可用结果。运行、版本校验与写入仍由 Host 持有。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type { ChainRun } from '@hua/chains'
import { catalog, locale } from './catalog.ts'
import { ChainToolInputError, rejectExtraKeys, toChainToolError } from './errors.ts'
import { registerPromptTools } from './prompts.ts'
import { finish } from './read.ts'
import { parseChainRunRequest, resolveBinding, runIdSchema, sameScope, type BoundScope } from './request.ts'

export const name = 'hua-tool-chains'
export const inject = ['huaTools', 'canvasSelection', 'canvas']

type Entry = typeof catalog[number]

function requestFor(entry: Entry, args: object, bound: BoundScope, exec: ToolExecution, ctx: Context, notes: string[]) {
  rejectExtraKeys(args, ['locale', ...Object.keys(entry.parameters)])
  const { locale = 'zh-Hans', ...intent } = args as Record<string, unknown>
  const adjust = runIdSchema.optional().safeParse(intent.adjustRunId)
  if (!adjust.success) throw new ChainToolInputError('HUA_CHAIN_INVALID_INPUT', '请提供原编译运行 ID。')
  delete intent.adjustRunId
  if (entry.chain === 'screenplay' || entry.chain === 'storyboard') {
    if ('draft' in entry.parameters) {
      const { documentId, version } = intent.draft as { documentId: string; version: number }
      intent.target = { kind: 'save', documentId, expectedVersion: version }
    } else {
      intent.target = { kind: 'create', title: intent.title }
      delete intent.title
    }
  }
  if ('assets' in entry.parameters) intent.assets ??= {}
  const request = parseChainRunRequest({
    chain: entry.chain, locale, intent, idempotencyKey: `${bound.sessionId}:${exec.callId}`,
  }, bound, ctx, notes)
  return { request, adjustRunId: adjust.data }
}

/** 先订阅再读状态，覆盖派发返回前已经完成的任务。 */
async function awaitResult(ctx: Context, run: ChainRun, signal: AbortSignal) {
  if (run.status !== 'running') return
  const done = Promise.withResolvers<undefined>()
  const stop = ctx.on('hua/chains/settled', event => {
    if (event.runId === run.id) done.resolve(undefined)
  })
  const cancel = () => {
    try {
      ctx.chains.cancel(run.id)
      done.resolve(undefined)
    } catch (error) {
      done.reject(error)
    }
  }
  try {
    if (ctx.chains.get(run.id).status !== 'running') return
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    await done.promise
  } finally {
    signal.removeEventListener('abort', cancel)
    stop()
  }
}

const string = { type: 'string', required: true } as const
const object = { type: 'object', required: true, additionalProperties: true } as const
const output = {
  type: 'object', additionalProperties: false,
  properties: {
    runId: string, status: string, summary: string, result: object, meta: object,
    receipt: { type: 'object', additionalProperties: true },
  },
} as const

function register(ctx: Context, entry: Entry) {
  const local = entry.chain === 'shots_compile'
  const tool = defineHuaTool({
    name: entry.name,
    description: entry.description,
    parameters: { locale, ...entry.parameters },
    hua: entry.hua,
    output: {
      schema: output,
      render: (_args, value) => huaToolText(value.summary),
      presentationMeta: (_args, value) => value.meta,
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      const bound = resolveBinding(ctx, exec)
      const notes: string[] = []
      const { request, adjustRunId } = requestFor(entry, args, bound, exec, ctx, notes)
      const origin = { author: 'agent', sessionId: bound.sessionId, callId: exec.callId } as const
      try {
        const preview = request.chain === 'shots_compile' ? ctx.chainPreview.preview(request, origin, adjustRunId) : undefined
        const dispatched = preview?.run ?? await ctx.chainSpend.run(request, bound.agent, {
          callId: exec.callId, rootCallId: exec.rootCallId,
        }, exec.signal)
        await awaitResult(ctx, dispatched, exec.signal)
        exec.signal.throwIfAborted()
        const current = resolveBinding(ctx, exec)
        const run = ctx.chains.get(dispatched.id)
        if (run.chain !== request.chain || !sameScope(current.scope, run.scope) || current.canvasId !== bound.canvasId
          || run.application === 'playbook' || (local && run.targetCanvasId !== current.canvasId)) {
          throw new HarnessError('会话绑定或目标已变化，请核对原画布。', 'HUA_CHAIN_FORBIDDEN')
        }
        const result = finish(ctx, run, origin, preview?.planId)
        return { ...result, summary: [result.summary, ...notes].join('\n') }
      } catch (error) {
        if (exec.signal.aborted) throw error
        throw toChainToolError(error)
      }
    },
  })
  ctx.effect(() => ctx.huaTools.register(tool), entry.name)
}

function registerTasks(ctx: Context): void {
  ctx.huaTools.registerTask('chain', (id, exec, cancel) => {
    const parsed = runIdSchema.safeParse(id)
    if (!parsed.success || !exec.agent || !ctx.canvasSelection.current(ctx.canvas, exec.agent.session)) return
    let run: ChainRun
    try {
      const bound = resolveBinding(ctx, exec)
      run = ctx.chains.get(parsed.data)
      if (!sameScope(bound.scope, run.scope) || run.application === 'playbook') return
    } catch (error) {
      const failure = toChainToolError(error)
      if (failure.code === 'HUA_CHAIN_RUN_NOT_FOUND' || failure.code === 'HUA_CHAIN_FORBIDDEN') return
      throw failure
    }
    try {
      if (cancel) run = ctx.chains.cancel(run.id)
      const outcome = ctx.chains.outcome(run.id)
      return {
        taskId: run.id, kind: 'chain', chain: run.chain, status: run.status,
        progress: { ...run.progress, stage: run.stage },
        cost: outcome && !outcome.usage.metrics.unpriced
          ? { amount: outcome.usage.amount, currency: outcome.usage.currency, unknownSpend: outcome.status === 'unknown' }
          : { unknownSpend: true },
        resultIds: outcome?.status === 'succeeded' ? [run.id] : [],
        ...(outcome && 'errorCode' in outcome && { errorCode: outcome.errorCode }),
      }
    } catch (error) {
      throw toChainToolError(error)
    }
  })
}

/** @param ctx - Agent 或预设的工具作用域。 */
export function apply(ctx: Context): void {
  ctx.inject(['promptPacks'], registerPromptTools)
  ctx.inject(['chains'], registerTasks)
  for (const entry of catalog) {
    ctx.inject(['chains', entry.chain === 'shots_compile' ? 'chainPreview' : 'chainSpend'], scope => {
      register(scope, entry)
    })
  }
}
