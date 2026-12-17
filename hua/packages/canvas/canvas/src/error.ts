/** Host 画布服务的稳定错误。 */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable failures returned by the Host Canvas Service. */
export const HUA_CANVAS_ERROR_CODES = [
  'HUA_CANVAS_NOT_FOUND',
  'HUA_CANVAS_NODE_NOT_FOUND',
  'HUA_CANVAS_OP_INVALID',
  'HUA_CANVAS_GRAPH_INVALID',
  'HUA_CANVAS_FORBIDDEN',
  'HUA_CANVAS_FINGERPRINT_CONFLICT',
  'HUA_CANVAS_PLAN_BLOCKED',
  'HUA_CANVAS_STORAGE_FAILED',
  'HUA_CANVAS_TEXT_CONFLICT',
  'HUA_CANVAS_SYNC_INVALID',
  'HUA_CANVAS_CHANGE_CURSOR_EXPIRED',
  'HUA_CANVAS_CHANGE_HISTORY_UNAVAILABLE',
] as const

/** Stable Canvas Service failure code. */
export type CanvasErrorCode = typeof HUA_CANVAS_ERROR_CODES[number]

/** A Canvas Service failure safe to return over the Client Remote. */
export class CanvasError extends HarnessError {
  override readonly code: CanvasErrorCode

  constructor(message: string, code: CanvasErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'CanvasError'
    this.code = code
  }
}
