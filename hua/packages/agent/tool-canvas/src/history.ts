/** 仅接受当前会话在目标画布上留下的原始写入凭据。 */
import { ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import type { CanvasService } from '@hua/canvas'
import { canvasFailure, canvasForAgent, CanvasToolError, requireAgent, type CanvasToolLogger } from './tool-utils.ts'

const parameters = {
  seq: { type: 'integer', required: true, description: '原始编辑返回的画布序号，重做仍用原序号。' },
  callId: { type: 'string', description: '可选，提供时须与原始编辑调用 ID 一致。' },
} as const

const output = {
  schema: {
    type: 'object', additionalProperties: false,
    properties: {
      canvasId: { type: 'string', required: true }, callId: { type: 'string', required: true },
      originalSeq: { type: 'integer', required: true }, seq: { type: 'integer', required: true },
    },
  } as const,
  render: (_: object, value: object) => huaToolText(JSON.stringify(value)),
}

const hua = { sideEffect: 'draft', kind: 'instant', requires: ['canvas'], produces: ['canvas-change'] } as const

/** @param canvas - Host 画布服务。 @param logger - 服务故障日志。 */
export function historyTools(canvas: CanvasService, logger: CanvasToolLogger) {
  function change(action: 'undo' | 'redo', args: { seq: number; callId?: string }, exec: ToolExecution) {
    const agent = requireAgent(exec.agent)
    const { seq, callId } = args
    if (!Number.isSafeInteger(seq) || seq < 1 || Object.keys(args).some(key => !(key === 'seq' || key === 'callId'))) {
      throw new ToolArgsError(['请提供原始编辑的正整数序号 seq，可附上原始 callId。'])
    }
    const canvasId = canvasForAgent(canvas, agent, logger, action)
    try {
      const write = canvas.describeChanges(canvasId, seq - 1).at(0)
      const origin = write?.origin
      if (write?.seq !== seq || origin?.author !== 'agent' || origin.sessionId !== agent.session.id
        || (callId !== undefined && origin.callId !== callId)) {
        throw new ToolArgsError(['请使用当前画布中本会话助手的原始编辑序号和对应的调用 ID。'])
      }
      const expected = action === 'undo' ? 'available' : 'already-undone'
      if (canvas.canUndoAgentCall(canvasId, origin.callId, seq) !== expected) {
        throw new CanvasToolError('HUA_CANVAS_HISTORY_UNAVAILABLE', '该编辑当前无法执行此操作，请核对原始序号和撤销状态。')
      }
      const status = action === 'undo'
        ? canvas.undoAgentCall(canvasId, origin.callId, seq)
        : canvas.redoAgentCall(canvasId, origin.callId, seq)
      if (status !== (action === 'undo' ? 'undone' : 'available')) {
        throw new CanvasToolError('HUA_CANVAS_HISTORY_UNAVAILABLE', '该编辑已失效，请重新读取画布。')
      }
      return Promise.resolve({ canvasId, callId: origin.callId, originalSeq: seq, seq: canvas.read(canvasId).seq })
    } catch (error) {
      if (error instanceof ToolArgsError || error instanceof CanvasToolError) throw error
      throw canvasFailure(error, logger, action)
    }
  }

  return [
    defineHuaTool({
      name: 'undo_edit',
      description: '按原始序号撤销本会话助手在当前画布的一次编辑，不影响其他作者。返回原始调用 ID 和新序号。',
      parameters, hua, output,
      execute: (args, exec) => change('undo', args, exec),
    }),
    defineHuaTool({
      name: 'redo_edit',
      description: '按原始编辑序号恢复本会话助手在当前画布已撤销的一次编辑。返回原始调用 ID 和新序号。',
      parameters, hua, output,
      execute: (args, exec) => change('redo', args, exec),
    }),
  ]
}
