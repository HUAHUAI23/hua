import type { AgentCostEstimate, AgentDirectAction, AgentDirectEstimate, AgentExecutionSummary } from '@mina/contracts/modules/agent-kernel'
import { directId, executionError } from './execution.service'
import { ExecutionRefusal } from '../public/execution'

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

  async page(accountId: string, userId: string, sessionId: string, planId: string, offset: number, limit: number) {
    const session = await this.deps.repository.findSession(accountId, sessionId)
    if (!session) throw notFound()
    const store = this.deps.repository.execution
    if (userId !== session.userId) throw notFound()
    const page = await store?.pageFor({ sessionId, accountId, userId, id: planId }, offset, limit)
    if (!page) throw notFound()
    return page
  }

  async estimate(accountId: string, sessionId: string, input: AgentDirectEstimate, userId?: string): Promise<{
    gateId?: string; preview?: Awaited<ReturnType<Dispatcher['plans']['preview']>>
    executionPlan?: AgentExecutionSummary; estimate?: AgentCostEstimate; refusal?: string; refusalCode?: ToolFailureCode
  }> {
    const { session, agent } = await this.open(accountId, sessionId)
    if (userId && session.userId !== userId) throw notFound()
    const found = this.dispatcher.direct(session, agent, input.tool, input.args)
    if ('entry' in found && found.entry.tool.planned) {
      try {
        if (input.previewOnly) return { preview: await this.dispatcher.plans.preview({ session, agent, ...found, callId: 'preview' }) }
        if (!input.clientRequestId) throw new HttpError(409, 'AGENT_PLAN_REQUIRED', 'Refresh to obtain a plan before submitting.')
        const executionPlan = await this.dispatcher.plans.estimate({
          session, agent, ...found, callId: directId(sessionId, input.clientRequestId),
        }, input.clientRequestId, input.expected)
        if ('refusal' in executionPlan) return executionPlan
        return { executionPlan, ...(executionPlan.status === 'proposed' && executionPlan.generation ? { gateId: executionPlan.generation.gateId } : {}),
          ...(executionPlan.quote.credits ? { estimate: { credits: executionPlan.quote.credits, units: executionPlan.quote.units } } : {}) }
      } catch (error) {
        if (error instanceof ExecutionRefusal && (error.code === 'nothing_to_do' || error.code === 'already_running')) return { refusal: error.message, refusalCode: error.code }
        return executionError(error)
      }
    }
    return this.dispatcher.estimateDirect(session, agent, { name: input.tool, args: input.args })
  }

  async run(accountId: string, sessionId: string, input: AgentDirectAction, userId?: string):
    Promise<Pick<ToolResultPayload, 'status' | 'summary' | 'code'> & { callId: string; executionPlan?: AgentExecutionSummary }> {
    const { session, agent } = await this.open(accountId, sessionId)
    if (userId && session.userId !== userId) throw notFound()
    const callId = directId(sessionId, input.clientRequestId)
    const found = this.dispatcher.direct(session, agent, input.tool, input.args)
    if ('entry' in found && found.entry.tool.planned) {
      try {
        const result = await this.dispatcher.plans.direct({ session, agent, ...found, callId }, input.clientRequestId, input.executionPlan, input.generationGateId)
        const { payload } = result
        const plan = await this.deps.repository.execution!.find(sessionId, input.executionPlan!.planId)
        if (payload.jobId) await this.wake.post(session, [{ kind: 'job', id: payload.jobId }], `direct:${callId}`)
        return { callId, status: payload.status, summary: payload.summary, ...(payload.code ? { code: payload.code } : {}),
          ...(plan ? { executionPlan: (await this.deps.repository.execution!.page(plan, 0, 1)).plan } : {}) }
      } catch (error) { return executionError(error) }
    }
    if (input.executionPlan) throw new HttpError(409, 'AGENT_REQUEST_CONFLICT', 'The selected action does not match this plan.')
    // Direct actions cannot change the user's budget.
    const repeated = Boolean(await this.deps.repository.findToolCall(session.id, callId))
    const current = await this.deps.repository.findSessionById(session.id) ?? session
    const result = await this.dispatcher.runDirect(current, agent, { id: callId, name: input.tool, args: input.args })
    const outcome = { callId, status: result.payload.status, summary: result.payload.summary, ...(result.payload.code ? { code: result.payload.code } : {}) }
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
