/** Canvas-scoped flow subscriptions and output selection. */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { CanvasTarget } from '@hua/canvas-yjs/types'
import { CanvasIdSchema, NodeIdSchema, SelectedOutputSchema } from '@hua/contracts'
import { FlowError, type FlowRunView } from './contract.ts'

/** Remote clients can follow runs and change selections under a Host-assigned origin. */
export class FlowsRemoteController extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'canvas', 'flows']

  private readonly lifetime = new AbortController()

  constructor(ctx: Context) {
    super(ctx, 'flowsRemote', { namespace: 'flows' })
    ctx.effect(() => () => { this.lifetime.abort() }, 'flows subscriptions')
  }

  /**
   * Applies a selection under the connected person's identity.
   * @param target - Canvas containing the generation node.
   * @param nodeId - Node whose output will be used downstream.
   * @param selected - Successful item or null to resume automatic selection.
   */
  @Remote('selectOutput')
  selectOutput(target: CanvasTarget, nodeId: string, selected: { taskId: string; index: number } | null): void {
    const peer = this.ctx.invocation?.peer
    const canvas = CanvasIdSchema.safeParse(target.canvasId)
    const node = NodeIdSchema.safeParse(nodeId)
    const item = SelectedOutputSchema.nullable().safeParse(selected)
    if (!peer || !canvas.success || !node.success || !item.success) throw new FlowError('HUA_FLOW_TARGET_INVALID')
    this.ctx.flows.selectOutput(canvas.data, node.data, item.data, { author: 'person', clientId: peer.id })
  }

  /**
   * @param target - Canvas to observe.
   * @param signal - Remote subscriber lifetime.
   * @returns Future run changes in commit order until disconnect or plugin disposal.
   */
  @Remote({ mode: 'stream' })
  follow(target: CanvasTarget, signal: AbortSignal): AsyncIterable<FlowRunView> {
    const canvasId = CanvasIdSchema.parse(target.canvasId)
    this.ctx.canvas.get(canvasId)
    const lifetime = AbortSignal.any([signal, this.lifetime.signal])
    if (lifetime.aborted) return (async function* () {})()
    this.ctx.flows.observe(canvasId)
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
    return (async function* () {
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
    })()
  }
}
