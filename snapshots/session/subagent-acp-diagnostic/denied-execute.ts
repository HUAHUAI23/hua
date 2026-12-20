/** External cancellation fixture for the parent notice after removal of the ACP provider. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { NO_START_CAPABILITIES } from '@deepseek-ai/dsh-subagent'

export const inject = ['subagents']

/**
 * Supply the denied execute result to the real delegation tool and settlement handler.
 * @param ctx - Headless scenario context.
 */
export function apply(ctx: Context): void {
  ctx.subagents.registerProvider({
    name: 'acp-diagnostic',
    capabilities: NO_START_CAPABILITIES,
    inheritsParentContext: false,
    async start() {
      return {
        id: brandString<SessionId>(randomUUID()),
        result: Promise.resolve({
          output: [],
          stopReason: 'aborted' as const,
          diagnostic: 'ACP unattended decision (policy: reject; request: execute; decision: denied)',
        }),
        dispose: () => Promise.resolve(),
      }
    },
  })
}
