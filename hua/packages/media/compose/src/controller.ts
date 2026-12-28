/** 桌面工作台通过 Host 选版、预检和提交，发起人固定为本人。 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CanvasIdSchema, ProjectIdSchema } from '@hua/contracts'
import { localTaskOwner, type LocalTaskScope } from '@hua/gen-tasks'
import type { CanvasId } from '@hua/ids'
import { z } from 'zod'
import { exportMovie } from './export.ts'
import { ComposeError, ComposeTaskIdSchema } from './contract.ts'
import { EditListSchema, type EditList } from './edl.ts'
import type { ComposeTarget, ComposeProject, ComposeSaveResult, ComposeProgress, ComposeScope, ComposeInput, ComposeIssue, ComposeReply } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    composeRemote: ComposeController
  }
}

type Plan = (input: { scope: ReturnType<typeof localTaskOwner>; canvasId: CanvasId; fromCanvas?: boolean }) => { edl: EditList; shots?: readonly { title?: string }[] }

const diagnostics = z.object({
  code: z.string().startsWith('HUA_COMPOSE_PLANNER_'),
  issues: z.array(z.object({ itemIndex: z.int().nonnegative().optional(), reason: z.string() })),
})

function invalid(code: string): ComposeReply {
  return { kind: 'invalid', issues: [{ section: 'general', code }] }
}

/** 仅向桌面 owner 开放。规划器校验画布归属，预检逐项校验所在项目或独立画布的媒体。 */
export class ComposeController extends TypertRemoteService {
  constructor(ctx: Context, private readonly resolvePlan: Plan) {
    super(ctx, 'composeRemote', { namespace: 'compose' })
  }

  private owner({ projectId, canvasId }: ComposeProject): LocalTaskScope {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new ComposeError('HUA_COMPOSE_NOT_FOUND')
    if (projectId !== undefined) return ProjectIdSchema.parse(projectId)
    const id = CanvasIdSchema.parse(canvasId)
    if (this.ctx.canvas.get(id).projectId) throw new ComposeError('HUA_COMPOSE_NOT_FOUND')
    return `canvas:${id}`
  }

  /**
   * @param scope - 当前项目与画布。
   * @returns 当前有效选版或逐镜诊断。
   */
  @Remote
  plan(scope: ComposeScope): ComposeReply {
    const id = this.owner(scope)
    try {
      const { edl, shots } = this.resolvePlan({
        scope: localTaskOwner(id), canvasId: CanvasIdSchema.parse(scope.canvasId),
        ...(scope.fromCanvas && { fromCanvas: true }),
      })
      return { kind: 'planned', draft: edl, ...(shots && { titles: shots.map(item => item.title ?? '') }) }
    } catch (error) {
      const result = diagnostics.safeParse(error)
      if (!result.success) throw error
      if (!result.data.issues.length) return invalid(result.data.code)
      return { kind: 'invalid', issues: result.data.issues.map(({ itemIndex, reason }) =>
        itemIndex === undefined ? { section: 'general', code: reason } : { section: 'clips', index: itemIndex, code: reason }) }
    }
  }

  /**
   * @param input - 待检查的工作台清单。
   * @returns 资源估算或逐行诊断。
   */
  @Remote
  async validate(input: ComposeInput): Promise<ComposeReply> {
    return this.check(input, async (id, edl) => ({
      kind: 'validated', ...await this.ctx.compose.validate(id, edl),
    }))
  }

  /**
   * @param input - 提交时固定的清单。
   * @param key - 本次明确提交的 UUID。
   * @returns 排队任务 ID 或预检诊断。
   */
  @Remote
  async create(input: ComposeInput, key: string): Promise<ComposeReply> {
    return this.check(input, async (id, edl) => {
      const task = await this.ctx.compose.create(id, edl, { author: 'person' }, z.uuid().parse(key))
      return { kind: 'submitted', taskId: task.taskId }
    })
  }

  /**
   * @param target - 当前项目或独立画布。
   * @returns 请求后的状态，运行中需等待终态事件。
   */
  @Remote
  async cancel(target: ComposeTarget): Promise<string> {
    const { taskId } = target
    return (await this.ctx.compose.cancel(this.owner(target), ComposeTaskIdSchema.parse(taskId))).status
  }

  /**
   * @param target - 当前项目或独立画布。
   * @param signal - 取消订阅或断开连接时释放监听。
   * @returns 每次订阅先补读，再按已提交事件合并刷新最近任务。
   */
  @Remote({ mode: 'stream' })
  async *watch(target: ComposeProject, signal: AbortSignal): AsyncIterable<readonly ComposeProgress[]> {
    const id = this.owner(target)
    let dirty = true
    let wake: (() => void) | undefined
    const notify = () => { wake?.() }
    const refresh = (event: { projectId: LocalTaskScope; kind: string }) => {
      if (event.projectId !== id || event.kind !== 'compose') return
      dirty = true
      notify()
    }
    const updated = this.ctx.on('hua/task/local-updated', refresh)
    const settled = this.ctx.on('hua/task/local-settled', refresh)
    const recovered = this.ctx.on('hua/task/local-recovered', refresh)
    signal.addEventListener('abort', notify, { once: true })
    try {
      while (!signal.aborted) {
        if (!dirty) {
          await new Promise<void>(resolve => { wake = resolve })
          wake = undefined
          continue
        }
        dirty = false
        yield this.ctx.compose.list(id, 20).map(({ taskId, statusVersion, status, progress, error, outputMediaId }) => ({
          taskId, statusVersion, status, ...progress,
          ...(error && { stage: error.stage, errorCode: error.code, itemIndex: error.itemIndex }),
          ...(outputMediaId && { previewUrl: this.ctx.mediaStore.urlFor(outputMediaId) }),
        }))
      }
    } finally {
      signal.removeEventListener('abort', notify)
      updated()
      settled()
      recovered()
    }
  }

  /**
   * @param target - 已成功的合成任务。
   * @param signal - 断开时取消未完成的复制。
   * @returns 用户确认后的保存结果。
   */
  @Remote
  async save(target: ComposeTarget, signal: AbortSignal): Promise<ComposeSaveResult> {
    const { taskId } = target
    const task = this.ctx.compose.get(this.owner(target), ComposeTaskIdSchema.parse(taskId))
    if (task.status !== 'succeeded' || !task.outputMediaId) throw new ComposeError('HUA_COMPOSE_NOT_FOUND')
    const store = this.ctx.mediaStore
    const object = store.get(task.outputMediaId)
    if (!object) throw new ComposeError('HUA_COMPOSE_MEDIA_UNAVAILABLE')
    return exportMovie(store.pathFor(task.outputMediaId), object.bytes, signal, undefined, this.ctx)
  }

  private async check(target: ComposeInput,
    run: (id: LocalTaskScope, edl: EditList) => Promise<ComposeReply>): Promise<ComposeReply> {
    const id = this.owner(target)
    const parsed = EditListSchema.safeParse(target.draft)
    if (!parsed.success) {
      const issues = parsed.error.issues.map(({ path: [section, index, field] }): ComposeIssue => ({
        section: section === 'clips' || section === 'tracks' || section === 'captions' ? section : 'general',
        ...(typeof index === 'number' ? { index } : {}),
        code: typeof field === 'string' ? field : 'HUA_COMPOSE_INVALID_EDL',
      }))
      return { kind: 'invalid', issues }
    }
    try {
      return await run(id, parsed.data)
    } catch (error) {
      if (!(error instanceof ComposeError)) throw error
      if (error.itemIndex === undefined) return invalid(error.code)
      return { kind: 'invalid', issues: [{ section: error.section ?? 'clips', index: error.itemIndex, code: error.code }] }
    }
  }
}
