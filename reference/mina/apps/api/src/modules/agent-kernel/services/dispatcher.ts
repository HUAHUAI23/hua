import type { AgentBrief, AgentControlVersion, AgentCostEstimate, AgentPlanItem, AgentToolPolicy } from '@mina/contracts/modules/agent-kernel'
import type { MinaLocale } from '@mina/i18n'
import { z } from 'zod'
import type { MinaDbTransaction } from '../../../db/client'

import type { GateRecord, ObjectiveRecord, SessionRecord, ToolCallSettlement } from '../agent-kernel.repository'
import { decideCall, reviewsCheckpoint } from '../domain/policy'
import { actionScope, sameControl } from '../domain/authority'
import { callReads, intersects, relevantJob, reviewBatchFor } from '../domain/review-batch'
import { affects, observationPending, observationPendingLocked, observedRefs, recordObservation, sameObservationScope, waitingForObservation } from '../domain/observations'
import { gateKey, pendingReview, reviewInputs, reviewKey, sameReview } from '../domain/reviews'
import { runScopeMatches } from '../domain/run-scope'
import { inspectDelivery } from '../domain/delivery'
import { decisionLines } from '../domain/state-message'
import { coerceArgs } from '../domain/coerce-args'
import { resolveName } from '../domain/names'
import { textBoundary } from '../domain/user-message'
import { clampText, RESULT_PAGE_CHARS, RESULT_SUMMARY_CHARS, cutAtBoundary, resultText, shapeResult } from '../domain/tokens'
import type { ToolFailureCode, ToolResultPayload } from '../domain/transcript'
import type { AgentTool, CapabilityPack, PackFacts, SessionRef, ToolContext, ToolOutcome, ToolReconciliation } from '../public/capability'
import { ToolRejectedError } from '../public/capability'
import type { ResolvedAgent } from '../public/manifest'
import type { TurnToolSpec } from '../public/ports'
import { KERNEL_TOOLS, LOAD_GUIDE_TOOL, type KernelToolContext } from '../tools/kernel-tools'
import { decisionScope } from './decision-scope'
import { ExecutionService } from './execution.service'
import { personSaid } from '../public/person-words'
import { digest } from '../public/execution-identity'
import type { StepOffer } from '../public/runtime-state'
import { addressOf, kernelLimits, localeOf, newId, nowIso, readPhase, recordObjectiveMetrics, refOf, type KernelDeps } from './kernel-deps'

export interface DispatchCard { namespace: string; kind: string; id: string; version?: number; label?: string }

interface CallOwner {
  workerId: string
  skipped: ReadonlyArray<{ id: string; name: string }>
  committed?: ToolResultPayload
}

export interface DispatchResult {
  persisted?: boolean
  payload: ToolResultPayload
  cards: DispatchCard[]
  /** Nothing for the model to react to yet: work went to the background or the person decides. */
  suspends: boolean
}

export interface ToolEntry { tool: AgentTool; pack?: CapabilityPack }
type BlockedCall = { summary: string; code: ToolFailureCode; gateId?: string; waiting?: boolean; assess?: true }

const SUSPENDED = new Set(['started', 'awaiting_review', 'waiting_dependency', 'awaiting_approval', 'awaiting_answer', 'unknown_outcome'])

export const agentCard = (kind: 'gate' | 'job' | 'artifact' | 'notice', id: string, extra: { version?: number | undefined; label?: string | undefined } = {}): DispatchCard => ({
  namespace: 'agent', kind, id, ...(extra.version !== undefined ? { version: extra.version } : {}), ...(extra.label ? { label: extra.label.slice(0, 500) } : {}),
})

export const artifactCards = (artifacts: ReadonlyArray<{ pack: string; kind: string; version?: number | undefined; label?: string | undefined }> | undefined): DispatchCard[] =>
  (artifacts ?? []).map(artifact => agentCard('artifact', `${artifact.pack}:${artifact.kind}`, { version: artifact.version, label: artifact.label }))

const issuesText = (error: z.ZodError): string => error.issues.slice(0, 8).map(issue => `${issue.path.join('.') || '$'}: ${issue.message}`).join('; ')

/**
 * Runs one tool call for a session (docs/design/agent-plaza/02 §6): validates it, applies the
 * person's autonomy policy and budget, opens a gate or executes, and puts background work on
 * the job table. Every path ends in a result the model can read; only a programming error in a
 * tool surfaces as an "error" result with the failure text.
 */
/** The schema with one string property limited to the given values. */
const withChoices = (schema: Record<string, unknown>, property: string, values: readonly string[]): Record<string, unknown> => {
  const properties = schema.properties as Record<string, Record<string, unknown>> | undefined
  if (!properties?.[property]) return schema
  return { ...schema, properties: { ...properties, [property]: { ...properties[property], enum: [...values] } } }
}

/** What finishing turns into once per objective: the brief and the person's decisions, to read against the work. */
const finishCheck = (brief: AgentBrief, decisions: readonly string[]): string => [
  'Not finished yet: before closing, look back over what was asked.',
  ...(brief.items.length ? ['The brief:', ...brief.items.map(item => `- ${item.label}: ${item.value}${item.from === 'person' ? item.quote ? ` (the person: "${item.quote}")` : ' (the person)' : item.from === 'reference' ? ' (seen in the reference)' : item.from === 'agent' ? item.quoteSource ? ` (your reading of "${item.quote}")` : ' (your reading)' : ''}`)] : []),
  ...(brief.assumptions.length ? ['Your assumptions:', ...brief.assumptions.map(assumption => `- ${assumption}`)] : []),
  ...(decisions.length ? ['The person decided:', ...decisions.map(decision => `- ${decision}`)] : []),
  'Compare each with the work as the state shows it now. Then call finish_work again with "unmet": what they asked for that this delivery does not do, and why (an empty list when everything is done), and tell the person the same.',
].join('\n')

export class Dispatcher {
  readonly plans: ExecutionService
  constructor(private readonly deps: KernelDeps) { this.plans = new ExecutionService(deps, this) }

  /** The tool a call, job or gate names, by its current name or one it went by before. */
  find(agent: ResolvedAgent, name: string, accept: (entry: ToolEntry) => boolean = () => true): ToolEntry | undefined {
    return this.entries(agent).find(candidate => (candidate.tool.name === name || candidate.tool.formerNames?.includes(name) === true) && accept(candidate))
  }

  /** Version lookup for observation and cancellation only. Does not restore authorization. */
  settlement(session: SessionRecord, name: string, version = 1) {
    const catalog = this.deps.catalog
    const agent = catalog.settlement?.(session.agentKey, name, version) ?? catalog.get(session.agentKey)
    const entry = agent && this.find(agent, name, candidate => (candidate.tool.version ?? 1) === version)
    if (!agent || !entry) {
      this.deps.logger?.error({ agent: session.agentKey, name, version }, 'Missing agent receipt handler.')
      return undefined
    }
    return { agent, entry }
  }

  entries(agent: ResolvedAgent): ToolEntry[] {
    const entries = [...KERNEL_TOOLS.map(tool => ({ tool: tool as AgentTool })), ...agent.tools.map(entry => ({ tool: entry.tool, pack: entry.pack }))]
    const names = entries.flatMap(({ tool }) => [tool.name, ...(tool.formerNames ?? [])].map(name => name.toLowerCase()))
    if (new Set(names).size !== names.length) throw new Error(`Overlapping tool names or aliases in ${agent.manifest.key}.`)
    return entries
  }

  policy(agent: ResolvedAgent, session: SessionRecord): AgentToolPolicy[] {
    return agent.tools.flatMap(({ tool }) => {
      if (tool.when && !tool.when(session.settings ?? {}) || !tool.checkpoint && !tool.planned && tool.sideEffect !== 'spend') return []
      const granted = session.granted.some(name => name === tool.name || tool.formerNames?.includes(name))
      return [{
        tool: tool.name,
        ...(tool.planned ? { mode: this.deps.executionMode?.(session.accountId, tool.name) ?? 'active' as const } : {}),
        ...(tool.checkpoint ? { review: tool.keyCheckpoint ? 'key' as const : 'step' as const } : {}),
        asksBeforeSpend: Boolean(tool.generation) || decideCall({ autonomy: session.autonomy, granted, sideEffect: tool.sideEffect,
          budget: { spent: 0, reserved: 0 }, estimate: 0 }).action === 'approve',
      }]
    })
  }

  available(agent: ResolvedAgent, accountId: string): ResolvedAgent {
    if (!this.deps.executionMode) return agent
    const tools = agent.tools.filter(({ tool }) => {
      if (!tool.planned) return true
      const mode = this.deps.executionMode!(accountId, tool.name)
      return mode === 'active' || mode === 'compare'
    })
    return { ...agent, tools }
  }

  offered(agent: ResolvedAgent, settings: NonNullable<SessionRecord['settings']> = {}, offer?: StepOffer): ToolEntry[] {
    return this.entries(agent).filter(({ tool }) => !tool.personOnly && (!tool.when || tool.when(settings))
      && (!offer || offer.version === agent.manifest.version && offer.tools.some(item => item.name === tool.name && item.version === (tool.version ?? 1))))
  }

  specs(agent: ResolvedAgent, locale: MinaLocale, settings: NonNullable<SessionRecord['settings']> = {}): TurnToolSpec[] {
    return this.offered(agent, settings).map(({ tool }) => {
      const { $schema: _schema, ...inputSchema } = z.toJSONSchema(tool.parameters, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>
      const guides = agent.manifest.guides.map(guide => guide.key)
      // The guide names are the agent's, not the tool's: the model sees the exact values it may write.
      return { name: tool.name, description: tool.description(locale),
        inputSchema: tool.name === LOAD_GUIDE_TOOL && guides.length ? withChoices(inputSchema, 'key', guides) : inputSchema }
    })
  }

  /** A pack's facts for this session; absent when the pack states none. */
  async packFacts(session: SessionRecord, pack: CapabilityPack, reads?: SessionRef['reads']): Promise<PackFacts | undefined> {
    if (!pack.facts) return undefined
    return pack.facts.read(session.workspaces[pack.key]?.ref, { session: { ...refOf(session), ...(reads ? { reads } : {}) }, ...(session.focus ? { focus: session.focus } : {}) })
  }

  identity(agent: ResolvedAgent, name: string, args: unknown) {
    const tools = this.entries(agent).map(({ tool }) => tool)
    const resolved = resolveName(name, tools.flatMap(tool => [tool.name, ...(tool.formerNames ?? [])]))
    const tool = resolved && tools.find(t => t.name === resolved || t.formerNames?.includes(resolved))
    if (!tool) return { name, args }
    const parsed = coerceArgs(tool.parameters, args ?? {})
    return { name: tool.name, version: tool.version ?? 1, args: parsed.success ? parsed.data : args }
  }

  async dispatch(sessionId: string, agent: ResolvedAgent, call: { id: string; name: string; args: unknown }, expected?: {
    runId: string; offer?: StepOffer; tail?: CallOwner['skipped']; batch?: ReadonlyArray<{ name: string; args: unknown }> | undefined
  }): Promise<DispatchResult> {
    const repository = this.deps.repository
    const recorded = await repository.findItemByRef(sessionId, 'tool_result', call.id)
    if (recorded) {
      const session = await repository.findSessionById(sessionId)
      if (session) await recordObjectiveMetrics(this.deps, session, { duplicateToolCallCount: 1 })
      let payload = recorded.payload as unknown as ToolResultPayload
      if (payload.status === 'unknown_outcome') {
        const settled = await repository.findToolCall(sessionId, call.id)
        if (settled && ['succeeded', 'failed', 'cancelled'].includes(settled.status) && settled.result) {
          const { fullResult: _whole, ...kept } = settled.result as ToolResultPayload & { fullResult?: unknown }
          payload = kept
        }
      }
      return { payload, cards: [], suspends: SUSPENDED.has(payload.status) }
    }
    const session = await repository.findSessionById(sessionId)
    if (!session) return this.failure(call, 'The session no longer exists.', 'session_missing')
    if (expected) {
      const objective = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId) : undefined
      if (expected.offer && session.permissionRevision !== expected.offer.permissionRevision || session.activeRun?.runId !== expected.runId || session.activeRun.interruptedBy || !runScopeMatches(session.activeRun, objective)) {
        return this.failure(call, 'Not executed: the reasoning segment was superseded by user input or control.', 'control_changed')
      }
    }
    const offered = this.offered(this.available(agent, session.accountId), session.settings ?? {}, expected?.offer)
    const names = offered.flatMap(({ tool }) => [tool.name, ...(tool.formerNames ?? [])])
    const resolved = resolveName(call.name, names)
    const entry = offered.find(({ tool }) => tool.name === resolved || resolved && tool.formerNames?.includes(resolved))
    if (entry) call = { ...call, name: entry.tool.name }
    if (!entry) return this.failure(call, `No tool named ${call.name}. Available tools: ${offered.map(candidate => candidate.tool.name).join(', ')}.`, 'unknown_tool')
    // A value of the wrong JSON type that plainly means one valid value is read as that value.
    const parsed = coerceArgs(entry.tool.parameters, call.args ?? {})
    if (!parsed.success) return this.failure(call, `The arguments do not fit ${call.name}: ${issuesText(parsed.error)}.`, 'invalid_arguments')
    if (parsed.coerced) await recordObjectiveMetrics(this.deps, session, { coercedArgumentCount: 1 })
    const args = parsed.data as Record<string, unknown>
    if (session.paused && entry.tool.sideEffect !== 'read') {
      return this.failure(call, 'The person paused the session. No new work starts until they resume; say where things stand and stop.', 'paused')
    }
    if (call.name === 'finish_work' || call.name === 'report_blocked') {
      const offer = expected?.offer
      if (offer?.entriesHash && Object.values(session.workspaces).some(item =>
        item.reviewBatch && item.reviewBatch.through > offer.throughSeq
        || item.unreadObservation && sameObservationScope(item.unreadObservation.scope, offer))) {
        return this.deferred(call, { summary: 'A related result arrived after the last read. Review the current state before closing the objective.', code: 'busy', waiting: true })
      }
      const delivery = await this.deliverReview(session, agent, offer)
      if (delivery) return this.deferred(call, { summary: 'A revised work is ready for review.', code: 'review_required', gateId: delivery.id })
    }
    const pending = entry.pack && session.workspaces[entry.pack.key]?.reviewBatch
    if (pending && entry.tool.reviewInputs?.includes(pending.key) && expected?.offer?.entriesHash && pending.through > expected.offer.throughSeq) {
      return this.deferred(call, { summary: 'A related result arrived after the last read. The current state includes the result.', code: 'busy', waiting: true })
    }
    // A batch is one decision. Even a read that failed immediately, or finished
    // before a worker restart, could not have informed a sibling tool call.
    const observers = entry.tool.waitsForObservations && entry.pack && expected?.batch?.length
      ? expected.batch.flatMap(sibling => {
        const name = resolveName(sibling.name, names)
        const observer = offered.find(item => item.pack === entry.pack && item.tool.observes === entry.tool.waitsForObservations
          && (item.tool.name === name || name && item.tool.formerNames?.includes(name)))?.tool
        if (!observer) return []
        const parsed = coerceArgs(observer.parameters, sibling.args ?? {})
        return parsed.success ? observedRefs(observer, parsed.data as Record<string, unknown>) : []
      }) : []
    const questions = entry.tool.kind === 'job' && entry.pack && expected?.batch?.length
      ? expected.batch.flatMap(sibling => {
        const name = resolveName(sibling.name, names)
        const question = offered.find(item => item.pack === entry.pack && item.tool.inputQuestion && item.tool.name === name)?.tool
        if (!question) return []
        const parsed = coerceArgs(question.parameters, sibling.args ?? {})
        return parsed.success ? [{ name: question.name, args: parsed.data as Record<string, unknown> }] : []
      }) : []
    const facts = entry.pack && (questions.length || observers.length || !entry.tool.planned && (entry.tool.waitsForObservations || entry.tool.observes))
      ? await this.packFacts(session, entry.pack) : undefined
    if (questions.some(question => facts?.awaitsInput?.(entry.tool.name, args, question.name, question.args))) {
      return this.deferred(call, { summary: 'This operation depends on a decision requested in the same reply.', code: 'busy', waiting: true })
    }
    if (observers.length && entry.pack && affects({ pack: entry.pack, tool: entry.tool, args, facts }, observers)) {
      return this.deferred(call, waitingForObservation(session))
    }
    if (entry.tool.planned) return this.plans.model({ session, entry, agent, args, callId: call.id }, expected)
    const blocked = await this.blocked(session, entry, call.name, args, { scope: expected?.offer, run: expected?.runId, callId: call.id, facts })
    if (blocked) return this.deferred(call, blocked)
    const context = this.context(session, agent, entry, call.id, expected?.runId)
    let estimate: AgentCostEstimate | undefined
    if (entry.tool.sideEffect === 'spend' && entry.tool.estimate) {
      try { estimate = await entry.tool.estimate(context, args) } catch (error) {
        // An estimate that cannot be produced is a fact about the call (missing inputs), not a reason to spend blind.
        return this.failure(call, `The cost of ${call.name} could not be estimated: ${error instanceof Error ? error.message : 'unknown error'}.`, 'estimate_failed')
      }
    }
    const decision = decideCall({
      autonomy: session.autonomy, sideEffect: entry.tool.sideEffect, granted: session.granted.some(name => name === entry.tool.name || entry.tool.formerNames?.includes(name) === true),
      budget: { limit: session.budgetCredits, spent: session.spentCredits, reserved: session.reservedCredits }, estimate: estimate?.credits ?? 0,
    })
    if (decision.action === 'approve') {
      const described = entry.tool.describe?.(args, localeOf(session))
      const objective = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId) : await repository.findOpenObjective(session.id)
      const { gate, created } = await repository.insertGate({
        id: newId('agent_gate'), sessionId: session.id, accountId: session.accountId, kind: 'approval',
        ...(entry.pack ? { pack: entry.pack.key } : {}), tool: entry.tool.name, callId: call.id, args,
        ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}),
        ...(estimate?.credits !== undefined ? { estimateCredits: estimate.credits } : {}),
        payload: {
          title: described?.title ?? entry.tool.name,
          ...(described?.items?.length ? { items: described.items.slice(0, 60) } : {}),
          ...(estimate ? { estimate } : {}),
          ...(decision.overBudgetBy ? { overBudgetBy: decision.overBudgetBy } : {}),
          ...(typeof args.basis === 'string' && args.basis.trim() ? { basis: args.basis.trim().slice(0, 600) } : {}),
        },
      })
      if (created) await recordObjectiveMetrics(this.deps, session, { approvalRequestedCount: 1 })
      return {
        payload: { callId: call.id, name: call.name, status: 'awaiting_approval', gateId: gate.id,
          summary: `The person is asked to approve this call${decision.overBudgetBy ? ` (it exceeds the budget by ${decision.overBudgetBy})` : ''}. Their decision arrives as a notice.` },
        cards: [agentCard('gate', gate.id, { label: gate.payload.title })], suspends: true,
      }
    }
    if (expected) {
      const current = await repository.findSessionById(session.id)
      const currentObjective = current?.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId) : undefined
      if (!current || current.activeRun?.runId !== expected.runId || current.activeRun.interruptedBy || !runScopeMatches(current.activeRun, currentObjective)) {
        return this.failure(call, 'Not executed: the reasoning segment was superseded by user input or control.', 'control_changed')
      }
    }
    return this.run(session, agent, entry, call, args, estimate?.credits ?? 0, undefined, expected?.runId, 'model', expected?.tail, facts)
  }

  deferred(call: { id: string; name: string }, blocked: BlockedCall): DispatchResult {
    // No producer exists for an assessment. Return the facts to the model
    // immediately, without recording a failed operation or awaiting a notice.
    if (blocked.assess) return { payload: { callId: call.id, name: call.name, status: 'needs_assessment',
      summary: blocked.summary }, cards: [], suspends: false }
    if (!blocked.gateId && !blocked.waiting) return this.failure(call, blocked.summary, blocked.code)
    return {
      payload: { callId: call.id, name: call.name, status: blocked.gateId ? 'awaiting_review' : 'waiting_dependency',
        summary: blocked.summary, code: blocked.code, ...(blocked.gateId ? { gateId: blocked.gateId } : {}) },
      cards: blocked.gateId ? [agentCard('gate', blocked.gateId)] : [], suspends: true,
    }
  }

  /** Why a call cannot start now: something it needs does not exist, or too much already runs. */
  async blocked(session: SessionRecord, entry: ToolEntry, name: string, args: Record<string, unknown>,
    { tx, reads, scope, run, callId, facts: knownFacts }: {
      callId?: string
      facts?: PackFacts | undefined
      tx?: MinaDbTransaction; reads?: SessionRef['reads']; scope?: AgentControlVersion | undefined; run?: string | undefined
    } = {}): Promise<BlockedCall | undefined> {
    const facts = knownFacts ?? (!tx && entry.pack && (entry.tool.requires.length || entry.tool.reviewInputs?.length || entry.tool.selectedRefs)
      ? await this.packFacts(session, entry.pack, reads) : undefined)
    if (!tx && entry.pack && entry.tool.requires.length) {
      const missing = entry.tool.requires.filter(kind => !facts?.artifacts.some(artifact => artifact.kind === kind && artifact.exists))
      if (missing.length) {
        const producers = missing.map(kind => {
          const agent = this.deps.catalog.get(session.agentKey)
          const tools = agent ? this.offered(this.available(agent, session.accountId), session.settings).filter(e => e.pack === entry.pack && e.tool.produces.includes(kind)).map(e => e.tool.name) : []
          return `${kind}${tools.length ? ` (produced by ${tools.join(' or ')})` : ''}`
        })
        const producersNow = (await this.deps.repository.listRunningJobs(session.id)).filter(job =>
          job.pack === entry.pack!.key && entry.pack!.tools.find(tool => tool.name === job.tool)?.produces.some(kind => missing.includes(kind)))
        if (producersNow.length) return { summary: `Not started: ${producersNow.map(j => j.tool).join(', ')} is still producing an input of ${name}. Its result will arrive as a notice.`,
          code: 'busy', waiting: true }
        await recordObjectiveMetrics(this.deps, session, { prerequisiteFailureCount: 1 })
        return { summary: `${name} needs something that does not exist yet: ${producers.join('; ')}.`, code: 'prerequisite_missing' }
      }
    }
    if (entry.tool.kind === 'job') {
      const running = await this.deps.repository.listRunningJobs(session.id, tx)
      if (running.length >= kernelLimits(this.deps).maxActiveJobs) {
        return { summary: `${running.length} background jobs are already running, which is the limit. Wait for a notice before starting more.`, code: 'busy' }
      }
      // Causal order: what this call reads must not be in the middle of being remade.
      if (entry.pack) {
        if (entry.tool.waitsForObservations) {
          const use = { pack: entry.pack, tool: entry.tool, args, facts, callId }
          if (tx ? await observationPendingLocked(this.deps.repository, session, use, tx, scope)
            : await observationPending(this.deps.repository, session, use, running.filter(j => j.pack === entry.pack!.key)
              .map(j => ({ name: j.tool, args: j.args, ...(j.scope ? { scope: j.scope } : {}) })), scope)) {
            return waitingForObservation(session)
          }
        }
        const inputs = new Set(callReads(entry.tool, args))
        const outputs = new Set(entry.tool.produces)
        const toolOf = (name: string | undefined) => entry.pack!.tools.find(candidate => candidate.name === name)
        const producing = (tool: string | undefined) => toolOf(tool)?.produces.filter(kind => inputs.has(kind)) ?? []
        // The other direction too: rewriting what a running job is reading leaves that job working from a version that is gone.
        const reading = (job: typeof running[number]) => {
          const other = toolOf(job.tool)
          return other ? callReads(other, job.args).filter(kind => outputs.has(kind) && intersects(kind, facts, entry.tool, args, other, job.args)) : []
        }
        // A revision writes one shared document and its continuation plan. A second
        // edit must see that plan before it can merge its own changes into it.
        if (entry.tool.reviewAtDelivery && running.some(job => job.pack === entry.pack!.key && job.tool === name)) {
          return { summary: 'This draft is already being revised. Its updated version will arrive as a notice.', code: 'busy', waiting: true }
        }
        // Another run of a generation tool works on its own targets and leaves busy ones alone.
        const others = running.filter(job => job.pack === entry.pack!.key && job.tool !== name)
        const readers = others.map(job => ({ title: job.title, kinds: reading(job) })).filter(job => job.kinds.length)
        if (readers.length) {
          return { summary: `Not started: ${readers.map(job => `${job.title} is still working from the current ${job.kinds.join(', ')}`).join('; ')}, which ${name} would change under it. Its result will arrive as a notice.`, code: 'busy', waiting: true }
        }
        const busy = others.map(job => ({ title: job.title, kinds: producing(job.tool)
          .filter(kind => intersects(kind, facts, entry.tool, args, toolOf(job.tool)!, job.args)) })).filter(job => job.kinds.length)
        const pending = session.workspaces[entry.pack.key]?.reviewBatch
        if (pending && entry.tool.reviewInputs?.includes(pending.key)
          && running.some(job => relevantJob(entry.pack!, pending.subject.kind, job, pending.scope))) {
          return { summary: 'A related observation or revision is still running.', code: 'busy', waiting: true }
        }
        const gates = await this.deps.repository.listOpenGates(session.id, tx)
        const question = gates.find(gate => gate.pack === entry.pack!.key && gate.kind === 'question' && gate.tool
          && facts?.awaitsInput?.(entry.tool.name, args, gate.tool, gate.args ?? {}))
        if (question) return { summary: `Waiting for the person's decision on the inputs: ${question.payload.title}`,
          code: 'busy', waiting: true }
        const waiting = gates.filter(gate => gate.kind === 'approval' && gate.pack === entry.pack!.key && gate.tool !== name)
          .map(gate => ({ title: gate.payload.title, kinds: producing(gate.tool) })).filter(gate => gate.kinds.length)
        if (busy.length || waiting.length) {
          const what = [...busy.map(job => `${job.title} is still producing ${job.kinds.join(', ')}`), ...waiting.map(gate => `${gate.title} (producing ${gate.kinds.join(', ')}) waits for the person's approval`)]
          return { summary: `Not started: ${what.join('; ')}, which ${name} builds on. Its result will arrive as a notice.`, code: 'busy', waiting: true }
        }
        const review = gates.find(gate => gate.kind === 'review' && gate.pack === entry.pack!.key
          && (entry.tool.reviewInputs?.includes(gateKey(gate) ?? '') || (inputs.has(gate.payload.artifact?.kind ?? '')
            && !outputs.has(gate.payload.artifact?.kind ?? '') && producing(gate.tool).length > 0)))
        if (review && session.autonomy !== 'auto') return { summary: `Not started: ${review.payload.title} is waiting for the person's review.`,
          code: 'review_required', gateId: review.id }
      }
    }
    // Recover any upstream work reviews first. A decision on missing inputs
    // should refer to the version the person actually kept.
    const assess = () => {
      const issue = facts?.inputIssue?.(entry.tool.name, args)
      return issue ? { summary: issue, code: 'prerequisite_missing' as const, assess: true as const } : undefined
    }
    if (!tx && entry.pack && facts && session.autonomy !== 'auto') {
      const pack = entry.pack
      const inputs = reviewInputs(session.autonomy, entry.tool, pack, facts)
      const pending = inputs.length && pendingReview(inputs, await this.deps.repository.latestReviews(session.id, pack.key))
      if (!pending) return assess()
      const { subject, previous } = pending
      if (previous?.status === 'rejected' && sameReview(previous, subject)) {
        return { summary: `Not started: the person did not accept the current ${subject.label ?? subject.kind}.`, code: 'review_required' }
      }
      // Imported work, hand edits and sessions made before this checkpoint had
      // no review for this version. Recover the ordinary gate on a write request.
      const locked = await this.deps.repository.lockSession<GateRecord | 'observing' | undefined>(session.id, async (current, lockedTx) => {
        if (current.paused || current.pendingUserTurn || current.activeRun?.interruptedBy ||
          current.permissionRevision !== session.permissionRevision || current.activeObjectiveId !== session.activeObjectiveId ||
          run && current.activeRun?.runId !== run) return { value: undefined }
        // A message can be accepted AND consumed while the workspace was loading.
        // An empty inbox alone does not establish that this is still the same input.
        if (scope) {
          const objective = current.activeObjectiveId ? await this.deps.repository.findObjective(current.activeObjectiveId, lockedTx) : undefined
          if (!sameControl(actionScope(current, objective), scope)) return { value: undefined }
        }
        const required = pendingReview(inputs, await this.deps.repository.latestReviews(session.id, pack.key, lockedTx))
        if (!required || required.key !== pending.key) return { value: undefined }
        if (await observationPendingLocked(this.deps.repository, current,
          { pack, tool: required.producer, args, facts, review: true }, lockedTx, scope)) return { value: 'observing' }
        if (required.previous && sameReview(required.previous, required.subject)) {
          if (required.previous.status === 'open') return { value: required.previous }
          if (required.previous.status === 'rejected') return { value: undefined }
        }
        const gate = await this.openReview(current, pack.key, pending.producer, '', [subject], lockedTx)
        return { value: gate, patch: { lastActivityAt: nowIso(this.deps) } }
      })
      if (locked?.value === 'observing') return waitingForObservation(session)
      if (!locked?.value) return { summary: 'The review changed during this request.', code: 'control_changed' }
      this.deps.transcript.signal(addressOf(session), 'gate')
      return { summary: `Not started: ${subject.label ?? subject.kind} is waiting for the person's review.`,
        code: 'review_required', gateId: locked.value.id }
    }
    return assess()
  }

  /** A tool the person may run from a panel, with its arguments parsed; a string says why it cannot. */
  direct(session: SessionRecord, agent: ResolvedAgent, name: string, raw: Record<string, unknown>): { entry: ToolEntry; args: Record<string, unknown> } | { summary: string; code: ToolFailureCode } {
    const entry = this.find(agent, name, candidate => candidate.tool.direct === true && (!candidate.tool.when || candidate.tool.when(session.settings ?? {})))
    if (!entry) return { summary: `${name} cannot be run directly.`, code: 'unknown_tool' }
    const parsed = entry.tool.parameters.safeParse(raw)
    if (!parsed.success) return { summary: `The arguments do not fit ${name}: ${issuesText(parsed.error)}.`, code: 'invalid_arguments' }
    return { entry, args: parsed.data as Record<string, unknown> }
  }

  /** What a direct call would cost, or why it cannot run; nothing starts. */
  async estimateDirect(session: SessionRecord, agent: ResolvedAgent, call: { name: string; args: Record<string, unknown> }): Promise<{ gateId?: string; estimate?: AgentCostEstimate; refusal?: string; refusalCode?: ToolFailureCode }> {
    const found = this.direct(session, agent, call.name, call.args)
    if (!('entry' in found)) return { refusal: found.summary, refusalCode: found.code }
    const blocked = await this.blocked(session, found.entry, call.name, found.args)
    if (blocked) return { refusal: blocked.summary, refusalCode: blocked.code, ...(blocked.gateId ? { gateId: blocked.gateId } : {}) }
    if (found.entry.tool.planned || found.entry.tool.sideEffect === 'spend') {
      return { refusal: 'Review the current execution plan before confirming.', refusalCode: 'plan_required' }
    }
    return {}
  }

  /**
   * Runs a call the person started themselves from a panel: the exact tool and arguments, with
   * no model step and no approval (the person's own click is the decision). Everything else is
   * as for the model's calls: prerequisites, the ledger, the budget, background jobs.
   */
  async runDirect(session: SessionRecord, agent: ResolvedAgent, call: { id: string; name: string; args: Record<string, unknown> }): Promise<DispatchResult> {
    const found = this.direct(session, agent, call.name, call.args)
    if (!('entry' in found)) return this.failure(call, found.summary, found.code)
    if (found.entry.tool.planned || found.entry.tool.sideEffect === 'spend') {
      return this.failure(call, 'This action requires a current execution plan.', 'plan_required')
    }
    const facts = found.entry.pack && found.entry.tool.waitsForObservations ? await this.packFacts(session, found.entry.pack) : undefined
    const blocked = await this.blocked(session, found.entry, call.name, found.args, { facts })
    if (blocked) return this.failure(call, blocked.summary, blocked.code)
    return this.run(session, agent, found.entry, call, found.args, 0, undefined, undefined, 'person', [], facts)
  }

  /** Attempts a read-only provider reconciliation for an intent whose worker lease expired. */
  async reconcileUnknown(session: SessionRecord, agent: ResolvedAgent, call: { callId: string; name: string; args: Record<string, unknown> }): Promise<ToolReconciliation | undefined> {
    const entry = this.find(agent, call.name)
    if (!entry?.tool.reconcile) return undefined
    try {
      return await entry.tool.reconcile(this.context(session, agent, entry, call.callId), call.args)
    } catch (error) {
      this.deps.logger?.warn({ error, sessionId: session.id, callId: call.callId }, 'Agent tool reconciliation failed.')
      return undefined
    }
  }

  /** Runs the exact call a person approved; the model has no part in it. */
  async runApproved(session: SessionRecord, agent: ResolvedAgent, gate: GateRecord): Promise<DispatchResult> {
    const call = { id: gate.callId ?? newId('call'), name: gate.tool ?? '', args: gate.args ?? {} }
    const entry = this.find(agent, call.name)
    if (entry?.tool.planned) return this.failure(call, 'This approval requires a current execution plan.', 'plan_required')
    if (!entry) return this.failure(call, `The approved tool ${call.name} is no longer available.`, 'unknown_tool')
    return this.run(session, agent, entry, call, gate.args ?? {}, gate.estimateCredits ?? 0,
      gate.objectiveId && gate.objectiveRevision !== undefined && gate.controlRevision !== undefined
        ? { id: gate.objectiveId, revision: gate.objectiveRevision, controlRevision: gate.controlRevision } : undefined)
  }

  /** A read can be claimed between a model reply and a panel decision. Retire
   * only affected, still-open decisions. Never touch a committed execution. */
  private async withdrawForObservation(session: SessionRecord, pack: CapabilityPack, kind: string,
    refs: readonly string[], facts: PackFacts | undefined, scope: AgentControlVersion, tx: MinaDbTransaction) {
    const repository = this.deps.repository
    let changed = false
    let workspaces: SessionRecord['workspaces'] | undefined
    for (const gate of await repository.listOpenGates(session.id, tx)) {
      if (gate.pack !== pack.key || gate.kind === 'question') continue
      const tool = pack.tools.find(item => item.name === gate.tool && item.waitsForObservations === kind)
      const review = gate.kind === 'review'
      if (!tool || review && tool.generation || !affects({ pack, tool, args: gate.args ?? {}, facts, review }, refs)) continue
      const timestamp = nowIso(this.deps)
      if (gate.planId && !await repository.execution?.dismiss(gate.planId, 'superseded', 'busy', new Date(timestamp), tx)) continue
      if (!await repository.resolveGate(gate.id, { status: 'superseded', timestamp }, tx)) continue
      changed = true
      const [notice] = await repository.appendItems(session, [{ kind: 'notice', refId: `gate:${gate.id}`, payload: {
        text: `A new observation of the inputs withdrew the pending decision for ${tool.name}. Nothing was approved or submitted.`,
      } }], tx)
      // The draft still needs its ordinary review after assessment. Neither a
      // generation selection nor an authorization can migrate to the next card.
      const stored = session.workspaces[pack.key], key = gateKey(gate), subject = gate.payload.artifact
      if (review && stored && notice && key && subject) {
        const { generationSelection, ...keep } = stored
        workspaces = { ...session.workspaces, [pack.key]: { ...keep,
          ...(generationSelection && generationSelection.gateId !== gate.id ? { generationSelection } : {}),
          ...(!stored.reviewBatch || stored.reviewBatch.key === key || !sameControl(stored.reviewBatch.scope, scope)
            ? { reviewBatch: { key, tool: tool.name, subject, scope, workspace: digest(stored.ref), through: notice.seq } } : {}),
        } }
      }
    }
    return { changed, workspaces }
  }

  private async run(session: SessionRecord, agent: ResolvedAgent, entry: ToolEntry, call: { id: string; name: string }, args: Record<string, unknown>, estimateCredits: number,
    expectedObjective?: Pick<ObjectiveRecord, 'id' | 'revision' | 'controlRevision'>, expectedRunId?: string, origin: 'model' | 'person' = 'model', skipped: CallOwner['skipped'] = [], facts?: PackFacts): Promise<DispatchResult> {
    let objective = session.activeObjectiveId ? await this.deps.repository.findObjective(session.activeObjectiveId) : await this.deps.repository.findOpenObjective(session.id)
    if (expectedObjective && (!objective || objective.id !== expectedObjective.id || objective.revision !== expectedObjective.revision || objective.controlRevision !== expectedObjective.controlRevision)) {
      return this.failure(call, 'The objective changed after this call was approved. Read the current state and request approval for a new call if needed.', 'objective_changed')
    }
    // The person's own click from a panel is not the objective's work: an objective that has
    // stopped (blocked, failed, completed) does not own it and cannot refuse it.
    if (origin === 'person' && objective && !['active', 'waiting'].includes(objective.status)) objective = undefined
    const argsHash = digest(args)
    const workerId = `agent-worker:${process.pid}:${newId('lease')}`
    const leaseMs = 120_000
    const claim = (tx?: MinaDbTransaction) => this.deps.repository.startToolCall(session.id, call.id, { workerId, timestamp: nowIso(this.deps), leaseMs, permissionRevision: session.permissionRevision,
      ...(expectedRunId ? { runId: expectedRunId } : {}),
      ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}) }, tx)
    const refs = observedRefs(entry.tool, args)
    const pack = entry.pack
    const register = async (tx?: MinaDbTransaction) => {
      const intent = await this.deps.repository.recordToolIntent({
        id: newId('agent_tool_call'), sessionId: session.id, ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision } : { objectiveRevision: 1 }),
        actor: origin, toolVersion: entry.tool.version ?? 1, permissionRevision: session.permissionRevision,
        ...(objective ? { controlRevision: objective.controlRevision } : {}),
        callId: call.id, name: call.name, args, argsHash, idempotencyKey: `${session.id}:${call.id}`, timestamp: nowIso(this.deps),
        estimateCredits,
      }, tx)
      const conflict = !intent.created && (intent.call.name !== call.name || digest(intent.call.args) !== argsHash)
      const started = !conflict && (intent.call.status === 'intent' || intent.call.status === 'running') ? await claim(tx) : undefined
      return { intent, conflict, started }
    }
    // A wait is not an attempted execution. Recheck and claim under the same
    // lock, leaving the request id available if an observation won this race.
    let withdrawn = false
    const registered = pack && (refs.length || entry.tool.waitsForObservations)
      ? (await this.deps.repository.lockSession<Awaited<ReturnType<typeof register>> | 'observing'>(session.id, async (current, tx) => {
        const scope = actionScope(current, objective)
        if (await observationPendingLocked(this.deps.repository, current, { pack, tool: entry.tool, args, facts, callId: call.id }, tx, scope)) {
          return { value: 'observing' }
        }
        const value = await register(tx)
        const stored = current.workspaces[pack.key]
        if (value.started?.claimed && stored?.unreadObservation?.writers?.includes(call.id)) {
          const { unreadObservation: _consumed, ...keep } = stored
          return { value, patch: { workspaces: { ...current.workspaces, [pack.key]: keep } } }
        }
        if (value.started?.claimed && refs.length && entry.tool.observes) {
          const result = await this.withdrawForObservation(current, pack, entry.tool.observes, refs, facts, scope, tx)
          withdrawn = result.changed
          if (result.workspaces) return { value, patch: { workspaces: result.workspaces } }
        }
        return { value }
      }))?.value : await register()
    if (!registered) return this.failure(call, 'The session no longer exists.', 'session_missing')
    if (registered === 'observing') {
      const wait = waitingForObservation(session)
      return origin === 'person' ? this.failure(call, wait.summary, wait.code) : this.deferred(call, wait)
    }
    const { intent, conflict, started } = registered
    if (conflict) {
      return this.failure(call, 'This action id already belongs to another request.', 'invalid_arguments')
    }
    if (!intent.created && ['succeeded', 'failed', 'cancelled'].includes(intent.call.status)) {
      await recordObjectiveMetrics(this.deps, session, { duplicateToolCallCount: 1 })
      const payload = intent.call.result && typeof intent.call.result === 'object' ? intent.call.result as Record<string, unknown> : { status: intent.call.status, summary: intent.call.errorMessage ?? 'The call already settled.' }
      return { payload: { callId: call.id, name: call.name, status: (payload.status as 'ok' | 'error' | 'started' | 'awaiting_approval' | 'awaiting_answer') ?? 'error', summary: String(payload.summary ?? '') }, cards: [], suspends: intent.call.status === 'failed' }
    }
    if (!intent.created && intent.call.status === 'unknown_outcome') {
      await recordObjectiveMetrics(this.deps, session, { duplicateToolCallCount: 1 })
      return this.unknown(call, 'This call has an unknown outcome because the worker stopped after the downstream request began. Do not retry it automatically; inspect the provider receipt or ask the person how to reconcile it.')
    }
    if (withdrawn) this.deps.transcript.signal(addressOf(session), 'gate')
    if (!started) {
      await this.deps.repository.settleToolCall(session.id, call.id, { status: 'cancelled', expectedStatus: 'intent', timestamp: nowIso(this.deps), errorCode: 'control_changed', errorMessage: 'The session or objective changed before the side effect could be claimed.' })
      return this.failure(call, 'The session or objective changed before this action could start. Re-read the current state and choose the next action.', 'control_changed')
    }
    if (!started.claimed) return this.failure(call, 'Another worker is already executing this call. Wait for its result instead of retrying the side effect.', 'already_running')
    const settleOwned = async (input: Omit<ToolCallSettlement, 'workerId' | 'expectedStatus'>) => {
      const repository = this.deps.repository
      const kind = entry.tool.observes
      if (input.status !== 'failed' || !kind || !pack || !refs.length) {
        return repository.settleToolCall(session.id, call.id, { ...input, workerId })
      }
      // A refusal before job registration still changes the evidence available
      // to the agent. Close the claim and publish the missing result atomically.
      const locked = await repository.lockSession(session.id, async (current, tx) => {
        const value = await repository.settleToolCall(session.id, call.id, { ...input, workerId }, tx)
        const stored = current.workspaces[pack.key]
        const live = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
        const scope = actionScope(current, live)
        if (!value || !stored || current.paused || !sameObservationScope(scope, actionScope(session, objective))) return { value }
        const [notice] = await repository.appendItems(current, [{ kind: 'notice', refId: `observation:${call.id}`, payload: {
          callId: call.id, text: `No observation was obtained by ${call.name}. ${input.errorMessage ?? ''}`,
        } }], tx)
        if (!notice) return { value }
        const unreadObservation = recordObservation(stored.unreadObservation, kind, refs, notice.seq, scope)
        return { value, patch: { workspaces: { ...current.workspaces, [pack.key]: { ...stored, unreadObservation } } } }
      })
      return locked?.value
    }
    const unknownResult = async () => {
      const timestamp = nowIso(this.deps)
      const marked = await this.deps.repository.markToolCallUnknown(session.id, call.id, { workerId, timestamp, intentStaleBefore: new Date(Date.parse(timestamp) - 120_000).toISOString() })
      if (marked) await recordObjectiveMetrics(this.deps, session, { unknownOutcomeCount: 1 })
      return this.unknown(call, 'The tool may have run, but its result could not be durably recorded before the execution lease expired. Do not retry automatically; wait for receipt reconciliation or inspect the current state.')
    }
    let renewal: Promise<void> | undefined
    const heartbeat = setInterval(() => {
      if (renewal) return
      renewal = this.deps.repository.renewToolCallLease(session.id, call.id, { workerId, timestamp: nowIso(this.deps), leaseMs })
        .then(renewed => { if (!renewed) this.deps.logger?.warn({ sessionId: session.id, callId: call.id }, 'Agent tool lease was lost before the call settled.') })
        .catch(error => this.deps.logger?.warn({ error, sessionId: session.id, callId: call.id }, 'Agent tool lease renewal failed.'))
        .finally(() => { renewal = undefined })
    }, Math.floor(leaseMs / 3))
    heartbeat.unref?.()
    try {
    const reserved = entry.tool.sideEffect === 'spend' ? estimateCredits : 0
    if (reserved > 0) {
      const allowed = await this.deps.repository.reserveCredits({ sessionId: session.id, ...(objective ? { objectiveId: objective.id } : {}), amount: reserved })
      if (!allowed) {
        if (!await settleOwned({ status: 'failed', timestamp: nowIso(this.deps), errorCode: 'budget_exceeded', errorMessage: 'The objective budget has no available credits.' })) return await unknownResult()
        return this.failure(call, 'The objective budget has no available credits for this call.', 'budget_exceeded')
      }
    }
    const owner: CallOwner = { workerId, skipped }
    const context = this.context(session, agent, entry, call.id, expectedRunId, owner)
    context.actor = origin
    let outcome: ToolOutcome
    try {
      outcome = await entry.tool.execute(context, args)
    } catch (error) {
      // A tool that works on Mina's own records only starts nothing outside, so its failure is a
      // fact to act on, never an outcome that needs the person to reconcile.
      const local = entry.tool.execution ? entry.tool.execution.kind === 'local'
        : entry.tool.local === true || entry.tool.kind === 'instant' && entry.tool.sideEffect === 'read' && !entry.tool.reconcile
      if (error instanceof ToolRejectedError || local) {
        if (!(error instanceof ToolRejectedError)) this.deps.logger?.warn({ error, tool: call.name, sessionId: session.id }, 'Agent instant tool failed.')
        // Refused before anything happened: a plain failure with its reason, nothing to reconcile.
        const reason = error instanceof Error ? error.message : 'unknown error'
        const summary = error instanceof ToolRejectedError ? reason
          : `${call.name} failed: ${reason}. Nothing outside Mina was started; read the state to see what is current.`
        const payload = { callId: call.id, name: call.name, status: 'error' as const, summary: clampText(summary, RESULT_SUMMARY_CHARS), code: error instanceof ToolRejectedError ? 'tool_rejected' as const : 'tool_failed' as const }
        if (!await settleOwned({ status: 'failed', timestamp: nowIso(this.deps), ...(reserved > 0 ? { creditSettlement: { ...(objective ? { objectiveId: objective.id } : {}), reserved, spent: 0 } } : {}), result: payload, errorCode: error instanceof ToolRejectedError ? 'tool_rejected' : 'tool_failed', errorMessage: payload.summary.slice(0, 2_000) })) return await unknownResult()
        await recordObjectiveMetrics(this.deps, session, { toolFailureCount: 1 })
        return { payload, cards: [], suspends: false }
      }
      this.deps.logger?.error({ error, tool: call.name, sessionId: session.id }, 'Agent tool failed.')
      return await unknownResult()
    }
    if (owner.committed) return { payload: owner.committed, persisted: true, cards: [], suspends: false }
    // The working log keeps a result shaped to fit; the whole one is kept on the call for read_result.
    const shaped = (summary: string, data?: unknown) => {
      const result = shapeResult(summary, data)
      const kept = { summary: result.summary, ...(result.data !== undefined ? { data: result.data } : {}), ...(result.full ? { full: { callId: call.id, characters: result.characters ?? 0 } } : {}) }
      return { kept, ledger: result.full ? { fullResult: result.full } : {} }
    }
    if (outcome.status === 'ok') {
      const cards = artifactCards(outcome.artifacts)
      const notes: string[] = []
      // A job can finish synchronously without producing anything (no missing shots, for instance).
      if (outcome.review !== false && entry.pack && outcome.artifacts?.some(item => item.kind === entry.tool.checkpoint)
        && reviewsCheckpoint(session.autonomy, entry.tool.checkpoint, entry.tool.keyCheckpoint === true)) {
        const pack = entry.pack.key
        const opened = await this.deps.repository.lockSession(session.id, async (current, tx) => {
          if (current.paused || current.permissionRevision !== session.permissionRevision || current.pendingUserTurn
            || (expectedRunId && (current.activeRun?.runId !== expectedRunId || current.activeRun.interruptedBy))) return { value: undefined }
          const artifact = outcome.artifacts!.find(item => item.kind === entry.tool.checkpoint)!
          const prior = (await this.deps.repository.latestReviews(current.id, pack, tx)).find(item => gateKey(item) === reviewKey(entry.tool))
          if (prior && sameReview(prior, artifact) && ['open', 'approved'].includes(prior.status)) {
            return { value: prior.status === 'open' ? prior : undefined }
          }
          return { value: await this.openReview(current, pack, entry.tool, outcome.summary, outcome.artifacts, tx) }
        })
        const gate = opened?.value
        if (gate) {
          cards.push(agentCard('gate', gate.id, { label: gate.payload.title }))
          notes.push(`The person now reviews ${entry.tool.checkpoint} (gate ${gate.id}); wait for their decision before building on it.`)
        }
      }
      const result = shaped([outcome.summary, ...notes].join(' '), outcome.data)
      const payload = { callId: call.id, name: call.name, status: 'ok' as const, ...result.kept }
      if (!await settleOwned({ status: 'succeeded', timestamp: nowIso(this.deps), ...(reserved > 0 ? { creditSettlement: { ...(objective ? { objectiveId: objective.id } : {}), reserved, spent: reserved } } : {}), result: { ...payload, ...result.ledger } })) return await unknownResult()
      return { payload, cards, suspends: notes.length > 0 }
    }
    if (outcome.status === 'error') {
      const result = shaped(outcome.summary, outcome.data)
      const payload = { callId: call.id, name: call.name, status: 'error' as const, code: 'tool_failed' as const, ...result.kept }
      if (!await settleOwned({ status: 'failed', timestamp: nowIso(this.deps), ...(reserved > 0 ? { creditSettlement: { ...(objective ? { objectiveId: objective.id } : {}), reserved, spent: 0 } } : {}), result: { ...payload, ...result.ledger }, errorCode: 'tool_error', errorMessage: payload.summary.slice(0, 2_000) })) return await unknownResult()
      await recordObjectiveMetrics(this.deps, session, { toolFailureCount: 1 })
      return { payload, cards: [], suspends: false }
    }
    if (outcome.status === 'ask') {
      const { gate, created } = await this.deps.repository.insertGate({
        id: newId('agent_gate'), sessionId: session.id, accountId: session.accountId, kind: 'question', tool: entry.tool.name, callId: call.id,
        permissionRevision: session.permissionRevision, toolVersion: entry.tool.version ?? 1,
        ...(entry.pack ? { pack: entry.pack.key } : {}),
        ...(outcome.subject ? { args: { subject: outcome.subject } } : {}),
        ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}),
        payload: { title: outcome.question.slice(0, 300), options: outcome.options.slice(0, 6), allowCustom: outcome.allowCustom ?? true },
      })
      const payload = { callId: call.id, name: call.name, status: 'awaiting_answer' as const, gateId: gate.id, summary: 'The person was asked. Their answer arrives as a notice.' }
      if (!await settleOwned({ status: 'succeeded', timestamp: nowIso(this.deps), ...(reserved > 0 ? { creditSettlement: { ...(objective ? { objectiveId: objective.id } : {}), reserved, spent: 0 } } : {}), result: payload })) return await unknownResult()
      if (created) await recordObjectiveMetrics(this.deps, session, { questionCount: 1 })
      return { payload,
        cards: [agentCard('gate', gate.id, { label: gate.payload.title })], suspends: true }
    }
    if (!outcome.job.targets.length) {
      const payload = this.failure(call, `${call.name} started nothing: there was no work to hand to the background.`, 'nothing_to_do').payload
      if (!await settleOwned({ status: 'failed', timestamp: nowIso(this.deps), ...(reserved > 0 ? { creditSettlement: { ...(objective ? { objectiveId: objective.id } : {}), reserved, spent: 0 } } : {}), result: payload, errorCode: 'empty_job' })) return await unknownResult()
      await recordObjectiveMetrics(this.deps, session, { toolFailureCount: 1 })
      return { payload, cards: [], suspends: false }
    }
    const timestamp = (this.deps.now ?? Date.now)()
    const { job, created } = await this.deps.repository.insertJob({
      id: newId('agent_job'), sessionId: session.id, accountId: session.accountId, callId: call.id, pack: entry.pack?.key ?? '', tool: entry.tool.name, args,
      title: outcome.job.title.slice(0, 300), totalTargets: outcome.job.targets.length, estimateCredits,
      deadlineAt: new Date(timestamp + (outcome.job.timeoutMs ?? 2 * 60 * 60_000)).toISOString(),
    }, outcome.job.targets)
    const payload = { callId: call.id, name: call.name, status: 'started' as const, jobId: job.id, summary: clampText(`${outcome.summary} Running in the background as ${job.id}; its end arrives as a notice.`, 2_000) }
    if (!await settleOwned({ status: 'succeeded', timestamp: nowIso(this.deps), ...(!created && reserved > 0 ? { creditSettlement: { ...(objective ? { objectiveId: objective.id } : {}), reserved, spent: 0 } } : {}), result: payload })) return await unknownResult()
    return {
      payload,
      cards: [agentCard('job', job.id, { label: job.title })], suspends: true,
    }
    } finally {
      clearInterval(heartbeat)
    }
  }

  /** A response boundary is a delivery point only after this step has seen the related results. */
  async deliverReview(session: SessionRecord, agent: ResolvedAgent, offer?: StepOffer): Promise<DispatchCard | undefined> {
    if (session.autonomy === 'auto' || session.paused || session.pendingUserTurn || session.activeRun?.interruptedBy) return
    for (const pack of agent.packs) {
      const batch = session.workspaces[pack.key]?.reviewBatch
      if (!batch || offer?.entriesHash && batch.through > offer.throughSeq) continue
      const tool = pack.tools.find(item => item.name === batch.tool)
      if (!tool || !reviewsCheckpoint(session.autonomy, tool.checkpoint, tool.keyCheckpoint)) continue
      const facts = await this.packFacts(session, pack)
      const subject = facts?.reviewSubjects?.[batch.key]
      if (!subject || tool.waitsForObservations && batch.subject.hash !== subject.hash) continue
      const { repository } = this.deps
      const locked = await repository.lockSession(session.id, async (current, tx) => {
        // A collaborator may have saved a newer draft during the observation.
        // Only show the current version. The old diff is not valid for it.
        const pending = reviewBatchFor(current, pack.key, batch.key, batch.subject)
        if (!pending || current.paused || current.pendingUserTurn || current.activeRun?.interruptedBy || pending.through !== batch.through) return { value: undefined }
        const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : undefined
        if (!sameControl(actionScope(current, objective), pending.scope)) return { value: undefined }
        if (await observationPendingLocked(repository, current, { pack, tool, args: {}, facts, review: true }, tx, pending.scope)) return { value: undefined }
        if ((await repository.listRunningJobs(session.id, tx)).some(job => relevantJob(pack, subject.kind, job, pending.scope))) return { value: undefined }
        const previous = (await repository.latestReviews(session.id, pack.key, tx)).find(gate => gateKey(gate) === batch.key)
        if (previous && sameReview(previous, subject) && !(tool.waitsForObservations && previous.status === 'superseded')) {
          return { value: previous.status === 'open' ? previous : undefined }
        }
        if ((await repository.listOpenGates(session.id, tx)).length) return { value: undefined }
        const gate = await this.openReview(current, pack.key, tool, '', [subject], tx)
        await repository.appendItems(current, [{ kind: 'notice', payload: {
          text: `The current ${batch.key} revision is awaiting review at ${gate.id}. No generation was authorized.`,
        } }], tx)
        return { value: gate }
      })
      if (locked?.value) {
        this.deps.transcript.signal(addressOf(locked.session), 'gate')
        return agentCard('gate', locked.value.id, { label: locked.value.payload.title })
      }
    }
  }

  async openReview(session: SessionRecord, pack: string, tool: AgentTool, summary: string, artifacts: ReadonlyArray<{ pack: string; kind: string; id?: string | undefined; version?: number | undefined; hash?: string | undefined; label?: string | undefined; refs?: string[] | undefined }> | undefined, tx?: MinaDbTransaction): Promise<GateRecord> {
    const repository = this.deps.repository
    const objective = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId, tx) : await repository.findOpenObjective(session.id, tx)
    const selected = artifacts?.find(entry => entry.kind === tool.checkpoint) ?? { pack, kind: tool.checkpoint! }
    const batch = reviewBatchFor(session, pack, reviewKey(tool)!, selected)
    const artifact = batch?.subject ?? selected
    // A newer version of the same artifact replaces the review of the older one.
    for (const open of await repository.listOpenGates(session.id, tx)) {
      if (open.kind === 'review' && open.payload.artifact?.pack === artifact.pack && gateKey(open) === reviewKey(tool)) {
        await repository.resolveGate(open.id, { status: 'superseded', timestamp: nowIso(this.deps) }, tx)
      }
    }
    const { gate } = await repository.insertGate({
      id: newId('agent_gate'), sessionId: session.id, accountId: session.accountId, kind: 'review', pack, tool: tool.name,
      ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}),
      payload: {
        title: artifact.label?.slice(0, 300) || tool.checkpoint!, summary: summary.slice(0, 2_000),
        reviewKey: reviewKey(tool)!, ...(batch?.changes ? { changes: batch.changes } : {}),
        artifact: { pack: artifact.pack, kind: artifact.kind, ...(artifact.id ? { id: artifact.id } : {}), ...(artifact.version !== undefined ? { version: artifact.version } : {}), ...(artifact.hash ? { hash: artifact.hash } : {}),
          ...(artifact.label ? { label: artifact.label.slice(0, 300) } : {}), ...(artifact.refs?.length ? { refs: artifact.refs.slice(0, 30) } : {}) },
      },
    }, tx)
    return gate
  }

  /** The person's own words in a session: messages, answers and review notes, oldest first. */
  private async personWords(sessionId: string): Promise<string> {
    const repository = this.deps.repository
    const [items, gates] = await Promise.all([repository.userItems?.(sessionId) ?? repository.listItems(sessionId, 0), repository.listGates(sessionId, 200)])
    const said = items.filter(item => item.kind === 'user').map(item => String((item.payload as { text?: unknown }).text ?? ''))
    // A decision closed by a message holds that message, which is already said above.
    for (const gate of gates.filter(entry => !entry.resolution?.byMessage)) {
      const option = gate.resolution?.optionId ? gate.payload.options?.find(entry => entry.id === gate.resolution!.optionId)?.label : undefined
      said.push(...[option, gate.resolution?.text, gate.resolution?.note].filter((entry): entry is string => Boolean(entry?.trim())))
    }
    return said.join('\n\n')
  }

  /** The context a tool runs in; kernel tools additionally get a handle on the session. */
  context(session: SessionRecord, agent: ResolvedAgent, entry: ToolEntry, callId: string, activeRunId?: string, owner?: CallOwner): ToolContext {
    const repository = this.deps.repository
    const pack = entry.pack
    let reference = pack ? session.workspaces[pack.key]?.ref : undefined
    let personWords: Promise<string> | undefined
    const sourceItems = async (filter: { seq?: number; handle?: string } = {}) => repository.userItems
      ? repository.userItems(session.id, { objectiveId: session.activeObjectiveId, ...filter })
      : (await repository.listItems(session.id, 0)).filter(item =>
      item.kind==='user' && item.payload.objectiveId===session.activeObjectiveId)
    const belongs = async (handle:string) => !session.activeObjectiveId || (await sourceItems({ handle })).some(item=>
      Array.isArray(item.payload.attachments) && item.payload.attachments.some(file=>file?.handle===handle))
    const batch = pack && session.workspaces[pack.key]?.reviewBatch
    const base: ToolContext = {
      ...(batch?.continuation && batch.key === reviewKey(entry.tool) && batch.workspace === digest(reference) &&
        batch.scope.permissionRevision === session.permissionRevision && batch.scope.objectiveId === session.activeObjectiveId
        && batch.scope.controlRevision === session.activeRun?.controlRevision ? { reviewContinuation: batch.continuation } : {}),
      ...refOf(session), callId, idempotencyKey: `${session.id}:${callId}`,
      existingWorkspace: () => reference,
      attachment: async handle => await belongs(handle) ? this.deps.materials?.describe?.(addressOf(session), handle) : undefined,
      sourceRange: async input => {
        if (input.handle.startsWith('message:')) {
          const seq = Number(input.handle.slice('message:'.length))
          if (!Number.isInteger(seq) || seq <= 0 || seq > 2147483647) return undefined
          const source=(await sourceItems({ seq })).find(item=>'message:'+item.seq===input.handle)
          if (!source || typeof source.payload.text!=='string') return undefined
          const text=source.payload.text
          return {text:text.slice(input.offset,input.offset+input.limit),totalCharacters:text.length}
        }
        return await belongs(input.handle) ? this.deps.materials?.read(addressOf(session), input) : undefined
      },
      sourceContext: async () => {
        const items = await sourceItems()
        const handles = items.flatMap(({ payload }) => Array.isArray(payload.attachments)
          ? payload.attachments.flatMap(file => typeof file?.handle === 'string' && file.kind !== 'video' ? [String(file.handle)] : []) : [])
        const decisions = (await repository.listGates(session.id, 200)).filter(gate =>
          gate.objectiveId === session.activeObjectiveId && !gate.resolution?.byMessage)
        const words = [...items.map(item => String(item.payload.text ?? '')), ...decisions.flatMap(gate =>
          [gate.payload.options?.find(o => o.id === gate.resolution?.optionId)?.label, gate.resolution?.text, gate.resolution?.note])]
          .filter(Boolean).join('\n\n')
        return { ...(session.workGoal ? { goal: session.workGoal } : {}), words, messages:items.map(item=>({handle:"message:"+item.seq,characters:String(item.payload.text??"").length})), handles: [...new Set(handles)] }
      },
      personWords: () => personWords ??= this.personWords(session.id),
      offers: name => this.offered(agent, session.settings).some(item => item.tool.name === name
        && (!item.tool.planned || (this.deps.executionMode?.(session.accountId, name) ?? 'active') === 'active')),
      brief: async () => (await repository.findSessionById(session.id))?.brief ?? session.brief,
      ...(owner ? decisionScope(this.deps, session, entry.tool, callId, owner.workerId, activeRunId, pack?.key) : {}),
      workspace: async () => {
        if (reference !== undefined) return reference
        if (!pack?.workspace) throw new Error(`Tool ${entry.tool.name} has no workspace.`)
        // Provisioning is idempotent per session, so a concurrent call converges on one workspace.
        const provisioned = await pack.workspace.provision(refOf(session))
        const locked = await repository.lockSession(session.id, async current => current.workspaces[pack.key]?.ref !== undefined
          ? { value: current.workspaces[pack.key]!.ref }
          : { patch: { workspaces: { ...current.workspaces, [pack.key]: { ref: provisioned } } }, value: provisioned })
        reference = locked?.value ?? provisioned
        return reference
      },
    }
    if (pack) return base
    const wordSources = async () => {
      const [items, gates] = await Promise.all([sourceItems(), repository.listGates(session.id, 200)])
      return [
        ...items.filter(item => item.kind === 'user' && item.refId && item.payload.objectiveId===session.activeObjectiveId).reverse().map(item => ({
          kind: 'message' as const, id: item.refId!, text: String(item.payload.text ?? '') })),
        ...gates.filter(gate => gate.objectiveId===session.activeObjectiveId && gate.resolvedByUserId === session.userId && !gate.resolution?.byMessage)
          .flatMap(gate => [gate.resolution?.text, gate.resolution?.note].map(text => ({ kind: 'decision' as const, id: gate.id, text: text ?? '' }))),
      ]
    }
    let sources: ReturnType<typeof wordSources> | undefined
    const kernelContext: KernelToolContext = {
      ...base,
      kernel: {
        setPlan: async (plan: AgentPlanItem[]) => {
          const updated = await repository.lockSession(session.id, async (current, tx) => {
            if (activeRunId && (current.activeRun?.runId !== activeRunId || current.activeRun.interruptedBy)) return { value: false }
            const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId, tx) : await repository.findOpenObjective(current.id, tx)
            await repository.updateSession(current.id, { plan }, tx)
            if (objective) await repository.replaceObjectiveSteps(objective.id, plan.map(item => ({ stepKey: item.id, title: item.title, status: item.status, artifactRefs: [] })), objective.revision, tx)
            return { value: true }
          })
          return Boolean(updated?.value)
        },
        quoteSource: async quote => {
          const source = (await (sources ??= wordSources())).find(item => personSaid(item.text, quote))
          return source ? { kind: source.kind, id: source.id } : undefined
        },
        setBrief: async (brief: AgentBrief) => {
          const updated = await repository.lockSession(session.id, async (current, tx) => {
            if (activeRunId && (current.activeRun?.runId !== activeRunId || current.activeRun.interruptedBy)) return { value: false }
            const items = brief.items.map(item => current.brief.items.find(original => original.confirmedBy &&
              original.label === item.label && original.value === item.value) ?? item)
            await repository.updateSession(current.id, { brief: { ...brief, items } }, tx)
            return { value: true }
          })
          return Boolean(updated?.value)
        },
        finishWork: async input => {
          const current = await repository.findSessionById(session.id)
          if (!current || current.paused) return { accepted: false, reason: 'The session is paused or no longer exists.' }
          if (current.activeRun?.interruptedBy) return { accepted: false, reason: 'A newer user message must be consumed before completion.' }
          if (current.workMode !== 'task') return { accepted: false, reason: 'This session is a conversation, so it has no delegated objective to finish.' }
          const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId) : await repository.findOpenObjective(current.id)
          if (!objective || !['active', 'waiting'].includes(objective.status)) return { accepted: false, reason: 'The objective changed or is no longer active. Read the current state before finishing.' }
          const [gates, jobs] = await Promise.all([
            repository.listOpenGates(current.id),
            repository.listRunningJobs(current.id),
          ])
          if (gates.length) return { accepted: false, reason: 'An approval is still open. Resolve it before finishing the objective.' }
          if (jobs.length) return { accepted: false, reason: 'Background work is still running. Wait for its result before finishing the objective.' }
          // Once per objective, finishing without saying what is unmet is turned into a look back over
          // what the person asked for. Nothing is judged here; the agent compares and says.
          if (input.unmet === undefined && !objective.metrics.finishCheckCount) {
            const decisions = decisionLines(await repository.listGates(current.id, 60))
            if (current.brief.items.length || current.brief.assumptions.length || decisions.length) {
              await recordObjectiveMetrics(this.deps, current, { finishCheckCount: 1 })
              return { accepted: false, check: finishCheck(current.brief, decisions) }
            }
          }
          const phase = { ...refOf(current), reads: readPhase(current) }
          const proof = await inspectDelivery(agent.packs, current, phase, input.artifactRefs, nowIso(this.deps))
          if (proof.reason) return { accepted: false, reason: proof.reason, checks: proof.checks }
          // Review evidence is independent of the model's list of unmet requirements.
          const notes = (await Promise.all(agent.packs.map(async pack => {
            if (!pack.completionNotes) return []
            const reviews = await repository.latestReviews(current.id, pack.key)
            return pack.completionNotes(current.workspaces[pack.key]?.ref, phase, objective.metrics,
              (key, subject) => reviews.some(item => gateKey(item) === key && item.status === 'approved' && Boolean(sameReview(item, subject))))
              .catch(() => [] as string[])
          }))).flat()
          const evidence = [...new Set(notes)].slice(0, 32).map(note => note.slice(0, 600))
          if (!owner) return { accepted: false, reason: 'Completion requires a live call lease.' }
          const timestamp = nowIso(this.deps)
          const delivery = { summary: input.summary, artifactRefs: proof.artifactRefs, checks: proof.checks, verified: proof.verified, unmet: input.unmet ?? [], ...(evidence.length ? { evidence } : {}), timestamp }
          const result = { callId, name: 'finish_work', status: 'ok', summary: input.summary, data: { completed: true, ...delivery } }
          const settled = await repository.settleObjective(objective.id, {
            status: 'completed', stopReason: 'model_finished', completedAt: timestamp, stopDetail: { delivery },
            terminal: { callId, workerId: owner.workerId, skipped: owner.skipped, ...(activeRunId ? { runId: activeRunId } : {}), timestamp, result, validate: proof.validate },
            expectedRevision: objective.revision, expectedControlRevision: objective.controlRevision, expectedSessionRevision: current.revision,
            requireNoPendingWork: true, requireNoUnknownOutcomes: true, excludeToolCallId: callId,
            sessionPatch: { workStatus: 'completed', workStopReason: 'model_finished', noProgressCount: 0, lastProgressAt: timestamp, wakePending: false },
            eventKey: `${objective.id}:completed:${objective.revision}`, eventKind: 'objective.completed',
            eventPayload: { ...delivery, controlRevision: objective.controlRevision + 1 },
          })
          if (!settled) return { accepted: false, reason: 'The objective or the delivery changed during verification. Read the current state and try again if the goal is still complete.' }
          owner.committed = result
          return { accepted: true, artifactRefs: proof.artifactRefs }
        },
        reportBlocked: async input => {
          const current = await repository.findSessionById(session.id)
          if (!current || current.paused || current.workMode !== 'task') return { accepted: false, reason: 'The session is paused or is no longer a delegated task.' }
          if (current.activeRun?.interruptedBy) return { accepted: false, reason: 'A newer user message must be consumed before reporting a blocker.' }
          const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId) : await repository.findOpenObjective(current.id)
          if (!objective || !['active', 'waiting'].includes(objective.status)) return { accepted: false, reason: 'The objective changed or is no longer active.' }
          if (!owner) return { accepted: false, reason: 'Reporting a blocker requires a live call lease.' }
          const result = { callId, name: 'report_blocked', status: 'ok', summary: input.reason, data: { blocked: true, needs: input.needs } }
          const settled = await repository.settleObjective(objective.id, {
            terminal: { callId, workerId: owner.workerId, skipped: owner.skipped, ...(activeRunId ? { runId: activeRunId } : {}), timestamp: nowIso(this.deps), result },
            status: 'blocked', stopReason: input.reason, stopDetail: { needs: input.needs },
            expectedRevision: objective.revision, expectedControlRevision: objective.controlRevision, expectedSessionRevision: current.revision,
            requireNoPendingWork: true, requireNoUnknownOutcomes: true, excludeToolCallId: callId,
            sessionPatch: { workStatus: 'blocked', workStopReason: input.reason, noProgressCount: 0, wakePending: false },
            eventKey: `${objective.id}:blocked:${objective.revision}:${objective.controlRevision}`, eventKind: 'objective.blocked',
            eventPayload: { reason: input.reason, needs: input.needs, controlRevision: objective.controlRevision + 1 },
          })
          if (!settled) return { accepted: false, reason: 'Pending work exists or the objective changed. Resolve it or read the current objective before reporting a blocker.' }
          owner.committed = result
          return { accepted: true }
        },
        guide: key => agent.manifest.guides.find(guide => guide.key === key)?.content(localeOf(session)),
        guideKeys: () => agent.manifest.guides.map(guide => guide.key),
        readMaterial: input => base.sourceRange!(input),
        readResult: async input => {
          // A background job's whole result, else the whole result kept on the call itself.
          // A job id names the same job as its call id: both appear next to a background result.
          const byJobId = input.callId.startsWith('agent_job_') ? await repository.findJob(input.callId) : undefined
          const job = byJobId?.sessionId === session.id ? byJobId : await repository.findJobByCall(session.id, input.callId)
          const call = job?.result ? undefined : await repository.findToolCall(session.id, input.callId)
          const recorded = call?.result && typeof call.result === 'object' ? call.result as Record<string, unknown> : undefined
          const whole = job?.result ? job.result.full ?? job.result
            : recorded ? (recorded.fullResult as { summary: string; data?: unknown } | undefined) ?? { summary: String(recorded.summary ?? ''), ...(recorded.data !== undefined ? { data: recorded.data } : {}) }
              : undefined
          if (!whole) return job ? { text: `The job ${job.id} has not finished; its result arrives as a notice.`, totalCharacters: 0, offset: 0 } : undefined
          const text = resultText(whole)
          const offset = Math.min(Math.max(0, input.offset), text.length)
          const page = cutAtBoundary(text.slice(offset), RESULT_PAGE_CHARS)
          const end = offset + page.length
          return { text: page, totalCharacters: text.length, offset, ...(end < text.length ? { nextOffset: end } : {}) }
        },
        readHistory: async input => {
          if (input.messageSeq !== undefined) {
            const seq = input.messageSeq
            const [item] = await repository.readItemPage(session.id, { afterSeq: seq - 1, throughSeq: seq, limit: 1 })
            if (item?.kind !== 'user' || typeof item.payload.text !== 'string') return undefined
            const text = item.payload.text
            const start = textBoundary(text, Math.min(input.offset, text.length))
            const end = textBoundary(text, Math.min(text.length, start + RESULT_PAGE_CHARS))
            return { text: text.slice(start, end), totalCharacters: text.length, throughSeq: seq,
              ...(end < text.length ? { nextOffset: end } : {}) }
          }
          const items = await repository.readItemPage(session.id, input)
          const text = JSON.stringify(items.map(item => ({ seq: item.seq, kind: item.kind, payload: item.payload })))
          const throughSeq = items.at(-1)?.seq ?? input.afterSeq
          const end = textBoundary(text, Math.min(text.length, input.offset + 5_000))
          return { text: text.slice(input.offset, end), totalCharacters: text.length, throughSeq,
            ...(end < text.length ? { nextOffset: end } : { nextSeq: throughSeq }) }
        },
      },
    }
    return kernelContext
  }

  private failure(call: { id: string; name: string }, summary: string, code?: ToolFailureCode): DispatchResult {
    return { payload: { callId: call.id, name: call.name, status: 'error', summary, ...(code ? { code } : {}) }, cards: [], suspends: false }
  }

  private unknown(call: { id: string; name: string }, summary: string): DispatchResult {
    return { payload: { callId: call.id, name: call.name, status: 'unknown_outcome', summary }, cards: [], suspends: true }
  }
}
