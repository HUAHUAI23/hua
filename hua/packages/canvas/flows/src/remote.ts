/** Canvas-scoped subscriptions to committed flow snapshots. */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { CanvasTarget } from '@hua/canvas-yjs/types'
import { CanvasIdSchema } from '@hua/contracts'
import type { FlowRunView } from './contract.ts'

/** The client chooses a canvas but cannot assign an origin or submit tasks through this stream. */
export class FlowsRemoteController extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'canvas', 'flows']

  private readonly lifetime = new AbortController()

  constructor(ctx: Context) {
    super(ctx, 'flowsRemote', { namespace: 'flows' })
    ctx.effect(() => () => { this.lifetime.abort() }, 'flows subscriptions')
  }

  /**
   * @param target - Canvas to observe.
   * @param signal - Remote subscriber lifetime.
   * @returns Future run changes in commit order until disconnect or plugin disposal.
   */
  @Remote({ mode: 'stream' })
  async *follow(target: CanvasTarget, signal: AbortSignal): AsyncIterable<FlowRunView> {
    const canvasId = CanvasIdSchema.parse(target.canvasId)
    this.ctx.canvas.get(canvasId)
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    if (lifetime.aborted) return
    const pending: FlowRunView[] = []
    let ready = Promise.withResolvers<void>()
    const stop = this.ctx.on('hua/canvas/run-state', view => {
      if (view.canvasId === canvasId) {
        pending.push(view)
        ready.resolve()
      }
    })
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      stop()
      ready.resolve()
    }
    lifetime.addEventListener('abort', close, { once: true })
    try {
      while (!lifetime.aborted) {
        const next = pending.shift()
        if (next) yield next
        else {
          await ready.promise
          ready = Promise.withResolvers<void>()
        }
      }
    } finally {
      lifetime.removeEventListener('abort', close)
      close()
    }
  }
}
