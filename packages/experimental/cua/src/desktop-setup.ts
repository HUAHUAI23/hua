/** Desktop onboarding uses the current request route and never grants application access. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import { CapabilitiesResult } from './protocol.ts'
import { NativeError, type NativeClient } from './native-client.ts'
import { desktopCopy, desktopDisclosure } from './desktop-locales.ts'

async function offerSetup(ctx: Context, agent: Agent, signal: AbortSignal, provider: string, model: boolean) {
  const questions = ctx.get('userQuestions')
  if (!questions || agent.session.header.origin === 'subagent') return false
  const id = model ? 'cua-choose-model' : 'cua-system-setup'
  const question = model ? desktopCopy.model.en : desktopCopy.permissions.en + ' ' + desktopDisclosure(provider).en
  try {
    const result = await questions.ask({ agent, signal, questions: [{
      id, question, detail: provider,
      options: [{ label: model ? 'Open models' : 'Retry' }, { label: 'Later' }],
    }] })
    signal.throwIfAborted()
    const [answer] = result.answers
    return answer?.id === id && answer.selected.length === 1 && answer.selected[0] === 'Retry' && !answer.custom?.trim()
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof UserQuestionError && error.code === 'ASK_CANCELLED') return false
    throw error
  }
}

/**
 * Resolve image support before dispatching any native operation. A route change invalidates the last observation.
 * @param ctx Active computer-use runtime.
 * @returns A check that supplies the provider and the connection to use for this operation.
 */
export function desktopSetup(ctx: Context) {
  const verified = new WeakMap<Agent, { provider: string; model: string; name: string }>()
  return async (agent: Agent, signal: AbortSignal, client: NativeClient, acquireMacClient?: () => Promise<NativeClient>) => {
    const routed = agent.session.requestHeader()?.config
    const provider = routed?.provider ?? agent.options.provider
    const model = routed?.model ?? agent.options.model
    const llm = ctx.get('llm')
    if (!llm || !provider || !model) throw new NativeError('MODEL_UNAVAILABLE', 'Select a chat model with image input in Hua.')
    let route = verified.get(agent)
    if (route?.provider !== provider || route.model !== model) {
      const info = await llm.resolveModelInfo(provider, model, signal)
      signal.throwIfAborted()
      const name = llm.listProviders().find(item => item.id === provider)?.name ?? provider
      if (!info.inputModalities?.includes('image')) {
        await offerSetup(ctx, agent, signal, name, true)
        throw new NativeError('MODEL_DOES_NOT_SUPPORT_IMAGES',
          'Ask the user to switch to a model that accepts images before using computer control. Do not retry on this model.')
      }
      route = { provider, model, name }
      verified.set(agent, route)
    }
    if (acquireMacClient) {
      const ready = async (connection: NativeClient) => {
        const state = await connection.request('permissionStatus', {}, signal)
        signal.throwIfAborted()
        const permissions = CapabilitiesResult.shape.permissions.parse(state)
        return permissions.accessibility && permissions.screenRecording
      }
      if (!await ready(client)) {
        if (await offerSetup(ctx, agent, signal, route.name, false)) {
          // macOS may require quitting the helper to apply Screen Recording access.
          const current = await acquireMacClient()
          if (await ready(current)) return { provider: route.name, client: current }
        }
        throw new NativeError('SYSTEM_PERMISSIONS_REQUIRED',
          'Computer control needs Accessibility and Screen Recording in Hua settings. Continue without it. Do not retry unless requested.')
      }
    }
    return { provider: route.name, client }
  }
}
