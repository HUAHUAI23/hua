import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'
import type { CanvasAck, CanvasDelta, CanvasEdit, CanvasFrame } from '@hua/canvas-yjs/types'
import type { CanvasId, NodeId } from '@hua/ids'
import type {
  CanvasNodeReferenceItem,
  CanvasNodeReferenceRequest,
  CanvasNodeReferenceResult,
  ConversationLocateResult,
  ConversationLocateTarget,
} from '@hua/ui-layout/client'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import type { Mirror, Graph } from './mirror.ts'

export type {
  CanvasNodeReferenceItem,
  CanvasNodeReferenceRequest,
  CanvasNodeReferenceResult,
  ConversationLocateResult,
  ConversationLocateTarget,
}

/** Imperative request to isolate or exit a managed section on a mounted canvas surface. */
export interface CanvasSectionFocusChange {
  readonly canvasId: CanvasId
  readonly sectionNodeId?: NodeId | undefined
  readonly pinned?: boolean | undefined
}

export interface Actions {
  changed(id: CanvasId): void
  onAgentEdits?(listener: (ids: Iterable<string>) => void): () => void
  snapshot(id: CanvasId, vector: string): Promise<RemoteResult<CanvasDelta>>
  follow(id: CanvasId, seq: number, signal: AbortSignal): RemoteStreamHandle<CanvasFrame, CanvasAck>
  edit(id: CanvasId, edit: CanvasEdit | 'undo' | 'redo'): Promise<RemoteResult<void | number | { seq: number; nodeId: string }>>
  onReset(listener: () => void): () => void
  readonly onSectionFocus?: (listener: (request: CanvasSectionFocusChange) => void) => () => void
  readonly locateConversation?: (target: ConversationLocateTarget) => Promise<ConversationLocateResult>
  readonly openMedia?: (request: MediaViewerOpenRequest) => boolean
  readonly referenceNodes?: (request: CanvasNodeReferenceRequest) => Promise<CanvasNodeReferenceResult>
}

/** Resume a confirmed mirror after compaction, lost frames or connection reset. */
export async function synchronize(
  actions: Pick<Actions, 'snapshot' | 'follow'>, canvasId: CanvasId, mirror: Mirror, signal: AbortSignal,
  publish: (graph: Graph) => void, setOffline: (offline: boolean) => void,
): Promise<void> {
  let lastEnd = -1
  try {
    while (!signal.aborted) {
      const result = await actions.snapshot(canvasId, mirror.vector())
      signal.throwIfAborted()
      if (!result.ok) throw new Error(result.error.message)
      publish(mirror.receive(result.value, true))
      if (mirror.seq === lastEnd) throw new Error('Canvas stream ended without progress')
      setOffline(false)
      const stream = actions.follow(canvasId, mirror.seq, signal)
      try {
        for await (const frame of stream) {
          signal.throwIfAborted()
          if (frame.seq !== mirror.seq + 1) break
          const update = Uint8Array.from(atob(frame.update), char => char.charCodeAt(0))
          publish(mirror.receive({ seq: frame.seq, update, ...(frame.origin ? { origin: frame.origin } : {}) }))
          stream.send({ appliedSeq: frame.seq })
        }
      } finally {
        stream.dispose()
        lastEnd = result.value.seq
      }
    }
  } catch {
    if (!signal.aborted) setOffline(true)
  }
}
