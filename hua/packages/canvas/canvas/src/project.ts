/** Canvas-to-project lookup shared by domains whose entities are scoped to a project or a canvas. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-workspace-controller'
import { CanvasIdSchema, ProjectIdSchema } from '@hua/contracts'
import type { CanvasId, ProjectId } from '@hua/ids'
import { CanvasError } from './error.ts'
import type { CanvasService } from './index.ts'

/**
 * 首次创建画布与桌面启动共用工作区注册队列。已登记工作区的会话仍按原归属解析。
 * @param ctx - 提供工作区注册表和默认目录策略的 Host。
 * @param signal - 发起创建的连接或工具的取消信号。
 * @returns 默认目录准备结束后完成，初始化失败时拒绝。
 */
export async function prepareCanvasWorkspace(ctx: Context, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const registry = ctx.get('workspaceRegistry')
  if (!registry || registry.list().length) return
  const controller = ctx.get('workspaceController')
  if (!controller) return
  try {
    await controller.initializeDefault(signal)
  } catch (cause) {
    signal.throwIfAborted()
    throw new CanvasError('无法创建默认工作区，请选择可写目录后重试。', 'HUA_CANVAS_OP_INVALID', { cause })
  }
  signal.throwIfAborted()
}

/**
 * Reads the project of a live canvas.
 * @param canvas - Host canvas service.
 * @param id - Canvas to look up.
 * @returns The canvas project, or undefined when the canvas is deleted, missing or has no project.
 */
export function canvasProject(canvas: Pick<CanvasService, 'get'>, id: CanvasId): ProjectId | undefined {
  try {
    return canvas.get(id).projectId
  } catch (error) {
    if (error instanceof CanvasError && error.code === 'HUA_CANVAS_NOT_FOUND') return undefined
    throw error
  }
}

/**
 * Resolves a stored `(scope_kind, scope_id)` pair to its project.
 * @param canvas - Host canvas service used for canvas scopes.
 * @param kind - Stored scope kind.
 * @param id - Stored UUIDv7 scope ID.
 * @returns The project, or undefined when a canvas scope has no live project.
 */
export function scopeProject(canvas: Pick<CanvasService, 'get'>, kind: 'project' | 'canvas', id: string): ProjectId | undefined {
  return kind === 'project' ? ProjectIdSchema.parse(id) : canvasProject(canvas, CanvasIdSchema.parse(id))
}
