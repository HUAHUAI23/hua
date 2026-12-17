import type { CanvasChange, CanvasService, CanvasSnapshot } from '@hua/canvas'
import type { CanvasId } from '@hua/ids'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'

type NodeType = CanvasSnapshot['nodes'][number]['data']['nodeType']

/** A current, model-independent description of one bound canvas. */
export interface CanvasFactsOverview {
  readonly title: string
  readonly totalNodes: number
  /** Includes zeroes for known types and an extra count for unrecognized types when present. */
  readonly typeCounts: Readonly<Record<NodeType, number> & { other?: number }>
}

/** The first facts value read for a Session. */
export interface CanvasFactsSnapshot {
  readonly canvasId: CanvasId
  readonly seq: number
  readonly fingerprint: string
  readonly overview: CanvasFactsOverview
}

/** Changes read after a previously recorded canvas sequence. */
export interface CanvasFactsDelta {
  readonly canvasId: CanvasId
  readonly seq: number
  readonly fingerprint: string
  readonly changes: readonly CanvasChange[]
}

/** Service Definition consumed by the Agent facts hook. */
export interface HuaFacts {
  /** Read the current overview for the Session's bound canvas. */
  snapshot(sessionId: SessionId): Promise<CanvasFactsSnapshot | undefined>
  /** Read persisted changes after a canvas sequence. */
  changes(sessionId: SessionId, sinceSeq: number): Promise<CanvasFactsDelta>
}

/** Shared dependency contract used by the Host implementation. */
export type FactsCanvas = Pick<CanvasService, 'canvasForSession' | 'get' | 'read' | 'fingerprint' | 'describeChanges'>

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host facts service for the current Agent Session. */
    huaFacts: HuaFacts
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface IgnorableSessionEventMap {
    'hua/facts-injected': true
    'hua/facts-watermark': true
    'hua/facts-read-failed': true
  }

  interface SessionEventMap {
    /** Records a facts message after its user/message event was accepted. */
    'hua/facts-injected': {
      sessionId: SessionId
      canvasId: CanvasId
      seq: number
      fingerprint: string
      messageId: MessageId
      factKind: 'overview' | 'changes'
      includedCount: number
      collapsedCount: number
    }
    /** Advances the facts cursor across changes made only by Agent or plan work. */
    'hua/facts-watermark': {
      sessionId: SessionId
      canvasId: CanvasId
      seq: number
      fingerprint: string
    }
    /** Records a facts read failure after its corrective user message was accepted. */
    'hua/facts-read-failed': {
      sessionId: SessionId
      canvasId?: CanvasId
      errorCode: string
      messageId: MessageId
    }
  }
}
