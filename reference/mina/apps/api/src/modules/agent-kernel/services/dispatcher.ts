import type { AgentBrief, AgentCostEstimate, AgentPlanItem } from '@mina/contracts/modules/agent-kernel'
import type { MinaLocale } from '@mina/i18n'
import { z } from 'zod'
import type { MinaDbTransaction } from '../../../db/client'

import type { GateRecord, ObjectiveRecord, SessionRecord, ToolCallSettlement } from '../agent-kernel.repository'
import { decideCall, reviewsCheckpoint } from '../domain/policy'
import { runScopeMatches } from '../domain/run-scope'
import { decisionLines } from '../domain/state-message'
import { coerceArgs } from '../domain/coerce-args'
import { resolveName } from '../domain/names'
import { clampText, RESULT_PAGE_CHARS, RESULT_SUMMARY_CHARS, cutAtBoundary, resultText, shapeResult } from '../domain/tokens'
import type { ToolFailureCode, ToolResultPayload } from '../domain/transcript'
import type { AgentTool, CapabilityPack, PackFacts, ToolContext, ToolOutcome, ToolReconciliation } from '../public/capability'
import { ToolRejectedError } from '../public/capability'
import type { ResolvedAgent } from '../public/manifest'
import type { TurnToolSpec } from '../public/ports'
import { KERNEL_TOOLS, LOAD_GUIDE_TOOL, type KernelToolContext } from '../tools/kernel-tools'
import { createHash } from 'node:crypto'
import { addressOf, kernelLimits, localeOf, newId, nowIso, recordObjectiveMetrics, refOf, type KernelDeps } from './kernel-deps'

export interface DispatchCard { namespace: string; kind: string; id: string; version?: number; label?: string }

export interface DispatchResult {
  payload: ToolResultPayload
  cards: DispatchCard[]
  /** Nothing for the model to react to yet: work went to the background or the person decides. */
  suspends: boolean
}

interface ToolEntry { tool: AgentTool; pack?: CapabilityPack }

const SUSPENDED = new Set(['started', 'awaiting_approval', 'awaiting_answer', 'unknown_outcome'])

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
  ...(brief.items.length ? ['The brief:', ...brief.items.map(item => `- ${item.label}: ${item.value}${item.from === 'person' ? item.quote ? ` (the person: "${item.quote}")` : ' (the person)' : item.from === 'reference' ? ' (seen in the reference)' : item.from === 'agent' ? ' (your reading)' : ''}`)] : []),
  ...(brief.assumptions.length ? ['Your assumptions:', ...brief.assumptions.map(assumption => `- ${assumption}`)] : []),
  ...(decisions.length ? ['The person decided:', ...decisions.map(decision => `- ${decision}`)] : []),
  'Compare each with the work as the state shows it now. Then call finish_work again with "unmet": what they asked for that this delivery does not do, and why (an empty list when everything is done), and tell the person the same.',
].join('\n')

export class Dispatcher {
  constructor(private readonly deps: KernelDeps) {}

  /** The tool a call, job or gate names, by its current name or one it went by before. */
  find(agent: ResolvedAgent, name: string, accept: (entry: ToolEntry) => boolean = () => true): ToolEntry | undefined {
    return this.entries(agent).find(candidate => (candidate.tool.name === name || candidate.tool.formerNames?.includes(name) === true) && accept(candidate))
  }

  entries(agent: ResolvedAgent): ToolEntry[] {
    return [...KERNEL_TOOLS.map(tool => ({ tool: tool as AgentTool })), ...agent.tools.map(entry => ({ tool: entry.tool, pack: entry.pack }))]
  }

  specs(agent: ResolvedAgent, locale: MinaLocale, settings: NonNullable<SessionRecord['settings']> = {}): TurnToolSpec[] {
    return this.entries(agent).filter(({ tool }) => !tool.personOnly && (!tool.when || tool.when(settings))).map(({ tool }) => {
      const { $schema: _schema, ...inputSchema } = z.toJSONSchema(tool.parameters, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>
      const guides = agent.manifest.guides.map(guide => guide.key)
      // The guide names are the agent's, not the tool's: the model sees the exact values it may write.
      return { name: tool.name, description: tool.description(locale),
        inputSchema: tool.name === LOAD_GUIDE_TOOL && guides.length ? withChoices(inputSchema, 'key', guides) : inputSchema }
    })
  }

  /** A pack's facts for this session; absent when the pack states none. */
  async packFacts(session: SessionRecord, pack: CapabilityPack): Promise<PackFacts | undefined> {
    if (!pack.facts) return undefined
    return pack.facts.read(session.workspaces[pack.key]?.ref, { session: refOf(session), ...(session.focus ? { focus: session.focus } : {}) })
  }

  async dispatch(sessionId: string, agent: ResolvedAgent, call: { id: string; name: string; args: unknown }, expected?: { runId: string }): Promise<DispatchResult> {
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
      if (session.activeRun?.runId !== expected.runId || session.activeRun.interruptedBy || !runScopeMatches(session.activeRun, objective)) {
        return this.failure(call, 'Not executed: the reasoning segment was superseded by user input or control.', 'control_changed')
      }
    }
    const offered = this.entries(agent).filter(candidate => !candidate.tool.personOnly && (!candidate.tool.when || candidate.tool.when(session.settings ?? {})))
    // A name copied with a stray bracket or quote still reaches its tool; anything else is not guessed.
    let entry = this.find(agent, call.name, candidate => !candidate.tool.personOnly)
    if (!entry) {
      const resolved = resolveName(call.name, offered.map(candidate => candidate.tool.name))
      entry = offered.find(candidate => candidate.tool.name === resolved)
      // Recorded under the tool's own name, so an approval or a retry finds it again.
      if (entry) call = { ...call, name: entry.tool.name }
    }
    if (!entry) return this.failure(call, `No tool named ${call.name}. Available tools: ${offered.map(candidate => candidate.tool.name).join(', ')}.`, 'unknown_tool')
    // A value of the wrong JSON type that plainly means one valid value is read as that value.
    const parsed = coerceArgs(entry.tool.parameters, call.args ?? {})
    if (!parsed.success) return this.failure(call, `The arguments do not fit ${call.name}: ${issuesText(parsed.error)}.`, 'invalid_arguments')
    if (parsed.coerced) await recordObjectiveMetrics(this.deps, session, { coercedArgumentCount: 1 })
    const args = parsed.data as Record<string, unknown>
    if (session.paused && entry.tool.sideEffect !== 'read') {
      return this.failure(call, 'The person paused the session. No new work starts until they resume; say where things stand and stop.', 'paused')
    }
    const blocked = await this.blocked(session, entry, call.name)
    if (blocked) return this.failure(call, blocked.summary, blocked.code)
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
    return this.run(session, agent, entry, call, args, estimate?.credits ?? 0, undefined, expected?.runId)
  }

  /** Why a call cannot start now: something it needs does not exist, or too much already runs. */
  private async blocked(session: SessionRecord, entry: ToolEntry, name: string): Promise<{ summary: string; code: ToolFailureCode } | undefined> {
    if (entry.pack && entry.tool.requires.length) {
      const facts = await this.packFacts(session, entry.pack)
      const missing = entry.tool.requires.filter(kind => !facts?.artifacts.some(artifact => artifact.kind === kind && artifact.exists))
      if (missing.length) {
        const producers = missing.map(kind => {
          const tools = entry.pack!.tools.filter(tool => tool.produces.includes(kind)).map(tool => tool.name)
          return `${kind}${tools.length ? ` (produced by ${tools.join(' or ')})` : ''}`
        })
        await recordObjectiveMetrics(this.deps, session, { prerequisiteFailureCount: 1 })
        return { summary: `${name} needs something that does not exist yet: ${producers.join('; ')}.`, code: 'prerequisite_missing' }
      }
    }
    if (entry.tool.kind === 'job') {
      const running = await this.deps.repository.listRunningJobs(session.id)
      if (running.length >= kernelLimits(this.deps).maxActiveJobs) {
        return { summary: `${running.length} background jobs are already running, which is the limit. Wait for a notice before starting more.`, code: 'busy' }
      }
      // Causal order: what this call reads must not be in the middle of being remade.
      if (entry.pack) {
        const inputs = new Set([...entry.tool.requires, ...(entry.tool.reads ?? [])])
        const outputs = new Set(entry.tool.produces)
        const toolOf = (name: string | undefined) => entry.pack!.tools.find(candidate => candidate.name === name)
        const producing = (tool: string | undefined) => toolOf(tool)?.produces.filter(kind => inputs.has(kind)) ?? []
        // The other direction too: rewriting what a running job is reading leaves that job working from a version that is gone.
        const reading = (tool: string | undefined) => { const other = toolOf(tool); return other ? [...other.requires, ...(other.reads ?? [])].filter(kind => outputs.has(kind)) : [] }
        // Another run of the same tool works on its own targets and leaves busy ones alone.
        const others = running.filter(job => job.pack === entry.pack!.key && job.tool !== name)
        const readers = others.map(job => ({ title: job.title, kinds: reading(job.tool) })).filter(job => job.kinds.length)
        if (readers.length) {
          return { summary: `Not started: ${readers.map(job => `${job.title} is still working from the current ${job.kinds.join(', ')}`).join('; ')}, which ${name} would change under it. Call it again once that result arrives as a notice.`, code: 'busy' }
        }
        const busy = others.map(job => ({ title: job.title, kinds: producing(job.tool) })).filter(job => job.kinds.length)
        const waiting = (await this.deps.repository.listOpenGates(session.id)).filter(gate => gate.kind === 'approval' && gate.pack === entry.pack!.key && gate.tool !== name)
          .map(gate => ({ title: gate.payload.title, kinds: producing(gate.tool) })).filter(gate => gate.kinds.length)
        if (busy.length || waiting.length) {
          const what = [...busy.map(job => `${job.title} is still producing ${job.kinds.join(', ')}`), ...waiting.map(gate => `${gate.title} (producing ${gate.kinds.join(', ')}) waits for the person's approval`)]
          return { summary: `Not started: ${what.join('; ')}, which ${name} builds on. Call it again once that result arrives as a notice, if it is still the right next step.`, code: 'busy' }
        }
      }
    }
    return undefined
  }

  /** A tool the person may run from a panel, with its arguments parsed; a string says why it cannot. */
  private direct(agent: ResolvedAgent, name: string, raw: Record<string, unknown>): { entry: ToolEntry; args: Record<string, unknown> } | { summary: string; code: ToolFailureCode } {
    const entry = this.find(agent, name, candidate => candidate.tool.direct === true)
    if (!entry) return { summary: `${name} cannot be run directly.`, code: 'unknown_tool' }
    const parsed = entry.tool.parameters.safeParse(raw)
    if (!parsed.success) return { summary: `The arguments do not fit ${name}: ${issuesText(parsed.error)}.`, code: 'invalid_arguments' }
    return { entry, args: parsed.data as Record<string, unknown> }
  }

  /** What a direct call would cost, or why it cannot run; nothing starts. */
  async estimateDirect(session: SessionRecord, agent: ResolvedAgent, call: { name: string; args: Record<string, unknown> }): Promise<{ estimate?: AgentCostEstimate; refusal?: string; refusalCode?: ToolFailureCode }> {
    const found = this.direct(agent, call.name, call.args)
    if (!('entry' in found)) return { refusal: found.summary, refusalCode: found.code }
    const blocked = await this.blocked(session, found.entry, call.name)
    if (blocked) return { refusal: blocked.summary, refusalCode: blocked.code }
    if (found.entry.tool.sideEffect !== 'spend' || !found.entry.tool.estimate) return {}
    try { return { estimate: await found.entry.tool.estimate(this.context(session, agent, found.entry, newId('call')), found.args) } } catch (error) {
      return { refusal: error instanceof Error ? error.message : 'The cost could not be estimated.', refusalCode: 'estimate_failed' }
    }
  }

  /**
   * Runs a call the person started themselves from a panel: the exact tool and arguments, with
   * no model step and no approval (the person's own click is the decision). Everything else is
   * as for the model's calls: prerequisites, the ledger, the budget, background jobs.
   */
  async runDirect(session: SessionRecord, agent: ResolvedAgent, call: { id: string; name: string; args: Record<string, unknown> }): Promise<DispatchResult> {
    const found = this.direct(agent, call.name, call.args)
    if (!('entry' in found)) return this.failure(call, found.summary, found.code)
    const blocked = await this.blocked(session, found.entry, call.name)
    if (blocked) return this.failure(call, blocked.summary, blocked.code)
    let estimate: AgentCostEstimate | undefined
    if (found.entry.tool.sideEffect === 'spend' && found.entry.tool.estimate) {
      try { estimate = await found.entry.tool.estimate(this.context(session, agent, found.entry, call.id), found.args) } catch (error) {
        return this.failure(call, `The cost of ${call.name} could not be estimated: ${error instanceof Error ? error.message : 'unknown error'}.`, 'estimate_failed')
      }
    }
    return this.run(session, agent, found.entry, call, found.args, estimate?.credits ?? 0, undefined, undefined, 'person')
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
    if (!entry) return this.failure(call, `The approved tool ${call.name} is no longer available.`, 'unknown_tool')
    return this.run(session, agent, entry, call, gate.args ?? {}, gate.estimateCredits ?? 0,
      gate.objectiveId && gate.objectiveRevision !== undefined && gate.controlRevision !== undefined
        ? { id: gate.objectiveId, revision: gate.objectiveRevision, controlRevision: gate.controlRevision } : undefined)
  }

  private async run(session: SessionRecord, agent: ResolvedAgent, entry: ToolEntry, call: { id: string; name: string }, args: Record<string, unknown>, estimateCredits: number,
    expectedObjective?: Pick<ObjectiveRecord, 'id' | 'revision' | 'controlRevision'>, expectedRunId?: string, origin: 'model' | 'person' = 'model'): Promise<DispatchResult> {
    let objective = session.activeObjectiveId ? await this.deps.repository.findObjective(session.activeObjectiveId) : await this.deps.repository.findOpenObjective(session.id)
    if (expectedObjective && (!objective || objective.id !== expectedObjective.id || objective.revision !== expectedObjective.revision || objective.controlRevision !== expectedObjective.controlRevision)) {
      return this.failure(call, 'The objective changed after this call was approved. Read the current state and request approval for a new call if needed.', 'objective_changed')
    }
    // The person's own click from a panel is not the objective's work: an objective that has
    // stopped (blocked, failed, completed) does not own it and cannot refuse it.
    if (origin === 'person' && objective && !['active', 'waiting'].includes(objective.status)) objective = undefined
    const argsHash = createHash('sha256').update(JSON.stringify(args)).digest('hex')
    const intent = await this.deps.repository.recordToolIntent({
      id: newId('agent_tool_call'), sessionId: session.id, ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision } : { objectiveRevision: 1 }),
      callId: call.id, name: call.name, args, argsHash, idempotencyKey: `${session.id}:${call.id}`, timestamp: nowIso(this.deps),
      estimateCredits,
    })
    if (!intent.created && ['succeeded', 'failed', 'cancelled'].includes(intent.call.status)) {
      await recordObjectiveMetrics(this.deps, session, { duplicateToolCallCount: 1 })
      const payload = intent.call.result && typeof intent.call.result === 'object' ? intent.call.result as Record<string, unknown> : { status: intent.call.status, summary: intent.call.errorMessage ?? 'The call already settled.' }
      return { payload: { callId: call.id, name: call.name, status: (payload.status as 'ok' | 'error' | 'started' | 'awaiting_approval' | 'awaiting_answer') ?? 'error', summary: String(payload.summary ?? '') }, cards: [], suspends: intent.call.status === 'failed' }
    }
    if (!intent.created && intent.call.status === 'unknown_outcome') {
      await recordObjectiveMetrics(this.deps, session, { duplicateToolCallCount: 1 })
      return this.unknown(call, 'This call has an unknown outcome because the worker stopped after the downstream request began. Do not retry it automatically; inspect the provider receipt or ask the person how to reconcile it.')
    }
    const workerId = `agent-worker:${process.pid}:${newId('lease')}`
    const leaseMs = 120_000
    const started = await this.deps.repository.startToolCall(session.id, call.id, { workerId, timestamp: nowIso(this.deps), leaseMs,
      ...(expectedRunId ? { runId: expectedRunId } : {}),
      ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}) })
    if (!started) {
      await this.deps.repository.settleToolCall(session.id, call.id, { status: 'cancelled', expectedStatus: 'intent', timestamp: nowIso(this.deps), errorCode: 'control_changed', errorMessage: 'The session or objective changed before the side effect could be claimed.' })
      return this.failure(call, 'The session or objective changed before this action could start. Re-read the current state and choose the next action.', 'control_changed')
    }
    if (!started.claimed) return this.failure(call, 'Another worker is already executing this call. Wait for its result instead of retrying the side effect.', 'already_running')
    const settleOwned = async (input: Omit<ToolCallSettlement, 'workerId' | 'expectedStatus'>) => this.deps.repository.settleToolCall(session.id, call.id, { ...input, workerId })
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
    const context = this.context(session, agent, entry, call.id, expectedRunId)
    let outcome: ToolOutcome
    try {
      outcome = await entry.tool.execute(context, args)
    } catch (error) {
      // A tool that works on Mina's own records only starts nothing outside, so its failure is a
      // fact to act on, never an outcome that needs the person to reconcile.
      const local = entry.tool.sideEffect === 'read' || entry.tool.local === true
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
    // The working log keeps a result shaped to fit; the whole one is kept on the call for read_result.
    const shaped = (summary: string, data?: unknown) => {
      const result = shapeResult(summary, data)
      const kept = { summary: result.summary, ...(result.data !== undefined ? { data: result.data } : {}), ...(result.full ? { full: { callId: call.id, characters: result.characters ?? 0 } } : {}) }
      return { kept, ledger: result.full ? { fullResult: result.full } : {} }
    }
    if (outcome.status === 'ok') {
      const cards = artifactCards(outcome.artifacts)
      const notes: string[] = []
      if (entry.pack && reviewsCheckpoint(session.autonomy, entry.tool.checkpoint, entry.tool.keyCheckpoint === true)) {
        const gate = await this.openReview(session, entry.pack.key, entry.tool, outcome.summary, outcome.artifacts)
        cards.push(agentCard('gate', gate.id, { label: gate.payload.title }))
        notes.push(`The person now reviews ${entry.tool.checkpoint} (gate ${gate.id}); wait for their decision before building on it.`)
      }
      const result = shaped([outcome.summary, ...notes].join(' '), outcome.data)
      const payload = { callId: call.id, name: call.name, status: 'ok' as const, ...result.kept }
      if (!await settleOwned({ status: 'succeeded', timestamp: nowIso(this.deps), ...(reserved > 0 ? { creditSettlement: { ...(objective ? { objectiveId: objective.id } : {}), reserved, spent: reserved } } : {}), result: { ...payload, ...result.ledger } })) return await unknownResult()
      return { payload, cards, suspends: false }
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

  async openReview(session: SessionRecord, pack: string, tool: AgentTool, summary: string, artifacts: ReadonlyArray<{ pack: string; kind: string; id?: string | undefined; version?: number | undefined; hash?: string | undefined; label?: string | undefined; refs?: string[] | undefined }> | undefined, tx?: MinaDbTransaction): Promise<GateRecord> {
    const repository = this.deps.repository
    const objective = session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId, tx) : await repository.findOpenObjective(session.id, tx)
    const artifact = artifacts?.find(entry => entry.kind === tool.checkpoint) ?? { pack, kind: tool.checkpoint! }
    // A newer version of the same artifact replaces the review of the older one.
    for (const open of await repository.listOpenGates(session.id, tx)) {
      if (open.kind === 'review' && open.payload.artifact?.pack === artifact.pack && open.payload.artifact.kind === artifact.kind) {
        await repository.resolveGate(open.id, { status: 'superseded', timestamp: nowIso(this.deps) }, tx)
      }
    }
    const { gate } = await repository.insertGate({
      id: newId('agent_gate'), sessionId: session.id, accountId: session.accountId, kind: 'review', pack, tool: tool.name,
      ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}),
      payload: {
        title: artifact.label?.slice(0, 300) || tool.checkpoint!, summary: summary.slice(0, 2_000),
        artifact: { pack: artifact.pack, kind: artifact.kind, ...(artifact.id ? { id: artifact.id } : {}), ...(artifact.version !== undefined ? { version: artifact.version } : {}), ...(artifact.hash ? { hash: artifact.hash } : {}),
          ...(artifact.label ? { label: artifact.label.slice(0, 300) } : {}), ...(artifact.refs?.length ? { refs: artifact.refs.slice(0, 30) } : {}) },
      },
    }, tx)
    return gate
  }

  /** The person's own words in a session: messages, answers and review notes, oldest first. */
  private async personWords(sessionId: string): Promise<string> {
    const repository = this.deps.repository
    const [items, gates] = await Promise.all([repository.listItems(sessionId, 0), repository.listGates(sessionId, 200)])
    const said = items.filter(item => item.kind === 'user').map(item => String((item.payload as { text?: unknown }).text ?? ''))
    // A decision closed by a message holds that message, which is already said above.
    for (const gate of gates.filter(entry => !entry.resolution?.byMessage)) {
      const option = gate.resolution?.optionId ? gate.payload.options?.find(entry => entry.id === gate.resolution!.optionId)?.label : undefined
      said.push(...[option, gate.resolution?.text, gate.resolution?.note].filter((entry): entry is string => Boolean(entry?.trim())))
    }
    return said.join('\n\n')
  }

  /** The context a tool runs in; kernel tools additionally get a handle on the session. */
  context(session: SessionRecord, agent: ResolvedAgent, entry: ToolEntry, callId: string, activeRunId?: string): ToolContext {
    const repository = this.deps.repository
    const pack = entry.pack
    let reference = pack ? session.workspaces[pack.key]?.ref : undefined
    let personWords: Promise<string> | undefined
    const base: ToolContext = {
      ...refOf(session), callId, idempotencyKey: `${session.id}:${callId}`,
      existingWorkspace: () => reference,
      attachment: async handle => this.deps.materials?.describe?.(addressOf(session), handle),
      personWords: () => personWords ??= this.personWords(session.id),
      brief: async () => (await repository.findSessionById(session.id))?.brief ?? session.brief,
      answeredQuestion: async () => {
        const gates = await repository.listGates(session.id, 50)
        const latest = [...gates].reverse().find(gate => gate.kind === 'question' && gate.tool === entry.tool.name)
        if (!latest || latest.status !== 'answered' || !latest.resolvedAt || !repository.listToolCallsSince) return undefined
        const later = await repository.listToolCallsSince(session.id, entry.tool.name, latest.resolvedAt)
        // An answer is carried out once: a later call of this tool that did anything but ask again has used it.
        if (later.some(call => call.callId !== callId && call.status === 'succeeded' && (call.result as { status?: string } | undefined)?.status !== 'awaiting_answer')) return undefined
        return { gateId: latest.id, ...(latest.resolution?.optionId ? { optionId: latest.resolution.optionId } : {}), ...(latest.resolution?.text ? { text: latest.resolution.text } : {}) }
      },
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
        setBrief: async (brief: AgentBrief) => {
          const updated = await repository.lockSession(session.id, async (current, tx) => {
            if (activeRunId && (current.activeRun?.runId !== activeRunId || current.activeRun.interruptedBy)) return { value: false }
            await repository.updateSession(current.id, { brief }, tx)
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
          // An artifact named by its id (as the facts showed it) is read as its pack:kind; nothing is refused for the spelling.
          const declared: string[] = []
          for (const written of input.artifactRefs) {
            const [packKey, kind] = written.split(':', 2)
            if (packKey && kind && agent.packs.some(pack => pack.key === packKey)) { declared.push(written); continue }
            let named: string | undefined
            for (const pack of agent.packs) {
              const found = await pack.artifactKind?.(current.workspaces[pack.key]?.ref, refOf(current), written.trim()).catch(() => undefined)
              if (found) { named = `${pack.key}:${found}`; break }
            }
            // A kind written with a version or without its pack ("edit:v2", "final") names that kind of the
            // one pack that has it: read as meant instead of refused (docs/design/agent-plaza/30 §E23).
            if (!named) {
              const kindWritten = written.trim().split(/[:\s@#]/, 1)[0]!.toLowerCase()
              const owners: string[] = []
              for (const pack of agent.packs) {
                const facts = await this.packFacts(current, pack).catch(() => undefined)
                if (facts?.artifacts.some(artifact => artifact.kind === kindWritten && artifact.exists)) owners.push(`${pack.key}:${kindWritten}`)
              }
              if (owners.length === 1) named = owners[0]
            }
            declared.push(named ?? written)
          }
          input = { ...input, artifactRefs: [...new Set(declared)] }
          const missing: string[] = []
          for (const reference of input.artifactRefs) {
            const [packKey, kind] = reference.split(':', 2)
            const pack = agent.packs.find(candidate => candidate.key === packKey)
            const facts = pack ? await this.packFacts(current, pack).catch(() => undefined) : undefined
            if (!pack || !kind || !facts?.artifacts.some(artifact => artifact.kind === kind && artifact.exists)) missing.push(reference)
            if (pack?.verifyCompletion) {
              const verification = await pack.verifyCompletion(current.workspaces[pack.key]?.ref, refOf(current), { goal: current.workGoal ?? '', artifactRef: reference }).catch(() => ({ valid: false, reason: 'The capability verifier could not read the current result.' }))
              if (!verification.valid) missing.push(verification.reason ? `${reference} (${verification.reason})` : reference)
            }
          }
          if (missing.length) {
            const available = (await Promise.all(agent.packs.map(async pack => {
              const facts = await this.packFacts(current, pack).catch(() => undefined)
              return facts?.artifacts.filter(artifact => artifact.exists).map(artifact => `${pack.key}:${artifact.kind}`) ?? []
            }))).flat()
            return { accepted: false, reason: `These declared artifacts do not exist in the current workspace: ${missing.join(', ')}. Artifacts are named pack:kind; the ones that exist now: ${available.join(', ') || 'none'}.` }
          }
          // What a pack knows about the delivery is told with it: a notice the agent cannot leave out, not a gate.
          const notes = (await Promise.all(agent.packs.map(pack => pack.completionNotes?.(current.workspaces[pack.key]?.ref, refOf(current), objective.metrics)
            .catch(() => [] as string[]) ?? Promise.resolve([] as string[])))).flat()
          if (notes.length) input = { ...input, unmet: [...new Set([...(input.unmet ?? []), ...notes])].slice(0, 20) }
          const timestamp = nowIso(this.deps)
          const settled = await repository.settleObjective(objective.id, {
            status: 'completed', stopReason: 'model_finished', completedAt: timestamp,
            expectedRevision: objective.revision, expectedControlRevision: objective.controlRevision, expectedSessionRevision: current.revision,
            requireNoPendingWork: true, requireNoUnknownOutcomes: true, excludeToolCallId: callId,
            sessionPatch: { workStatus: 'completed', workStopReason: 'model_finished', noProgressCount: 0, lastProgressAt: timestamp, wakePending: false },
            eventKey: `${objective.id}:completed:${objective.revision}`, eventKind: 'objective.completed',
            // Declared artifacts were checked above; a delivery with none (a text answer) is accepted
            // and recorded as unverified rather than refused.
            eventPayload: { summary: input.summary, artifactRefs: input.artifactRefs, verified: input.artifactRefs.length > 0, ...(input.unmet?.length ? { unmet: input.unmet } : {}), controlRevision: objective.controlRevision + 1 },
          })
          if (!settled) return { accepted: false, reason: 'The objective changed while completion was being verified. Read the current state and try again if the goal is still complete.' }
          await repository.appendItems(current, [{ kind: 'notice', payload: {
            type: 'objective_completed', summary: input.summary, artifactRefs: input.artifactRefs, verified: input.artifactRefs.length > 0, ...(input.unmet?.length ? { unmet: input.unmet } : {}),
          } }])
          return { accepted: true, artifactRefs: input.artifactRefs }
        },
        reportBlocked: async input => {
          const current = await repository.findSessionById(session.id)
          if (!current || current.paused || current.workMode !== 'task') return { accepted: false, reason: 'The session is paused or is no longer a delegated task.' }
          if (current.activeRun?.interruptedBy) return { accepted: false, reason: 'A newer user message must be consumed before reporting a blocker.' }
          const objective = current.activeObjectiveId ? await repository.findObjective(current.activeObjectiveId) : await repository.findOpenObjective(current.id)
          if (!objective || !['active', 'waiting'].includes(objective.status)) return { accepted: false, reason: 'The objective changed or is no longer active.' }
          const settled = await repository.settleObjective(objective.id, {
            status: 'blocked', stopReason: input.reason, stopDetail: { needs: input.needs },
            expectedRevision: objective.revision, expectedControlRevision: objective.controlRevision, expectedSessionRevision: current.revision,
            requireNoPendingWork: true, excludeToolCallId: callId,
            sessionPatch: { workStatus: 'blocked', workStopReason: input.reason, noProgressCount: 0, wakePending: false },
            eventKey: `${objective.id}:blocked:${objective.revision}`, eventKind: 'objective.blocked',
            eventPayload: { reason: input.reason, needs: input.needs, controlRevision: objective.controlRevision + 1 },
          })
          if (!settled) return { accepted: false, reason: 'Pending work exists or the objective changed. Resolve it or read the current objective before reporting a blocker.' }
          await repository.appendItems(current, [{ kind: 'notice', payload: {
            type: 'objective_blocked', reason: input.reason, needs: input.needs,
          } }])
          return { accepted: true }
        },
        guide: key => agent.manifest.guides.find(guide => guide.key === key)?.content(localeOf(session)),
        guideKeys: () => agent.manifest.guides.map(guide => guide.key),
        readMaterial: async input => this.deps.materials?.read(addressOf(session), input),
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
          const items = await repository.readItemPage(session.id, input)
          const text = JSON.stringify(items.map(item => ({ seq: item.seq, kind: item.kind, payload: item.payload })))
          const throughSeq = items.at(-1)?.seq ?? input.afterSeq
          const end = Math.min(text.length, input.offset + 5_000)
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
