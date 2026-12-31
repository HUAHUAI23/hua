/** 会话仅管理当前画布或项目可读取的素材。备案重试不提交生成任务。 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { canvasReferencesMedia } from '@hua/gen-tasks'
import { ReviewError } from '@hua/media-review'
import { alternatives } from './defaults.ts'
import { accessibleTask } from './tasks.ts'

const output = {
  schema: { type: 'string' } as const,
  render: (_: object, value: string) => huaToolText(value),
}
const id = { type: 'string', required: true, description: 'list_media_reviews 返回的备案 ID。' } as const
const write = { sideEffect: 'draft', kind: 'instant' } as const

function visible(ctx: Context, exec: ToolExecution) {
  const canvasId = exec.agent && ctx.canvasSelection.current(ctx.canvas, exec.agent.session)
  if (!canvasId) throw new ToolArgsError(['请先选择画布。'])
  const { projectId } = ctx.canvas.get(canvasId)
  const items = ctx.mediaReview.registrations().filter(({ mediaId }) => projectId
    ? ctx.mediaStore.projectAccess(projectId, mediaId)
    : canvasReferencesMedia(ctx.canvas, canvasId, mediaId))
  return items.map(({ tasks, ...item }) => ({
    ...item, inUse: tasks.length > 0,
    tasks: tasks.flatMap(taskId => {
      const task = accessibleTask(ctx, taskId, exec)
      return task ? [{ taskId, canvasId: task.origin.canvasId, nodeId: task.origin.nodeId }] : []
    }),
  }))
}

type Registration = ReturnType<typeof visible>[number]

function preview(exec: ToolExecution, item: Registration) {
  const code = (remote: boolean) => createHash('sha256').update(JSON.stringify([exec.agent?.session.id, item, remote])).digest('hex')
  const local = '仅清理本机记录，厂商处的副本仍在，需要到厂商控制台删除'
  const reason = item.deletionRefusal === 'auth_failed' ? '认证失败，请检查密钥' : '账号没有删除权限'
  const status = item.deletionRefusal ? '厂商拒绝删除（' + reason + '），已暂停自动清理。' : ''
  const both = item.remoteDeletion && item.deletionRefusal
  const action = both ? '用 confirmation 重试删除，或用 localConfirmation ' + local
    : item.remoteDeletion ? '删除厂商副本和本机备案记录' : local
  return {
    deleted: false, item, confirmation: code(item.remoteDeletion),
    ...(both ? { localConfirmation: code(false) } : {}),
    summary: status + action + '，保留本机原件。请先征得用户确认，再将所选确认码传入 confirmation。',
  }
}

/** @param ctx 已提供本机素材备案服务的 Host。 */
export function registerReviews(ctx: Context) {
  ctx.huaTools.register(defineHuaTool({
    name: 'list_media_reviews', description: '查询当前画布或项目的素材备案、失败类别、账号、使用任务和清理时间（毫秒）。',
    parameters: {}, output, hua: { sideEffect: 'read', kind: 'instant' },
    execute(_, exec) {
      return Promise.resolve(JSON.stringify(visible(ctx, exec)))
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'retry_media_review', description: '只重试指定失败的素材备案，不重试视频生成。',
    parameters: { id }, output, hua: write,
    execute(args, exec) {
      if (!visible(ctx, exec).some(item => item.id === args.id && item.canRetry)) {
        throw new ToolArgsError(['备案不可重试，请刷新列表并检查连接。'])
      }
      return Promise.resolve(JSON.stringify({ id: ctx.mediaReview.retry(args.id) }))
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'delete_media_review', description: '先预览单项备案删除影响，必须征得用户确认后再传确认码。保留本地原件。',
    parameters: { id, confirmation: { type: 'string' } }, output, hua: write,
    async execute(args, exec) {
      const item = visible(ctx, exec).find(row => row.id === args.id)
      if (!item?.canDelete) throw new ToolArgsError(['备案不可删除，请刷新列表或等待使用任务结束。'])
      const plan = preview(exec, item)
      const local = !!plan.localConfirmation && args.confirmation === plan.localConfirmation
      if (!local && args.confirmation !== plan.confirmation) return JSON.stringify(plan)
      try {
        await ctx.mediaReview.remove(item.id, !local && item.remoteDeletion)
      } catch (error) {
        if (!(error instanceof ReviewError) || (error.failure !== 'auth_failed' && error.failure !== 'permission_denied')) throw error
        const updated = visible(ctx, exec).find(row => row.id === args.id)
        if (!updated?.canDelete || !updated.deletionRefusal) throw error
        return JSON.stringify(preview(exec, updated))
      }
      return JSON.stringify({ deleted: true, id: item.id })
    },
  }))
  ctx.huaTools.register(defineHuaTool({
    name: 'canvas_set_real_person_mode', description: '按用户选择开关当前画布的真人模式。开启后视频参考图须先备案。',
    parameters: { enabled: { type: 'boolean', required: true } }, output,
    hua: { ...write, produces: ['canvas-change'] },
    execute({ enabled }, exec) {
      if (!exec.agent) throw new ToolArgsError(['请在对话中调用。'])
      if (enabled && (ctx.connections.sourceFor('video') !== 'byok' || !alternatives(ctx, 'video').some(({ key }) =>
        ctx.mediaReview.imageStatus(key, ctx.connections.selector.candidates({ kind: 'video', model: key, source: 'byok' })) === 'ready'))) {
        throw new ToolArgsError(['请先在视频连接中配置可用的素材备案。'])
      }
      const canvasId = ctx.canvasSelection.target(ctx.canvas, exec.agent.session, exec)
      ctx.canvas.apply(canvasId, [{ op: 'set_real_person_mode', enabled }], {
        author: 'agent', sessionId: exec.agent.session.id, callId: exec.rootCallId,
      })
      return Promise.resolve(JSON.stringify({ canvasId, enabled }))
    },
  }))
}
