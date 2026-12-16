import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'
import type { CanvasAck, CanvasDelta, CanvasEdit, CanvasFrame } from '@hua/canvas-yjs/types'
import type { CanvasId } from '@hua/ids'
import type { Mirror, Graph } from './mirror.ts'

/** Target conversation or tool call to focus from a canvas node's Agent badge. */
export interface ConversationLocateTarget {
  readonly canvasId: CanvasId
  readonly nodeId: string
  readonly author: 'agent' | 'plan'
  readonly sessionId?: string
  readonly callId?: string
  readonly planRunId?: string
}

export interface Actions {
  changed(id: CanvasId): void
  snapshot(id: CanvasId, vector: string): Promise<RemoteResult<CanvasDelta>>
  follow(id: CanvasId, seq: number, signal: AbortSignal): RemoteStreamHandle<CanvasFrame, CanvasAck>
  edit(id: CanvasId, edit: CanvasEdit): Promise<RemoteResult<number>>
  onReset(listener: () => void): () => void
  locateConversation?(target: ConversationLocateTarget): void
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
