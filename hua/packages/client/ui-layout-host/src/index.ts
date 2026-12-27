import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@hua/policy'
import { CanvasError } from '@hua/canvas'
import type {} from '@hua/canvas/selection'
import { uuidv7 } from '@hua/ids'
import type { EnsureCanvasMainSessionRequest, EnsureCanvasMainSessionValue, SessionCanvasValue } from './types.ts'

/** UI-LAYOUT owns the first-message Session lifecycle. */
export class CanvasSessionRemoteController extends TypertRemoteService {
  static inject = ['canvas', 'canvasSelection', 'huaPolicy', 'remoteAccess', 'sessionController', 'typert', 'typertGateway']
  private readonly opening = new Map<SessionId, Promise<void>>()

  constructor(ctx: Context) {
    super(ctx, 'canvasSessionRemote', { namespace: 'canvasLayout' })
  }

  /** Bind a candidate Session identity before creating it, making concurrent calls idempotent. */
  @Remote('ensureMainSession')
  async ensureMainSession(request: EnsureCanvasMainSessionRequest, signal: AbortSignal): Promise<EnsureCanvasMainSessionValue> {
    signal.throwIfAborted()
    const meta = this.ctx.canvas.list().find(canvas => canvas.id === request.canvasId)
    if (meta === undefined) throw new CanvasError('Canvas was not found', 'HUA_CANVAS_NOT_FOUND')
    const sessionId = meta.sessionId ?? this.ctx.canvas.bindSession(request.canvasId, SessionId(uuidv7()))
    let pending = this.opening.get(sessionId)
    if (pending === undefined) {
      pending = this.openSession(sessionId).finally(() => { this.opening.delete(sessionId) })
      this.opening.set(sessionId, pending)
    }
    await pending
    signal.throwIfAborted()
    return { sessionId }
  }

  /** Open the assistant's current target, creating it only on an explicit request from the desktop owner. */
  @Remote
  async openSessionCanvas(sessionId: SessionId): Promise<SessionCanvasValue> {
    const agent = await this.ownerAgent(sessionId)
    return { canvasId: this.ctx.canvasSelection.target(this.ctx.canvas, agent.session) }
  }

  /** Only the desktop owner may read or change media generation permission. */
  @Remote
  async generationPermission(sessionId: SessionId, direct: boolean | null): Promise<boolean> {
    const { session } = await this.ownerAgent(sessionId)
    if (direct !== null) this.ctx.huaPolicy.setDirect(session, direct)
    return this.ctx.huaPolicy.direct(session)
  }

  private async ownerAgent(sessionId: SessionId) {
    const peer = this.ctx.invocation?.peer
    if (peer?.principal.kind !== 'owner' || peer.signal.aborted) {
      throw new CanvasError('This action requires the session owner', 'HUA_CANVAS_NOT_FOUND')
    }
    const result = await this.ctx.sessionController.resolveAgent(sessionId)
    if ('error' in result) throw result.error
    peer.signal.throwIfAborted()
    return result.agent
  }

  private async openSession(sessionId: SessionId): Promise<void> {
    const resolved = await this.ctx.sessionController.resolveAgent(sessionId)
    if (!('error' in resolved)) return
    if (resolved.error.code !== 'session/not-found') throw resolved.error
    const created = await this.ctx.sessionController.create({ sessionId })
    if (created.sessionId !== sessionId) {
      throw new CanvasError('Session binding does not match the created Session', 'HUA_CANVAS_STORAGE_FAILED')
    }
  }
}

/** Register the first-message command with the desktop Host. */
export function apply(ctx: Context): void {
  ctx.plugin(CanvasSessionRemoteController)
}
