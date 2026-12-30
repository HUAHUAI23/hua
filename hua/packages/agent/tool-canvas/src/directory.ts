/** 选择只影响当前会话的后续工具，不导航到画布面板。 */
import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText, productionProject } from '@hua/agent-kit'
import type { CanvasMeta } from '@hua/canvas'
import { CanvasIdSchema } from '@hua/contracts'
import { canvasFailure, requireAgent } from './tool-utils.ts'

const text = { type: 'string', required: true } as const
const entry = {
  type: 'object', additionalProperties: false,
  properties: { canvasId: text, title: text, projectId: { type: 'string' }, current: { type: 'boolean', required: true } },
} as const
const output = { schema: entry, render: (_args: object, value: object) => huaToolText(JSON.stringify(value)) }

function describe({ id, title, projectId }: CanvasMeta, current = true) {
  return { canvasId: id, title, ...(projectId && { projectId }), current }
}

/** @param ctx - 提供本地画布与会话选择的助手预设。 */
export function directoryTools(ctx: Context) {
  return [
    defineHuaTool({
      name: 'list_canvases',
      description: '默认列出本工作区画布的 ID、标题、所属工作区和当前项。用户指定已有画布或需要定位成片项目时，先查找再用 open_canvas 选择。',
      parameters: { all: { type: 'boolean', description: '列出全部工作区的画布。普通对话跨工作区操作前须切换对话。' } },
      hua: { sideEffect: 'read', kind: 'instant', produces: ['canvas-list'] },
      output: {
        schema: { type: 'array', items: entry },
        render: (_args, value) => huaToolText(JSON.stringify(value)),
      },
      execute({ all }, exec) {
        const { session } = requireAgent(exec.agent)
        const current = ctx.canvasSelection.current(ctx.canvas, session)
        const projectId = !all && ctx.canvas.projectForSession?.(session.id, session.header.cwd)
        return Promise.resolve(ctx.canvas.list(projectId ? { projectId } : undefined).map(meta => describe(meta, meta.id === current)))
      },
    }),
    defineHuaTool({
      name: 'create_canvas',
      description: '按标题创建空画布并选作本会话的操作目标。普通创作会自动建图，仅在需要单独新建时调用。作品会话有多个工作区时，先请用户指定目标并用 open_canvas 选图。',
      parameters: { title: text },
      hua: { sideEffect: 'draft', kind: 'instant', produces: ['canvas'] },
      output,
      async execute({ title }, exec) {
        const { session } = requireAgent(exec.agent)
        if (!title.trim() || title.trim().length > 200) throw new ToolArgsError(['画布标题须为 1 至 200 个字符。'])
        try {
          await ctx.canvas.prepareWorkspace?.(exec.signal)
          const projectId = productionProject(ctx, session)
          const { id } = ctx.canvas.create({ title: title.trim(), ...(projectId && { projectId }) })
          return describe(ctx.canvasSelection.select(ctx.canvas, session, id, 'create'))
        } catch (error) {
          exec.signal.throwIfAborted()
          if (error instanceof ToolArgsError) throw error
          throw canvasFailure(error)
        }
      },
    }),
    defineHuaTool({
      name: 'manage_canvas',
      description: '重命名或复制画布时 title 为新名称。删除前先告知用户画布名称并取得确认，再用原名和 confirmed=true 删除。副本不继承对话。操作不会切换当前画布。',
      parameters: {
        canvasId: text, title: text, confirmed: { type: 'boolean' },
        action: { type: 'string', enum: ['rename', 'duplicate', 'delete'], required: true },
      },
      hua: { sideEffect: 'draft', kind: 'instant', produces: ['canvas'] },
      output,
      execute({ canvasId, action, title, confirmed }, exec) {
        const { session } = requireAgent(exec.agent)
        const id = CanvasIdSchema.safeParse(canvasId)
        if (!id.success) throw new ToolArgsError(['请使用 list_canvases 返回的画布 ID。'])
        if (action === 'delete' && !confirmed) throw new ToolArgsError(['请先向用户确认删除这张画布。'])
        const current = ctx.canvasSelection.current(ctx.canvas, session)
        try {
          const item = ctx.canvas.manage({ canvasId: id.data, action, title })
          return Promise.resolve(describe(item, action !== 'delete' && item.id === current))
        } catch (error) {
          throw canvasFailure(error)
        }
      },
    }),
    defineHuaTool({
      name: 'open_canvas',
      description: '按 list_canvases 返回的 ID 选择本会话后续操作的画布。保留原主会话和历史，不切换用户页面。',
      parameters: { canvasId: text },
      hua: { sideEffect: 'draft', kind: 'instant', produces: ['canvas'] },
      output,
      execute({ canvasId }, exec) {
        const { session } = requireAgent(exec.agent)
        const id = CanvasIdSchema.safeParse(canvasId)
        if (!id.success) throw new ToolArgsError(['请使用 list_canvases 返回的画布 ID。'])
        return Promise.resolve(describe(ctx.canvasSelection.select(ctx.canvas, session, id.data, 'open')))
      },
    }),
  ]
}
