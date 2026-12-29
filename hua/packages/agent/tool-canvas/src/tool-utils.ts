import type { Logger } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { CanvasError } from '@hua/canvas'
import type { CanvasService } from '@hua/canvas'
import type { NodeInit, NodePatch } from '@hua/contracts'
import type { assetNames } from '@hua/story-assets/types'
import type { CanvasId } from '@hua/ids'

/** Canvas Service methods used by the read tool. */
export type CanvasToolService = Pick<CanvasService, 'canvasForSession' | 'read'>

/** Canvas Service methods used by tools that write through apply or image edits (with optional snapshot read). */
export type CanvasToolWriter = Pick<CanvasService, 'canvasForSession' | 'apply'> & Partial<Pick<CanvasService, 'read' | 'cropImage' | 'annotateImage' | 'collageImages'>>

/** Logger used to keep Host failures out of model-facing tool results. */
export type CanvasToolLogger = Pick<Logger, 'warn'>

/** Stable failures that guide a model to a safe correction. */
export class CanvasToolError extends HarnessError {
  /** @param code - stable tool or Canvas Service error code. @param message - correction guidance safe for the model. @param options - optional internal cause for diagnostics. */
  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'CanvasToolError'
  }
}

/** Require an active Agent so the tool can resolve its main Session canvas. */
export function requireAgent(agent: Agent | undefined): Agent {
  if (agent !== undefined) return agent
  throw new CanvasToolError('HUA_CANVAS_AGENT_REQUIRED', 'Call this tool from an active Hua conversation so its main canvas can be resolved.')
}

/** Resolve the active canvas for an Agent Session or return a corrective error. */
export function canvasForAgent(
  service: Pick<CanvasService, 'canvasForSession'>,
  agent: Agent,
  logger?: CanvasToolLogger,
  operation = 'canvas operation',
): CanvasId {
  const selection = agent.ctx.get('canvasSelection')
  const canvas = agent.ctx.get('canvas')
  if (selection && canvas) return selection.target(canvas, agent.session)
  let canvasId: CanvasId | undefined
  try {
    canvasId = service.canvasForSession(agent.session.id)
  } catch (error) {
    throw canvasFailure(error, logger, operation)
  }
  if (canvasId !== undefined) return canvasId
  throw new CanvasToolError('HUA_CANVAS_NOT_BOUND', 'No canvas target is available. Use list_canvases or create_canvas.')
}

/** Convert a Host Canvas failure into a stable model-facing correction. */
export function canvasFailure(error: unknown, logger?: CanvasToolLogger, operation = 'canvas operation'): CanvasToolError {
  const code = error instanceof CanvasError ? error.code : 'HUA_CANVAS_UNAVAILABLE'
  logger?.warn('Canvas tool operation failed', { tool: operation, code, cause: error })
  if (!(error instanceof CanvasError)) {
    return new CanvasToolError('HUA_CANVAS_UNAVAILABLE', 'Canvas unavailable. Check the canvas before retrying.', { cause: error })
  }
  const detail = (error.code === 'HUA_CANVAS_OP_INVALID' || error.code === 'HUA_CANVAS_GRAPH_INVALID') && error.message
    ? `${error.message}. `
    : ''
  const guidance = error.code === 'HUA_CANVAS_STORAGE_FAILED'
    ? 'The canvas could not confirm this operation. Read the canvas before trying again.'
    : error.code === 'HUA_CANVAS_NOT_FOUND'
      ? 'The canvas is no longer available. Use list_canvases or create_canvas.'
      : error.code === 'HUA_CANVAS_NODE_NOT_FOUND'
        ? 'That node no longer exists. Use canvas_read to refresh the node IDs, then try again.'
        : error.code === 'HUA_CANVAS_TEXT_CONFLICT'
          ? 'The node changed while this operation was prepared. Use canvas_read to refresh it before trying again.'
          : `${detail}The canvas rejected this operation. Check the requested node fields or frame, then try again.`
  return new CanvasToolError(error.code, guidance, { cause: error })
}

/** Resolve live names once per canvas write, only for prompts containing references. */
export type CanvasNames = (id: CanvasId) => ReturnType<typeof assetNames>

/**
 * @param id Canvas bound to the calling session.
 * @param lookup Scope lookup supplied by the Host plugin.
 * @returns A converter shared by every node in this write.
 */
export function promptBinder(id: CanvasId, lookup?: CanvasNames) {
  let names: ReturnType<CanvasNames> | undefined
  return <T extends NodeInit | NodePatch>(node: T): T => {
    if (!lookup || (node.nodeType !== 'image_generation' && node.nodeType !== 'video_generation')
      || !node.prompt?.includes('@')) return node
    names ??= lookup(id)
    const { text, choices } = names.encode(node.prompt)
    if (choices.length) {
      throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `同名素材需要注明类型，请使用 ${choices.join('、')}。`)
    }
    return { ...node, prompt: text }
  }
}
