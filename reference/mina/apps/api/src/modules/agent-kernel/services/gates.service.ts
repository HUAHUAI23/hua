import type { AgentGate, ResolveAgentGate } from '@mina/contracts/modules/agent-kernel'

import { HttpError } from '../../../lib/http/http-error'
import type { GateRecord } from '../agent-kernel.repository'
import type { Dispatcher } from './dispatcher'
import { addressOf, nowIso, recordObjectiveMetrics, type KernelDeps } from './kernel-deps'
import type { WakeService } from './wake.service'

export const gateFromRecord = (gate: GateRecord): AgentGate => ({
  id: gate.id, sessionId: gate.sessionId, kind: gate.kind, status: gate.status, ...(gate.tool ? { tool: gate.tool } : {}), payload: gate.payload,
  ...(gate.resolution ? { resolution: gate.resolution } : {}), createdAt: gate.createdAt, ...(gate.resolvedAt ? { resolvedAt: gate.resolvedAt } : {}),
})

const notFound = () => new HttpError(404, 'AGENT_GATE_NOT_FOUND', { fallbackMessage: 'This decision no longer exists.', messageKey: 'api_error_agent_gate_not_found' })
const settled = () => new HttpError(409, 'AGENT_GATE_SETTLED', { fallbackMessage: 'This decision was already taken.', messageKey: 'api_error_agent_gate_settled' })
const mismatch = () => new HttpError(422, 'AGENT_GATE_DECISION_INVALID', { fallbackMessage: 'That decision does not apply here.', messageKey: 'api_error_agent_gate_decision_invalid' })

/**
 * The person's decisions (docs/design/agent-plaza/01 §4). An approval runs the exact call that
 * was stored when it was requested; the model has no chance to change it afterwards. Every
 * decision reaches the model as a notice.
 */
/** How long a gate waited for the person. */
const waited = (gate: GateRecord, timestamp: string): number => Math.max(0, Date.parse(timestamp) - Date.parse(gate.createdAt))

export class GatesService {
  constructor(private readonly deps: KernelDeps, private readonly dispatcher: Dispatcher, private readonly wake: WakeService) {}

  async resolve(accountId: string, userId: string, sessionId: string, gateId: string, input: ResolveAgentGate): Promise<void> {
    const repository = this.deps.repository
    const session = await repository.findSession(accountId, sessionId)
    if (!session) throw notFound()
    const gate = await repository.findGate(session.id, gateId)
    if (!gate) throw notFound()
    if (gate.status !== 'open') throw settled()
    const allowed: Record<GateRecord['kind'], ReadonlyArray<ResolveAgentGate['decision']>> = { approval: ['approve', 'reject'], review: ['pass', 'reject'], question: ['answer'] }
    if (!(allowed[gate.kind] ?? []).includes(input.decision)) throw mismatch()
    const timestamp = nowIso(this.deps)
    const agent = this.deps.catalog.get(session.agentKey)
    const expectedScope = gate.objectiveId && gate.objectiveRevision !== undefined && gate.controlRevision !== undefined
      ? { objectiveId: gate.objectiveId, objectiveRevision: gate.objectiveRevision, controlRevision: gate.controlRevision } : undefined
    if (input.decision === 'approve' && session.workMode === 'task') {
      const objective = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId) : undefined
      if (!expectedScope || !objective || session.paused || objective.id !== expectedScope.objectiveId
        || objective.revision !== expectedScope.objectiveRevision || objective.controlRevision !== expectedScope.controlRevision
        || !['active', 'waiting'].includes(objective.status)) {
        await repository.resolveGate(gate.id, { status: 'superseded', timestamp })
        throw settled()
      }
    }

    if (input.decision === 'approve') {
      // Between closing the gate and recording the approved call's intent nothing else owns the
      // task: mark the session active first so orphan recovery does not step in.
      await repository.updateSession(session.id, { lastActivityAt: timestamp })
      const resolved = await repository.resolveGate(gate.id, { status: 'approved', userId, timestamp,
        ...(expectedScope ? { expectedScope } : {}), ...(input.grant ? { resolution: { granted: true } } : {}) })
      if (!resolved) throw settled()
      await recordObjectiveMetrics(this.deps, session, { approvalAcceptedCount: 1, personWaitMs: waited(gate, timestamp) })
      // Approving a call that exceeds the budget is what raises the budget by the difference.
      const raise = input.addBudget ?? gate.payload.overBudgetBy ?? 0
      const locked = await repository.lockSession(session.id, async current => ({ value: undefined, patch: {
        ...(input.grant && gate.tool && !current.granted.includes(gate.tool) ? { granted: [...current.granted, gate.tool] } : {}),
        ...(raise > 0 && current.budgetCredits !== undefined ? { budgetCredits: current.budgetCredits + raise } : {}),
      } }))
      const current = locked?.session ?? session
      if (raise > 0) {
        const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId) : await repository.findOpenObjective(current.id)
        if (objective) await repository.updateObjective(objective.id, { budgetCredits: (objective.budgetCredits ?? 0) + raise })
      }
      const result = agent ? await this.dispatcher.runApproved(current, agent, gate)
        : { payload: { callId: gate.callId ?? '', name: gate.tool ?? '', status: 'error', summary: 'The agent is no longer available.' }, cards: [], suspends: false }
      await repository.appendItems(session, [{ kind: 'notice', refId: `gate:${gate.id}`, payload: {
        text: `The person approved ${gate.tool} (gate ${gate.id})${input.grant ? ` and will not be asked about this tool again in this session${current.budgetCredits === undefined ? '' : ', within the session budget'}` : ''}. Result: ${result.payload.status} — ${result.payload.summary}${result.payload.data !== undefined ? `\n${JSON.stringify(result.payload.data)}` : ''}` } }])
      if (result.suspends) {
        // The work runs in the background now; the model hears about it when it ends.
        const cards = result.cards.map(card => ({ kind: card.kind as 'job', id: card.id, ...(card.label ? { label: card.label } : {}) }))
        await this.wake.post(current, cards, `gate:${gate.id}`)
        await this.wake.release(session.id)
      } else await this.wake.wake(session.id, result.cards, `gate:${gate.id}`)
      this.deps.transcript.signal(addressOf(session), 'gate')
      return
    }

    const note = input.decision === 'reject' ? input.note?.trim() : undefined
    const text = input.decision === 'reject'
      ? gate.kind === 'approval'
        ? `The person declined ${gate.tool} (gate ${gate.id})${note ? `: ${note}` : ' without giving a reason'}. Do not repeat the same call unchanged.`
        : `The person did not accept ${gate.payload.title} (gate ${gate.id})${note ? `: ${note}` : ''}. Revise it as they ask, or ask what should change.`
      : input.decision === 'pass'
        ? `The person reviewed and accepted ${gate.payload.title} (gate ${gate.id}). Its current version, including any edit of theirs, is the one to build on.`
        : `The person answered "${gate.payload.title}" (gate ${gate.id}): ${input.optionId ? gate.payload.options?.find(option => option.id === input.optionId)?.label ?? input.optionId : ''}${input.text ? `${input.optionId ? ' — ' : ''}${input.text}` : ''}`
    const resolved = await repository.resolveGate(gate.id, {
      status: input.decision === 'reject' ? 'rejected' : input.decision === 'pass' ? 'approved' : 'answered', userId, timestamp,
      resolution: input.decision === 'reject' ? { ...(note ? { note } : {}) }
        : input.decision === 'answer' ? { ...(input.optionId ? { optionId: input.optionId } : {}), ...(input.text ? { text: input.text } : {}) } : {},
    })
    if (!resolved) throw settled()
    await recordObjectiveMetrics(this.deps, session, { personWaitMs: waited(gate, timestamp) })
    // Review rejection is a content revision, not a declined authorization. Keep the
    // authorization metric limited to approval gates so it remains actionable.
    if (input.decision === 'reject' && gate.kind === 'approval') await recordObjectiveMetrics(this.deps, session, { approvalRejectedCount: 1 })
    await repository.appendItems(session, [{ kind: 'notice', refId: `gate:${gate.id}`, payload: { text } }])
    await this.wake.wake(session.id, [], `gate:${gate.id}`)
    this.deps.transcript.signal(addressOf(session), 'gate')
  }
}
