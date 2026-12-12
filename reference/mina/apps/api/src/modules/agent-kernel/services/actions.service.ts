import type { AgentCostEstimate, AgentDirectAction } from '@mina/contracts/modules/agent-kernel'
import { createHash } from 'node:crypto'

import { HttpError } from '../../../lib/http/http-error'
import type { ToolFailureCode, ToolResultPayload } from '../domain/transcript'
import type { Dispatcher } from './dispatcher'
import { addressOf, type KernelDeps } from './kernel-deps'
import type { WakeService } from './wake.service'

const notFound = () => new HttpError(404, 'AGENT_SESSION_NOT_FOUND', { fallbackMessage: 'This session no longer exists.', messageKey: 'api_error_agent_session_not_found' })

/**
 * Work the person starts themselves from a workspace panel (docs/design/agent-plaza/02 §6):
 * an exact tool call with the arguments the panel set, run without a model step. The model
 * hears about it as a notice, and about its background work when that ends, like any other.
 */
export class ActionsService {
  constructor(private readonly deps: KernelDeps, private readonly dispatcher: Dispatcher, private readonly wake: WakeService) {}

  private async open(accountId: string, sessionId: string) {
    const session = await this.deps.repository.findSession(accountId, sessionId)
    const agent = session ? this.deps.catalog.get(session.agentKey) : undefined
    if (!session || !agent) throw notFound()
    return { session, agent }
  }

  async estimate(accountId: string, sessionId: string, input: Pick<AgentDirectAction, 'tool' | 'args'>): Promise<{ estimate?: AgentCostEstimate; refusal?: string; refusalCode?: ToolFailureCode }> {
    const { session, agent } = await this.open(accountId, sessionId)
    return this.dispatcher.estimateDirect(session, agent, { name: input.tool, args: input.args })
  }

  async run(accountId: string, sessionId: string, input: AgentDirectAction): Promise<Pick<ToolResultPayload, 'status' | 'summary' | 'code'>> {
    const { session, agent } = await this.open(accountId, sessionId)
    // The same request sent twice is one call: the ledger keys it by this id.
    const callId = `direct_${createHash('sha256').update(`${session.id}:${input.clientRequestId}`).digest('hex').slice(0, 24)}`
    // The person's click authorizes the spend: a budget it would exceed is raised by the difference.
    const repeated = Boolean(await this.deps.repository.findToolCall(session.id, callId))
    const estimate = repeated ? {} : await this.dispatcher.estimateDirect(session, agent, { name: input.tool, args: input.args })
    const credits = estimate.estimate?.credits ?? 0
    if (credits > 0 && session.budgetCredits !== undefined) {
      const over = session.spentCredits + session.reservedCredits + credits - session.budgetCredits
      if (over > 0) {
        await this.deps.repository.lockSession(session.id, async current => ({ value: undefined, patch: { budgetCredits: (current.budgetCredits ?? 0) + over } }))
        const objective = session.activeObjectiveId ? await this.deps.repository.findObjective(session.activeObjectiveId) : await this.deps.repository.findOpenObjective(session.id)
        if (objective) await this.deps.repository.updateObjective(objective.id, { budgetCredits: (objective.budgetCredits ?? 0) + over })
      }
    }
    const current = await this.deps.repository.findSessionById(session.id) ?? session
    const result = await this.dispatcher.runDirect(current, agent, { id: callId, name: input.tool, args: input.args })
    const outcome = { status: result.payload.status, summary: result.payload.summary, ...(result.payload.code ? { code: result.payload.code } : {}) }
    if (repeated) return outcome
    await this.deps.repository.appendItems(current, [{ kind: 'notice', refId: `direct:${callId}`, payload: {
      text: `The person ran ${input.tool} themselves from the workspace (call ${callId}) with ${JSON.stringify(input.args)}. Result: ${result.payload.status} — ${result.payload.summary}`,
      reason: 'direct_action',
    } }])
    if (result.suspends && result.payload.status === 'started') {
      // The work runs in the background; the model hears about it when it ends.
      const cards = result.cards.map(card => ({ kind: card.kind as 'job', id: card.id, ...(card.label ? { label: card.label } : {}) }))
      await this.wake.post(current, cards, `direct:${callId}`)
      await this.wake.release(current.id)
    }
    this.deps.transcript.signal(addressOf(current), 'gate')
    return outcome
  }
}
