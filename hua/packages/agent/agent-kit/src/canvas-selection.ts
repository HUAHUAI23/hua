/** 普通对话和画布主会话共用的操作目标。 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context } from '@deepseek-ai/cordis'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-title'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { CanvasError, type CanvasMeta, type CanvasService } from '@hua/canvas'
import { CanvasIdSchema } from '@hua/contracts'
import { isWritingSession } from '@hua/documents/types'
import { z } from 'zod'

type Id = CanvasMeta['id']

/** 会话选中操作画布时写入日志的事件数据。 */
export type CanvasSelectionEvent = { sessionId: SessionId; canvasId: Id; source: 'create' | 'open' | 'automatic' }

declare module '@deepseek-ai/dsh-session/types' {
  interface IgnorableSessionEventMap {
    'hua/canvas-selected': true
  }
  interface SessionEventMap {
    /** 完整替换当前操作画布，不改变画布主会话。 */
    'hua/canvas-selected': CanvasSelectionEvent
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** 会话选择的画布 ID，null 表示沿用主画布或尚未选择。 */
    huaCanvas: Id | null
  }
}

function title(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().slice(0, 80).toWellFormed()
}

function writingProject(canvas: CanvasService, selected?: Id) {
  const registered = canvas.workspaces?.().filter(item => item.workspaceId) ?? []
  if (selected) {
    const project = canvas.get(selected).projectId
    if (project && registered.some(item => item.projectId === project)) return project
  } else if (registered.length === 1 && registered[0]) return registered[0].projectId
  throw new ToolArgsError(['请先让用户指定制作工作区，再用 open_canvas 打开目标工作区的画布。'])
}

/**
 * @param ctx - 提供画布目录与会话选择的 Host。
 * @param session - 发起制作的会话。
 * @returns 普通会话使用所属工作区。作品会话使用已选画布所在或唯一已登记的工作区，无法确定时拒绝写入。
 */
export function productionProject(ctx: Context, session: Session): CanvasMeta['projectId'] {
  if (!isWritingSession(session.id)) return ctx.canvas.projectForSession?.(session.id, session.header.cwd)
  return writingProject(ctx.canvas, ctx.canvasSelection.current(ctx.canvas, session))
}

function available(canvas: CanvasService, id: Id, session: Session): CanvasMeta {
  try {
    const meta = canvas.get(id)
    const project = canvas.projectForSession?.(session.id, session.header.cwd)
    if (project && project !== meta.projectId) throw new ToolArgsError(['请切换到画布所属工作区的对话。'])
    if (meta.id === id) return meta
  } catch (error) {
    if (!(error instanceof CanvasError && error.code === 'HUA_CANVAS_NOT_FOUND')) throw error
  }
  throw new ToolArgsError(['画布已删除或不可用。用 list_canvases 查找其他画布，再用 open_canvas 选择，或用 create_canvas 新建。'])
}

/** @param ctx - Host 根工具注册表所在的上下文。 */
export async function installCanvasSelection(ctx: Context): Promise<void> {
  const projection = await ctx.sessionProjections.register({
    key: 'huaCanvas',
    stateVersion: 2,
    stateSchema: z.object({ sessionId: z.string(), inherited: z.number().int().nonnegative(), canvasId: CanvasIdSchema.nullable(), topic: z.string() }),
    init: (header, inherited) => ({
      sessionId: header.id, inherited: header.origin === undefined ? inherited : 0, canvasId: null, topic: '',
    }),
    apply(state, event) {
      if (event.type === 'hua/canvas-selected'
        && (event.data.sessionId === state.sessionId || event.seq < state.inherited)) {
        return { ...state, canvasId: CanvasIdSchema.parse(event.data.canvasId) }
      }
      if (state.canvasId) return state
      if (event.type === 'session/title') return { ...state, topic: title(event.data.title) }
      if (!state.topic && event.type === 'user/message' && event.data.source.kind === 'user') {
        return { ...state, topic: title(extractTextContent(event.data.content, { separator: ' ' })) }
      }
      return state
    },
    wire: { viewSchema: CanvasIdSchema.nullable(), view: state => state.canvasId },
  })
  ctx.fiber.assertActive()
  const targets = new WeakMap<object, { sessionId: SessionId; canvasId: Id }>()
  const calls = new AsyncLocalStorage<object>()
  function select(session: Session, canvasId: Id, source: CanvasSelectionEvent['source']) {
    session.append('hua/canvas-selected', { sessionId: session.id, canvasId, source }, { ignorable: true })
  }
  ctx.provide('canvasSelection', {
    current(canvas, session) {
      const id = projection.stateOf(session).canvasId ?? canvas.canvasForSession(session.id)
      if (!id || !canvas.get) return id
      const project = canvas.projectForSession?.(session.id, session.header.cwd)
      try {
        const meta = canvas.get(id)
        return project && meta.projectId !== project ? undefined : id
      } catch (error) {
        // 只读视图不回退到其它画布。写入仍须通过 target 核对会话选中的 ID。
        if (error instanceof CanvasError && error.code === 'HUA_CANVAS_NOT_FOUND') return undefined
        throw error
      }
    },
    recordMain(canvas, session) {
      if (projection.stateOf(session).canvasId !== null) return
      const id = canvas.canvasForSession(session.id)
      if (id !== undefined) select(session, id, 'open')
    },
    select(canvas, session, id, source) {
      const meta = available(canvas, id, session)
      select(session, id, source)
      return meta
    },
    target(canvas, session, call) {
      const pinned = call && targets.get(call)
      if (pinned && pinned.sessionId === session.id) return available(canvas, pinned.canvasId, session).id
      const { canvasId, topic } = projection.stateOf(session)
      let id = canvasId ?? canvas.canvasForSession(session.id)
      if (id) available(canvas, id, session)
      if (!id) {
        // 创建与追加都是同步操作，并发调用在下一次读取时已能看到选择。
        const projectId = isWritingSession(session.id) ? writingProject(canvas) : canvas.projectForSession?.(session.id, session.header.cwd)
        id = canvas.create({ title: topic || '对话创作', ...(projectId && { projectId }) }).id
        select(session, id, 'automatic')
      }
      if (call) targets.set(call, { sessionId: session.id, canvasId: id })
      return id
    },
    active(sessionId) {
      const call = calls.getStore()
      const target = call && targets.get(call)
      return target?.sessionId === sessionId ? target.canvasId : undefined
    },
    run: (call, execute) => calls.run(call, execute),
  })
}
