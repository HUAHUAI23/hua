import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@hua/playbooks'
import type {} from '@hua/policy'
import { CanvasError, type CanvasWorkspace } from '@hua/canvas'
import type {} from '@hua/canvas/selection'
import type { CanvasId } from '@hua/ids'
import type { EnsureCanvasMainSessionRequest, EnsureCanvasMainSessionValue, SessionCanvasValue } from './types.ts'

/** UI-LAYOUT owns the first-message Session lifecycle. */
export class CanvasSessionRemoteController extends TypertRemoteService {
  static inject = ['canvas', 'canvasSelection', 'huaPolicy', 'remoteAccess', 'sessionController', 'typert', 'typertGateway']
  private readonly opening = new Map<SessionId, Promise<void>>()

  private readonly drafts = new Map<SessionId, CanvasId>()

  constructor(ctx: Context) {
    super(ctx, 'canvasSessionRemote', { namespace: 'canvasLayout' })
    this.ctx.on('agent/inbox/inserted', ({ agent, message }) => {
      if (message.source.kind !== 'user') return
      const id = agent.session.id
      const canvasId = this.drafts.get(id)
      if (canvasId) {
        const bound = this.ctx.canvas.bindSession(canvasId, id)
        if (bound !== id) throw new CanvasError('Canvas session changed', 'HUA_CANVAS_STORAGE_FAILED')
        this.drafts.delete(id)
      }
      this.ctx.canvasSelection.recordMain(this.ctx.canvas, agent.session)
    })
  }

  /** Reuse the same blank Session on reopen, including after a Host restart. Explicit consumers bind immediately. */
  @Remote('ensureMainSession')
  async ensureMainSession(request: EnsureCanvasMainSessionRequest, signal: AbortSignal): Promise<EnsureCanvasMainSessionValue> {
    signal.throwIfAborted()
    if ('scriptId' in request) {
      const peer = this.ctx.invocation?.peer
      if (peer?.signal.aborted) {
        throw new CanvasError('作品不可用', 'HUA_CANVAS_NOT_FOUND')
      }
      const service = this.ctx.get('playbooks')
      if (!service?.ensureSession) throw new CanvasError('文字创作不可用', 'HUA_CANVAS_NOT_FOUND')
      const sessionId = await service.ensureSession(request.scriptId)
      signal.throwIfAborted()
      return { sessionId }
    }
    const meta = this.ctx.canvas.list().find(canvas => canvas.id === request.canvasId)
    if (meta === undefined) throw new CanvasError('Canvas was not found', 'HUA_CANVAS_NOT_FOUND')
    const candidate = SessionId(`canvas-${meta.id}`)
    const draft = !meta.sessionId && request.draft
    const sessionId = meta.sessionId ?? (draft ? candidate : this.ctx.canvas.bindSession(meta.id, candidate))
    if (draft) this.drafts.set(sessionId, meta.id)
    else this.drafts.delete(sessionId)
    const owner = meta.projectId ? this.ctx.canvas.workspaces?.().find(item => item.projectId === meta.projectId) : undefined
    return this.ensureSession(sessionId, signal, owner)
  }

  private async ensureSession(sessionId: SessionId, signal: AbortSignal, owner?: CanvasWorkspace) {
    let pending = this.opening.get(sessionId)
    if (pending === undefined) {
      pending = this.openSession(sessionId, owner).finally(() => { this.opening.delete(sessionId) })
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

  private async openSession(sessionId: SessionId, owner?: CanvasWorkspace): Promise<void> {
    const resolved = await this.ctx.sessionController.resolveAgent(sessionId)
    if (!('error' in resolved)) return
    if (resolved.error.code !== 'session/not-found') throw resolved.error
    const created = await this.ctx.sessionController.create({
      sessionId, ...(owner?.workspaceId ? { workspaceId: owner.workspaceId } : owner ? { cwd: owner.path } : {}),
    })
    if (created.sessionId !== sessionId) {
      throw new CanvasError('Session binding does not match the created Session', 'HUA_CANVAS_STORAGE_FAILED')
    }
  }
}

/** Register the first-message command with the desktop Host. */
export function apply(ctx: Context): void {
  ctx.plugin(CanvasSessionRemoteController)
}
