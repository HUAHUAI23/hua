/** 当前 Agent 的参考片工具，分析授权由 agent-kit 在执行前核验。 */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type InferValue, type ParameterSchemaSpec, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText, type HuaToolDefinition } from '@hua/agent-kit'
import { DocumentIdSchema, MediaObjectIdSchema } from '@hua/contracts'
import { DocumentError } from '@hua/documents'
import {
  ReferenceVideoError, type Reference, type ReferenceId, type RefRun, type RefRunId, type RequestId, type Shot,
} from '@hua/reference-video'
import { ZodError } from 'zod'
import type {} from './host.ts'
import { analysisInput, analyze, edit, integer, numberField, only, query, read, required, save, shot, strings, text } from './parameters.ts'

export const name = 'hua-tool-reference'
export const inject = ['huaTools', 'referenceTools', 'referenceVideo']

const binding = { referenceId: required, documentId: required, mediaId: required, durationMs: numberField }
const run = { runId: required, jobId: required, state: required, done: numberField, total: numberField, errorCode: text }
const cost = { type: 'number', required: true } as const
const attach = { documentId: required, mediaId: required }
const sample = { referenceId: required, startMs: numberField, endMs: numberField }
const detach = { referenceId: required }

function identify({ referenceId, documentId, mediaId, durationMs }: Reference) {
  return { referenceId, documentId, mediaId, durationMs }
}

function status({ runId, jobId, state, done, total, errorCode }: RefRun) {
  return { runId, jobId, state, done, total, ...errorCode && { errorCode } }
}

function view(item: Shot, complete: boolean) {
  const { shotId, startMs, endMs, framing, camera, action, transition, videoPrompt, imagePrompt, refs, limitations, frameMs } = item
  const fields = { framing, camera, action, transition, videoPrompt, ...imagePrompt !== undefined && { imagePrompt } }
  const full = { shotId, startMs, endMs, ...fields, refs: [...refs], limitations: [...limitations], frameMs: [...frameMs] }
  if (complete || JSON.stringify(full).length <= 300) return full
  return {
    shotId, startMs, endMs, framing: framing.slice(0, 24), camera: camera.slice(0, 24), action: action.slice(0, 48),
    transition: transition.slice(0, 16), videoPrompt: videoPrompt.slice(0, 32), truncated: true,
  }
}

const pageShot = {
  type: 'object', additionalProperties: false, properties: {
    ...shot.properties, shotId: required, refs: strings, limitations: strings,
    frameMs: { type: 'array', items: integer }, truncated: { type: 'boolean' },
  },
} as const

function output<const P extends ParameterSchemaSpec>(
  tool: string, properties: P,
  summary?: (value: InferValue<{ type: 'object'; additionalProperties: false; properties: P }>) => string,
) {
  const schema = { type: 'object', additionalProperties: false, properties } as const
  type Result = InferValue<typeof schema>
  return {
    schema,
    render: (_: object, value: Result) => huaToolText(summary ? summary(value) : JSON.stringify(value)),
    presentationMeta: (_: object, value: Result) => ({ schema: 'hua.reference.v1', tool, ...value }),
  }
}

class ReferenceToolInputError extends ToolArgsError {
  override readonly code: string
  readonly model: string | undefined

  constructor(code: string, message: string, model?: string, cause?: unknown) {
    super([message])
    this.name = 'ReferenceToolInputError'
    this.code = code
    this.model = model?.trim() || undefined
    if (cause !== undefined) this.cause = cause
  }
}

function denied() {
  return new HarnessError('参考片、模型或费用发生变化，请重新审批。', 'HUA_SPEND_NOT_APPROVED')
}

/** @param ctx - 由当前 Agent 的 preset 管理工具可见范围。 */
export function apply(ctx: Context): void {
  const tools = ctx.referenceTools
  const service = ctx.referenceVideo
  const register = (tool: HuaToolDefinition) => ctx.effect(() => ctx.huaTools.register(tool), tool.name)
  const draft = { kind: 'instant', sideEffect: 'draft' } as const
  const quotes = new WeakMap<ToolExecution, Awaited<ReturnType<typeof tools.quote>>>()

  async function invoke<T>(exec: ToolExecution, parameters: object, args: object, run: Parameters<typeof tools.invoke<T>>[1]): Promise<Awaited<T>> {
    only(args, parameters)
    exec.signal.throwIfAborted()
    try {
      return await tools.invoke(exec, run)
    } catch (error) {
      if (error instanceof ZodError) throw new ToolArgsError(['请核对媒体、文档、镜号和模型标识。'])
      if (error instanceof DocumentError) {
        throw new HarnessError('请重新读取分镜版本，核对差异后再保存。', error.code)
      }
      if (error instanceof ReferenceVideoError) {
        const location = error.shotId ? `（镜头 ${error.shotId}）` : error.model ? `（模型 ${error.model}）` : ''
        throw new HarnessError(
          `${error.code}${location}。请检查画布中的原片、选段与运行状态，用 reference_read 从首页重读，勿自动重试。`,
          error.code,
          { cause: error },
        )
      }
      throw error
    }
  }

  register(defineHuaTool({
    name: 'reference_attach', description: '将当前项目或画布已授权的视频绑定到同域分镜文档，返回绑定 ID 和毫秒时长。',
    parameters: attach, hua: draft, output: output('reference_attach', binding, value => `已绑定 ${value.referenceId}，时长 ${value.durationMs} 毫秒。`),
    execute: (args, exec) => invoke(exec, attach, args, scope =>
      identify(service.attach(scope, DocumentIdSchema.parse(args.documentId), MediaObjectIdSchema.parse(args.mediaId)))),
  }))

  register(defineHuaTool({
    name: 'reference_sample', description: '只在本地对原片的毫秒区间 [startMs, endMs) 采样，返回采样 ID、帧时间与局限。',
    parameters: sample, hua: { kind: 'job', sideEffect: 'draft' },
    output: output('reference_sample', {
      referenceId: required, mediaId: required, sampleId: required, frameCount: numberField, limitations: { ...strings, required: true },
      timesMs: { type: 'array', items: integer, required: true },
    }, value => `本地采样 ${value.sampleId}，${value.frameCount} 帧。${value.limitations.join('。')}`),
    execute: (args, exec) => invoke(exec, sample, args, async () => {
      const { referenceId, startMs, endMs } = args
      const result = await service.sample(brandString<ReferenceId>(referenceId), { startMs, endMs })
      const { mediaId } = tools.currentSample(result.referenceId, result.sampleId).reference
      return { referenceId, mediaId, sampleId: result.sampleId, frameCount: result.frames.length,
        limitations: [...result.limitations], timesMs: result.frames.map(frame => frame.timeMs) }
    }),
  }))

  register(defineHuaTool({
    name: 'reference_analyze', description: '获准后向视觉模型发送采样静帧、时间、侧重与完整改编要求，可能收费。用 check_task 查进度，用 reference_read 读取分镜，勿自动重试。',
    parameters: analyze,
    hua: {
      kind: 'job', sideEffect: 'spend',
      async estimate(args, exec) {
        let quote
        try {
          quote = await invoke(exec, analyze, args, () => tools.quote(analysisInput(args), exec.signal))
        } catch (error) {
          if (error instanceof ToolArgsError) throw error
          if (error instanceof HarnessError && (error.code === 'HUA_REF_APPROVAL_REQUIRED' || error.code === 'HUA_REF_INPUT_LIMIT')) {
            const cause = error.cause instanceof ReferenceVideoError ? error.cause : undefined
            const model = cause?.model ?? args.model
            const detail = error.code === 'HUA_REF_APPROVAL_REQUIRED'
              // “缺少模型价格”开头与“（模型：…）”结尾供对话卡片提供价格设置入口。
              ? cause?.priceMissing
                ? `缺少模型价格，该视觉模型不能外发。请用户在“设置 → AI 服务”填写价格后重新估价（模型：${model}）。`
                : `该视觉模型缺少计价配置，不能外发（模型：${model}）。`
              : `该视觉模型不可用、不支持图片输入或缺少有效上下文与输出上限（模型：${model}）。`
            throw new ReferenceToolInputError(error.code, detail, model, error)
          }
          throw error
        }
        const previous = quotes.get(exec)
        if (previous && !isDeepStrictEqual(previous, quote)) throw denied()
        quotes.set(exec, quote)
        return { ...quote.cost, metrics: { frames: quote.frameCount } }
      },
      approvalDetails(args, exec) {
        const quote = quotes.get(exec)
        if (!quote) return Promise.reject(denied())
        const { startMs, endMs } = quote.range
        return Promise.resolve({
          target: `参考片分析 ${args.referenceId}（${startMs}–${endMs} 毫秒）。${quote.summary}`,
          model: args.model, quotaSource: quote.quotaSource, snapshot: quote.fingerprint,
        })
      },
    },
    output: output('reference_analyze', {
      referenceId: required, ...run, model: required, summary: required, frameCount: numberField,
      amount: cost, currency: required, startMs: numberField, endMs: numberField,
    }, value => `runId=${value.runId} jobId=${value.jobId} [${value.state}] ${value.done}/${value.total} 批，费用上限 ${value.amount} ${value.currency}。`),
    execute: (args, exec) => invoke(exec, analyze, args, async () => {
      const approved = quotes.get(exec)
      quotes.delete(exec)
      const sessionId = exec.agent?.session.id
      const input = analysisInput(args)
      if (!sessionId || !approved || !isDeepStrictEqual(approved, await tools.quote(input, exec.signal))) throw denied()
      const key = brandString<RequestId>(`${sessionId}:${exec.callId}`)
      const result = service.analyze(input, key, { key, sessionId, fingerprint: approved.fingerprint, budget: approved.cost })
      exec.concludeTurn()
      return { referenceId: input.referenceId, ...status(result), model: input.model, summary: approved.summary,
        frameCount: approved.frameCount, ...approved.cost, ...approved.range }
    }),
  }))

  register(defineHuaTool({
    name: 'reference_read', description: '无参数列绑定。传 referenceId 读取当前分镜，另传 runId 读候选。用 nextCursor 续读，每页最多五镜。truncated 表示已截断，改传 shotId 读全字段。',
    parameters: read, hua: { sideEffect: 'read', kind: 'instant' },
    output: output('reference_read', {
      bindings: { type: 'array', items: { type: 'object', additionalProperties: false, properties: binding } },
      referenceId: text, mediaId: text, documentId: text, version: integer, nextCursor: text,
      run: { type: 'object', additionalProperties: false, properties: { ...run, limitations: strings } }, shots: { type: 'array', items: pageShot },
    }),
    execute: (args, exec) => invoke(exec, read, args, scope => {
      if (args.referenceId === undefined) {
        if (Object.keys(args).length) throw new ToolArgsError(['读取分镜请提供 referenceId。'])
        return { bindings: service.list(scope).map(identify) }
      }
      const { reference, version, shots, nextCursor, run } = service.read(brandString<ReferenceId>(args.referenceId), query(args))
      return { referenceId: reference.referenceId, documentId: reference.documentId, mediaId: reference.mediaId, version,
        ...run && { run: { ...status(run), ...run.errorCode && { limitations: [...tools.getRun(run.runId).limitations] } } }, ...nextCursor && { nextCursor }, shots: shots.map(item => view(item, args.shotId !== undefined)) }
    }),
  }))

  register(defineHuaTool({
    name: 'reference_save', description: '按文档预期版本一次提交采纳、新增、编辑、拆合或调整分界操作。返回文档、新版本与变更镜号。',
    parameters: save, hua: draft,
    output: output('reference_save', { referenceId: required, documentId: required, version: numberField,
      changed: { ...strings, required: true },
      changes: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
        properties: { shotId: required, fields: { ...strings, required: true } } } },
    }, value => `文档 ${value.documentId} 已保存第 ${value.version} 版，变更镜号 ${value.changed.join('、')}。`),
    execute: (args, exec) => invoke(exec, save, args, () => {
      const referenceId = brandString<ReferenceId>(args.referenceId)
      if (!args.edits.length) throw new ToolArgsError(['请提供至少一项修改。'])
      const edits = args.edits.map(edit)
      const { changes } = tools.previewSave(referenceId, args.expectedVersion, edits)
      const { documentId, version } = service.save(referenceId, args.expectedVersion, edits, 'agent')
      return { referenceId, documentId, version, changed: changes.map(change => change.shotId),
        changes: changes.map(({ shotId, before, after }) => ({
          shotId, fields: !before ? ['added'] : !after ? ['removed']
            : (Object.keys(shot.properties) as (keyof Shot)[]).filter(key => !isDeepStrictEqual(before[key], after[key])),
        })) }
    }),
  }))

  ctx.huaTools.registerTask('reference', async (id, exec, cancel) => {
    try {
      return await invoke(exec, {}, {}, () => {
        const runId = brandString<RefRunId>(id)
        let current = tools.getRun(runId)
        if (cancel) {
          service.cancel(runId)
          current = tools.getRun(runId)
        }
        const { referenceId, state, done, total, errorCode, usage, unknownSpend, pendingBatch } = current
        return {
          taskId: runId, kind: 'reference', referenceId, status: state, progress: { completed: done, total },
          cost: { amount: usage.actualAmount, currency: usage.currency, unknownSpend: unknownSpend || pendingBatch !== null },
          resultIds: done ? [referenceId] : [], ...(errorCode && { errorCode }),
        }
      })
    } catch (error) {
      if (error instanceof HarnessError && error.code === 'HUA_REF_NOT_FOUND') return
      throw error
    }
  })

  register(defineHuaTool({
    name: 'reference_detach', description: '解除参考片绑定，保留分镜文档和历史。活跃分析须先取消并等待结束。',
    parameters: detach, hua: draft,
    output: output('reference_detach', { referenceId: required, retainedDocumentId: text, detached: { type: 'boolean', required: true } }),
    execute: (args, exec) => invoke(exec, detach, args, scope => {
      const source = service.list(scope).find(item => item.referenceId === args.referenceId)
      service.detach(brandString<ReferenceId>(args.referenceId))
      return { referenceId: args.referenceId, detached: true, ...source && { retainedDocumentId: source.documentId } }
    }),
  }))
}
