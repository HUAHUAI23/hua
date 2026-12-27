import type { CanvasId } from '@hua/ids'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Input for first-message Session creation on a canvas. */
export interface EnsureCanvasMainSessionRequest {
  readonly canvasId: CanvasId
}

/** Bound Session identity ready for the caller to retain and open. */
export interface EnsureCanvasMainSessionValue {
  readonly sessionId: SessionId
}

/** The canvas selected by an existing conversation, independent of the canvas's main session. */
export interface SessionCanvasValue {
  readonly canvasId: CanvasId
}
