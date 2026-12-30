import type { AgentGate, ResolveAgentGate } from '@mina/contracts/modules/agent-kernel'

import { HttpError } from '../../../lib/http/http-error'
import type { GateRecord, GenerationSelection } from '../agent-kernel.repository'
import { ToolRejectedError } from '../public/capability'
import { reviewKey, sameReview } from '../domain/reviews'
import { observationPendingLocked } from '../domain/observations'
import { executionError } from './execution.service'
import type { Dispatcher } from './dispatcher'
import { addressOf, refOf, nowIso, recordObjectiveMetrics, type KernelDeps } from './kernel-deps'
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

  /** A direct workspace save replaces what was shown. It never grants approval for the new draft. */
  async withdrawReview(accountId: string, sessionId: string, gateId: string) {
    const { repository } = this.deps
    const locked = await repository.lockSession(sessionId, async (session, tx) => {
      if (session.accountId !== accountId) throw notFound()
      const gate = await repository.findGate(session.id, gateId, tx)
      if (!gate || gate.kind !== 'review' || gate.status !== 'open') return { value: false }
      if (!await repository.resolveGate(gate.id, { status: 'superseded', timestamp: nowIso(this.deps) }, tx)) return { value: false }
      await repository.appendItems(session, [{ kind: 'notice', refId: `gate:${gate.id}`, payload: {
        text: `The person changed the work under review at ${gate.id}. The old version was not approved. The new draft has not been submitted for review.`,
      } }], tx)
      return { value: true, patch: { lastActivityAt: nowIso(this.deps) } }
    })
    if (locked?.value) this.deps.transcript.signal(addressOf(locked.session), 'gate')
  }

  async resolve(accountId: string, userId: string, sessionId: string, gateId: string, input: ResolveAgentGate): Promise<void> {
    const repository = this.deps.repository
    const session = await repository.findSession(accountId, sessionId)
    if (!session) throw notFound()
    const gate = await repository.findGate(session.id, gateId)
    if (!gate) throw notFound()
    if (session.userId !== userId) throw notFound()
    if (gate.status !== 'open' && !(gate.planId && gate.status === 'approved' && input.decision === 'approve')) throw settled()
    const allowed: Record<GateRecord['kind'], ReadonlyArray<ResolveAgentGate['decision']>> = { approval: ['approve', 'reject'], review: ['pass', 'reject'], question: ['answer'] }
    if (!(allowed[gate.kind] ?? []).includes(input.decision)) throw mismatch()
    if (input.decision === 'answer' && (input.optionId && !gate.payload.options?.some(option => option.id === input.optionId && !option.action)
      || input.text && !gate.payload.allowCustom || !input.optionId && !input.text?.trim())) throw mismatch()
    if (input.decision === 'approve' && input.addBudget !== undefined && input.addBudget !== (gate.payload.overBudgetBy ?? 0)) throw mismatch()
    const timestamp = nowIso(this.deps)
    const agent = this.deps.catalog.get(session.agentKey)
    if (gate.planId) {
      try {
        if (input.decision === 'approve' && agent) {
          const result = await this.dispatcher.plans.approve(session, agent, { userId, gate, grant: input.grant === true }, input.executionPlan)
          if (result.payload.jobId) await this.wake.post(session, [{ kind: 'job', id: result.payload.jobId }], `gate:${gate.id}`)
          if (!result.suspends && gate.status === 'open') await this.wake.wake(session.id, result.cards, `gate:${gate.id}`)
          else if (gate.status === 'open') await this.wake.release(session.id)
        } else if (input.decision === 'reject') {
          await this.dispatcher.plans.reject(gate, userId, input.note)
          if (gate.payload.executionPlan?.generation) await this.wake.release(session.id)
          else await this.wake.wake(session.id, [], `gate:${gate.id}`)
        } else throw mismatch()
        this.deps.transcript.signal(addressOf(session), 'gate')
        return
      } catch (error) { return executionError(error) }
    }
    if (input.decision === 'approve' && gate.tool && agent && this.dispatcher.find(agent, gate.tool)?.tool.planned) {
      await repository.resolveGate(gate.id, { status: 'superseded', timestamp, resolution: { requote: true } })
      throw new HttpError(409, 'AGENT_PLAN_REQUIRED', 'The legacy approval must be quoted again.')
    }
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

    const entry = gate.tool && agent ? this.dispatcher.find(agent, gate.tool) : undefined
    const key = entry && reviewKey(entry.tool)
    const subjectQuestion = gate.kind === 'question' && typeof gate.args?.subject === 'string' && Boolean(entry?.tool.onAnswer)
    const facts = (gate.kind === 'review' && input.decision === 'pass' && key || subjectQuestion) && entry?.pack
      ? await this.dispatcher.packFacts(session, entry.pack) : undefined
    const subjects = facts?.reviewSubjects
    const subject = key ? subjects?.[key] : undefined
    const stale = Boolean(gate.kind === 'review' && key && subjects && Object.hasOwn(subjects, key) && (!subject || !sameReview(gate, subject)))
      || Boolean(subjectQuestion && entry && facts?.questionCurrent?.(entry.tool.name, String(gate.args?.subject)) === false)
    const note = input.decision === 'reject' ? input.note?.trim() : undefined
    const text = input.decision === 'reject'
      ? gate.kind === 'approval'
        ? `The person declined ${gate.tool} (gate ${gate.id})${note ? `: ${note}` : ' without giving a reason'}. Do not repeat the same call unchanged.`
        : `The person did not accept ${gate.payload.title} (gate ${gate.id})${note ? `: ${note}` : ''}. Revise it as they ask, or ask what should change.`
      : input.decision === 'pass'
        ? `The person reviewed and accepted ${gate.payload.title} (gate ${gate.id}). This applies to the reviewed version only.`
        : `The person answered "${gate.payload.title}" (gate ${gate.id}): ${input.optionId ? gate.payload.options?.find(option => option.id === input.optionId)?.label ?? input.optionId : ''}${input.text ? `${input.optionId ? ' — ' : ''}${input.text}` : ''}`
    let afterCommit: (() => Promise<void>) | undefined
    let selection: GenerationSelection | undefined
    const result = await repository.lockSession(session.id, async (current, tx) => {
      const scoped = gate.kind === 'question' && typeof gate.args?.subject === 'string'
      if (input.decision === 'pass' && entry?.pack && !entry.tool.generation && await observationPendingLocked(repository, current,
        { pack: entry.pack, tool: entry.tool, args: {}, facts, review: true }, tx)) {
        throw new HttpError(409, 'AGENT_BUSY', { fallbackMessage: 'An observation of these inputs is pending.', messageKey: 'api_error_agent_busy' })
      }
      if (stale && entry?.pack) {
        if (!await repository.resolveGate(gate.id, { status: 'superseded', timestamp }, tx)) throw settled()
        const next = gate.kind === 'review' && subject && await this.dispatcher.openReview(current, entry.pack.key, entry.tool, '', [subject], tx)
        await repository.appendItems(current, [{ kind: 'notice', refId: `gate:${gate.id}`, payload: {
          text: gate.kind === 'question' ? `The inputs changed while question ${gate.id} was open. No choice was recorded. Check the current inputs.`
            : `The work changed while review ${gate.id} was open. No version was approved.${next ? ` The current version awaits review at ${next.id}.` : ''}`,
        } }], tx)
        return { value: true }
      }
      if (scoped && (!entry || current.paused || gate.permissionRevision !== current.permissionRevision ||
        gate.toolVersion !== (entry.tool.version ?? 1) || current.activeObjectiveId !== gate.objectiveId)) throw settled()
      if (gate.kind === 'review' && entry?.tool.onReview && input.decision === 'pass' && (!subject || current.paused ||
        current.activeObjectiveId !== session.activeObjectiveId || current.permissionRevision !== session.permissionRevision ||
        (await repository.findGate(current.id, gate.id, tx))?.status !== 'open')) throw settled()
      const effect = gate.kind === 'review' && input.decision === 'pass' && entry?.pack && entry.tool.onReview && subject
        ? await entry.tool.onReview(refOf(current), current.workspaces[entry.pack.key]?.ref, subject, tx).catch(error => {
          if (error instanceof ToolRejectedError) throw settled()
          throw error
        }) : undefined
      afterCommit = effect?.afterCommit
      const resolved = await repository.resolveGate(gate.id, {
        ...((scoped || effect) && expectedScope ? { expectedScope } : {}),
        status: input.decision === 'reject' ? 'rejected' : input.decision === 'pass' ? 'approved' : 'answered', userId, timestamp,
        resolution: input.decision === 'reject' ? { ...(note ? { note } : {}) }
          : input.decision === 'answer' ? { ...(input.optionId ? { optionId: input.optionId } : {}), ...(input.text ? { text: input.text } : {}) } : effect ? { applied: effect.applied } : {},
      }, tx)
      if (!resolved) throw settled()
      const state = scoped && input.decision === 'answer' && input.optionId && !input.text && gate.callId
        ? await entry?.tool.onAnswer?.(refOf(current), {
          optionId: input.optionId, subject: String(gate.args?.subject), callId: gate.callId, gateId: gate.id,
        }, tx) : undefined
      await repository.appendItems(current, [{ kind: 'notice', refId: `gate:${gate.id}`, payload: { text: effect ? `${text} Finalized as v${effect.applied.version} with the same content. No further decision is pending for this version.` : text } }], tx)
      const parts = input.decision === 'pass' && key && facts?.reviewParts?.[key]
      const stored = gate.pack && current.workspaces[gate.pack]
      if (state) {
        if (!stored || !gate.pack || entry?.pack?.key !== gate.pack) throw settled()
        return { value: true, patch: { workspaces: { ...current.workspaces, [gate.pack]: { ...stored, state } } } }
      }
      if (stored && gate.pack && key && gate.kind === 'review' && (parts || stored.reviewBatch?.key === key || stored.generationSelection?.gateId === gate.id)) {
        const { reviewBatch, generationSelection, ...keep } = stored
        if (input.decision === 'pass' && generationSelection?.gateId === gate.id) selection = generationSelection
        return { value: true, patch: { workspaces: { ...current.workspaces, [gate.pack]: { ...keep,
          ...(reviewBatch && reviewBatch.key !== key ? { reviewBatch } : {}),
          ...(generationSelection && generationSelection.gateId !== gate.id ? { generationSelection } : {}),
          ...(parts ? { acceptedParts: { ...stored.acceptedParts, [key]: parts } } : {}),
        } } } }
      }
      return { value: true }
    })
    if (!result?.value) throw settled()
    if (stale) {
      if (!subject) await this.wake.wake(session.id, [], `gate:${gate.id}`)
      this.deps.transcript.signal(addressOf(session), 'gate')
      if (gate.kind === 'question') throw new HttpError(409, 'AGENT_QUESTION_CHANGED', {
        fallbackMessage: 'The inputs changed. Your previous answer was not applied.', messageKey: 'api_error_agent_question_changed',
      })
      throw new HttpError(409, 'AGENT_REVIEW_CHANGED', { fallbackMessage: 'The work changed. Review the current version before accepting.', messageKey: 'api_error_agent_review_changed' })
    }
    if (selection) await this.dispatcher.plans.showSelection(session.id, selection)
      .catch(error => this.deps.logger?.warn({ error, gateId }, 'Could not refresh a pending generation selection.'))
    if (afterCommit) await afterCommit().catch(error => this.deps.logger?.warn({ error, gateId }, 'Could not publish a committed review.'))
    await recordObjectiveMetrics(this.deps, session, { personWaitMs: waited(gate, timestamp) })
    // Review rejection is a content revision, not a declined authorization. Keep the
    // authorization metric limited to approval gates so it remains actionable.
    if (input.decision === 'reject' && gate.kind === 'approval') await recordObjectiveMetrics(this.deps, session, { approvalRejectedCount: 1 })
    await this.wake.wake(session.id, [], `gate:${gate.id}`)
    this.deps.transcript.signal(addressOf(session), 'gate')
  }
}
