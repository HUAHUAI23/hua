import type { CanvasId, ProjectId } from '@hua/ids'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** Input for first-message Session creation on a canvas. */
export type EnsureCanvasMainSessionRequest = { readonly projectId: ProjectId } | {
  readonly canvasId: CanvasId
  /** Defer the main binding until a user message enters the inbox. */
  readonly draft?: boolean
}

/** Session identity ready for the caller to retain and open. */
export interface EnsureCanvasMainSessionValue {
  readonly sessionId: SessionId
}

/** The canvas selected by an existing conversation, independent of the canvas's main session. */
export interface SessionCanvasValue {
  readonly canvasId: CanvasId
}
