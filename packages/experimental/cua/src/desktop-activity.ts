/** Optional status and user cancellation over the private Desktop Host IPC connection. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { emitAgentEvent, type Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { RUN_CODE_NAME } from '@deepseek-ai/dsh-tools'
import type { CuaHeldInputs } from './held-inputs.ts'
import { NativeError } from './native-client.ts'

interface Activity {
  readonly id: string
  name?: string
  pending: number
}

/** Only the direct child of a Main that handles CUA messages may publish them.
 * @returns The private IPC endpoint, absent outside a supporting Desktop Host.
 */
export function desktopParent() {
  if (process.env.DSH_CUA_PARENT_PID !== String(process.ppid) || !process.connected) return
  return {
    listen(receive: (message: unknown) => void) {
      process.on('message', receive)
      return () => { process.off('message', receive) }
    },
    send(id: string, name: string | null, failed: (error: Error | null) => void) {
      process.send?.({ type: 'cua-activity', id, name }, failed)
    },
  }
}

/** Keep a single stop target through nested programs, native calls and retained input. */
export class DesktopActivity {
  private readonly active = new Map<Agent, Activity>()

  /** @param ctx Provider owning program events and diagnostics.
   * @param parent Private connection to Electron Main.
   */
  constructor(private readonly ctx: Context, private readonly parent: NonNullable<ReturnType<typeof desktopParent>>) {}

  /** @param agent Owner of a program, native call or held input.
   * @returns Release of this use, after native cleanup when input was retained.
   */
  retain(agent: Agent): () => void {
    const activity: Activity = this.active.get(agent) ?? { id: randomUUID(), pending: 0 }
    this.active.set(agent, activity)
    activity.pending++
    return () => {
      if (--activity.pending === 0 && this.active.delete(agent) && activity.name !== undefined) this.publish(activity.id, null)
    }
  }

  /** @param agent Agent dispatching an authorized operation.
   * @param name Application label from the selected native identity.
   */
  show(agent: Agent, name: string): void {
    const activity = this.active.get(agent)
    if (!activity || activity.name === name) return
    activity.name = name
    this.publish(activity.id, name)
  }

  private publish(id: string, name: string | null): void {
    const failed = (error: unknown): void => {
      if (error) this.ctx.logger.warn('Desktop Computer Use status unavailable: %s', error)
    }
    try { this.parent.send(id, name, failed) } catch (error) { failed(error) }
  }

  /** Queue after cancellation clears the inbox, without waking an idle Agent or awaiting native cleanup. */
  private recordUserStop(agent: Agent): void {
    try {
      agent.inject(createUserMessage({
        source: { kind: 'cua-activity', form: 'notice', summary: 'User stopped computer use' },
        content: [{ type: 'text', text: '<system-reminder>\nThe user stopped computer use. Do not retry the interrupted actions unless the user asks you to resume.\n</system-reminder>' }],
      }))
    } catch (error) {
      this.ctx.logger.error('Could not record the user stop for task %s: %s', agent.id, error)
      emitAgentEvent(this.ctx, agent, 'agent/error', { turn: this.ctx.agents.turnBoundaryOf(agent.session).lastTurn, step: 0,
        error: new NativeError('STOP_NOTICE_FAILED', 'Could not notify the assistant that the user stopped computer use', { cause: error }) })
    }
  }

  /** @param inputs Provider's input owner, including holds surviving an idle turn.
   * @returns Disposers for program observation and the private IPC listener.
   */
  *install(inputs: CuaHeldInputs | undefined): Generator<() => void> {
    yield this.ctx.on('tools/execute', async (execution, next) => {
      if (!execution.agent || ![RUN_CODE_NAME, 'cua_run_code', 'cua'].includes(execution.name)) return next()
      const finish = this.retain(execution.agent)
      try { return await next() } finally { finish() }
    })
    yield this.parent.listen((message) => {
      if (!message || typeof message !== 'object' || !('type' in message)) return
      const shutdown = message.type === 'shutdown'
      for (const [agent, activity] of this.active) {
        if (activity.name === undefined) continue
        if (!shutdown && !(message.type === 'cua-stop' && 'id' in message && message.id === activity.id)) continue
        try {
          if (agent.status === 'running') agent.cancel({ kind: shutdown ? 'disposed' : 'user' })
        } catch (error) { this.ctx.logger.error('Desktop Computer Use cancellation failed: %s', error) }
        // close already reports native cleanup failures to the Agent and blocks further input.
        void inputs?.release(agent).catch(() => undefined)
        if (!shutdown) this.recordUserStop(agent)
      }
    })
    yield () => {
      for (const activity of this.active.values()) if (activity.name !== undefined) this.publish(activity.id, null)
      this.active.clear()
    }
  }
}
