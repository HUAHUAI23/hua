/** Snapshot-only bridge from the delegation tool to a separate SDK profile. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { fixtureImport } from './fixture-import.ts'

const { brandString }: typeof import('@deepseek-ai/dsh-brand') = await import(fixtureImport('@deepseek-ai/dsh-brand'))
const { DeepSeekHarness }: typeof import('@deepseek-ai/dsh-sdk-client') = await import(fixtureImport('@deepseek-ai/dsh-sdk-client'))
const { AssistantOutputFold, NO_START_CAPABILITIES, settleRunResult, subprocessRunHandle }: typeof import('@deepseek-ai/dsh-subagent') = await import(fixtureImport('@deepseek-ai/dsh-subagent'))

export const inject = ['subagents']

interface Config {
  providerName?: string
  profile: string
  patches: string[]
  dshHome: string
  provider: string
  model: string
  env: Record<string, string>
}

/**
 * Run the recorded text delegation with the route selected by the parent tool.
 * @param ctx - SDK scenario context.
 * @param config - Child profile, defaults and private storage.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.subagents.registerProvider({
    name: config.providerName ?? 'dsh-sdk',
    capabilities: { ...NO_START_CAPABILITIES, agentOptions: true },
    agentRouteDefaults: { provider: config.provider, model: config.model },
    inheritsParentContext: false,
    async start({ prompt, signal, cwd, agentOptions }) {
      signal.throwIfAborted()
      const [block] = prompt
      if (prompt.length !== 1 || block?.type !== 'text') throw new Error('Expected one delegated text prompt')
      const harness = new DeepSeekHarness({
        profile: config.profile,
        patches: config.patches,
        dshHome: config.dshHome,
        initializeTimeoutMs: 110_000,
        requestTimeoutMs: 110_000,
        processCwd: cwd,
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, TZ: 'UTC', ...config.env },
        provider: agentOptions?.provider ?? config.provider,
        model: agentOptions?.model ?? config.model,
        ...agentOptions?.maxTokens === undefined ? {} : { maxTokens: agentOptions.maxTokens },
        ...agentOptions?.reasoningEffort === undefined ? {} : { reasoningEffort: agentOptions.reasoningEffort },
      })
      let closing: Promise<void> | undefined
      const teardown = () => closing ??= harness.close()
      const onAbort = (): void => { void teardown().catch(error => ctx.logger.warn(error)) }
      signal.addEventListener('abort', onAbort, { once: true })
      const fold = new AssistantOutputFold()
      const collectOutput = () => fold.collect() ?? []
      const result = settleRunResult({
        signal, onAbort, collectOutput,
        cancelled: () => closing !== undefined,
        onError: error => ctx.logger.warn(error),
        async attempt() {
          await harness.start()
          const session = harness.session('session-' + randomUUID().replaceAll('-', ''))
          await session.setWorkingDirectory(cwd)
          const turn = await session.run(block.text, { timeZone: 'UTC' })
          for (const event of turn.events) fold.push(event)
          const output = collectOutput()
          if (turn.finishReason === 'completed') return { output, stopReason: 'completed' }
          if (turn.finishReason !== 'error') throw new Error(`Unexpected SDK finish: ${turn.finishReason}`)
          return {
            output, stopReason: 'error',
            diagnostic: 'Subagent failure (provider: DSH SDK; stage: session-run; category: child-error)',
          }
        },
      })
      return subprocessRunHandle({
        id: brandString<SessionId>(randomUUID()), result, signal, onAbort,
        requestCancel: onAbort, teardown,
      })
    },
  })
}
