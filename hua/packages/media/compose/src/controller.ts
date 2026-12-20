/** 桌面工作台通过 Host 选版、预检和提交，发起人固定为本人。 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CanvasIdSchema, ProjectIdSchema } from '@hua/contracts'
import type { CanvasId, ProjectId } from '@hua/ids'
import { z } from 'zod'
import { exportMovie } from './export.ts'
import { ComposeError, ComposeTaskIdSchema } from './contract.ts'
import { EditListSchema, type EditList } from './edl.ts'
import type { ComposeDraft, ComposeScope, ComposeInput, ComposeIssue, ComposeReply } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    composeRemote: ComposeController
  }
}

type Plan = (input: { scope: { kind: 'project'; id: ProjectId }; canvasId: CanvasId }) => { edl: EditList }

const diagnostics = z.object({
  code: z.string().startsWith('HUA_COMPOSE_PLANNER_'),
  issues: z.array(z.object({ itemIndex: z.int().nonnegative().optional(), reason: z.string() })),
})

function invalid(code: string): ComposeReply {
  return { kind: 'invalid', issues: [{ section: 'general', code }] }
}

/** 仅向桌面 owner 开放。规划器校验画布归属，预检逐项校验项目媒体。 */
export class ComposeController extends TypertRemoteService {
  constructor(ctx: Context, private readonly resolvePlan: Plan) {
    super(ctx, 'composeRemote', { namespace: 'compose' })
  }

  private project(id: ProjectId) {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new ComposeError('HUA_COMPOSE_NOT_FOUND')
    return ProjectIdSchema.parse(id)
  }

  /**
   * @param scope - 当前项目与画布。
   * @returns 当前有效选版或逐镜诊断。
   */
  @Remote
  plan(scope: ComposeScope): ComposeReply {
    const id = this.project(scope.projectId)
    try {
      const { edl } = this.resolvePlan({ scope: { kind: 'project', id }, canvasId: CanvasIdSchema.parse(scope.canvasId) })
      return { kind: 'planned', draft: edl }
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
    return this.check(input.projectId, input.draft, async (id, edl) => ({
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
    return this.check(input.projectId, input.draft, async (id, edl) => {
      const task = await this.ctx.compose.create(id, edl, { author: 'person' }, z.uuid().parse(key))
      return { kind: 'submitted', taskId: task.taskId }
    })
  }

  /**
   * @param projectId - 任务所属项目。
   * @param taskId - 已成功的任务。
   * @param signal - 断开时取消未完成的复制。
   * @returns 用户确认后的保存结果。
   */
  @Remote
  async save(projectId: ProjectId, taskId: string, signal: AbortSignal): Promise<'saved' | 'cancelled'> {
    const task = this.ctx.compose.get(this.project(projectId), ComposeTaskIdSchema.parse(taskId))
    if (task.status !== 'succeeded' || !task.outputMediaId) throw new ComposeError('HUA_COMPOSE_NOT_FOUND')
    const store = this.ctx.mediaStore
    const object = store.get(task.outputMediaId)
    if (!object) throw new ComposeError('HUA_COMPOSE_MEDIA_UNAVAILABLE')
    return exportMovie(store.pathFor(task.outputMediaId), object.bytes, signal)
  }

  private async check(projectId: ProjectId, draft: ComposeDraft,
    run: (id: ProjectId, edl: EditList) => Promise<ComposeReply>): Promise<ComposeReply> {
    const id = this.project(projectId)
    const parsed = EditListSchema.safeParse(draft)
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
