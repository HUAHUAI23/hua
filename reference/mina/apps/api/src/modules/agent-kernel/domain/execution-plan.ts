import type { AgentGenerationScope, AgentControlVersion, AgentExecutionSummary, AgentPlanQuote } from '@mina/contracts/modules/agent-kernel'
import type { ObjectiveRecord, SessionRecord } from '../agent-kernel.repository'
import { digest } from '../public/execution-identity'
import { ExecutionRefusal, type ExecutionCandidate, type ExecutionCharge, type ExecutionTarget } from '../public/execution'

export interface ExecutionBody {
  format: 1
  generation?: NonNullable<AgentExecutionSummary['generation']>
  pack: string
  args: Record<string, unknown>
  origin: 'model' | 'person'
  manifestVersion: number
  runId?: string
  stepId?: string
  gateId?: string
  title: string
  summary: string
  timeoutMs: number
  targets: ExecutionTarget[]
  increase: { session: number; objective: number }
}

export type Decision = {
  /** Decreases observed at confirmation. The original ceilings remain part of the signed proposal. */
  reducedCredits?: Array<{ key: string; credits: number }>
  source: 'automatic' | 'approval' | 'panel'
  userId?: string
  grant?: boolean
  timestamp: string
  increase: ExecutionBody['increase']
}

export interface ExecutionPlan {
  id: string
  sessionId: string
  accountId: string
  actor: string
  requestKey: string
  tool: string
  toolVersion: number
  inputHash: string
  planHash: string
  scope: AgentControlVersion
  body: ExecutionBody
  quote: AgentPlanQuote
  confirmationRequired: boolean
  status: AgentExecutionSummary['status']
  callId: string
  decision?: Decision | null
  reason?: string | null
  createdAt: Date
  expiresAt: Date
  closedAt?: Date | null
  sealedAt?: Date | null
  leaseToken?: string | null
  leaseUntil?: Date | null
}

export const micro = (credits: number) => {
  const value = Math.round(credits * 1_000_000)
  if (!Number.isSafeInteger(value) || credits < 0 || credits > 0 && value === 0) {
    throw new ExecutionRefusal('price_unavailable', 'The amount cannot be represented at six decimal places.')
  }
  return value
}
export const amount = (units: number) => units / 1_000_000
export const total = (targets: readonly ExecutionTarget[]) => {
  const seen = new Set<string>()
  let units = 0
  for (const item of targets) {
    if (!item.charges.length) throw new ExecutionRefusal('price_unavailable', 'One or more targets are missing a price.')
    for (const charge of item.charges) {
      if (!['platform', 'byok', 'free'].includes(charge.pricing) || charge.pricing !== 'platform' && charge.credits !== 0) {
        throw new ExecutionRefusal('price_unavailable', 'The payment source is unavailable.')
      }
      if (seen.has(charge.key)) throw new ExecutionRefusal('plan_changed', 'Two targets would run the same node.')
      seen.add(charge.key)
      units += micro(charge.credits)
    }
  }
  if (!Number.isSafeInteger(units)) throw new ExecutionRefusal('price_unavailable', 'The combined price is outside the supported range.')
  return amount(units)
}

export const generationScope = (kind: AgentGenerationScope['kind'], targets: readonly ExecutionTarget[],
  args: Record<string, unknown>): AgentGenerationScope => {
  const charges = targets.flatMap(target => target.charges)
  return { kind, count: kind === 'image' ? charges.length : targets.length,
    platformItems: charges.filter(charge => charge.pricing === 'platform').length,
    redraw: Boolean(Array.isArray(args.regenerate) && args.regenerate.length || targets.some(t => t.selection.replace || t.selection.regenerate)) }
}

/** Explain why a new decision is needed without disclosing any credential identifiers. */
export const generationChange = (previous: ExecutionPlan, next: readonly ExecutionTarget[]): 'scope' | 'source' | 'cost' | 'inputs' => {
  const targets = previous.body.targets
  const keys = (items: readonly ExecutionTarget[]) => items.flatMap(t => t.charges.map(c => c.key)).sort()
  if (digest(keys(targets)) !== digest(keys(next))) return 'scope'
  const before = new Map(targets.flatMap(t => t.charges.map(c => [c.key, c] as const)))
  const charges = next.flatMap(t => t.charges)
  if (charges.some(c => c.pricing !== before.get(c.key)?.pricing)) return 'source'
  if (charges.some(c => micro(c.credits) > micro(before.get(c.key)!.credits))) return 'cost'
  return 'inputs'
}

/** Compare the actual inputs, payer, price cap and dependencies independent of who opened the card. */
export const batchIdentity = (targets: readonly ExecutionTarget[]) => digest(targets.map(t => [
  t.key, t.semanticHash, t.dependsOn.slice().sort(),
  t.charges.map(c => [c.key, c.pricing, c.usageHash, micro(c.credits)]).sort(),
]).sort())

const gap = (budget: Pick<SessionRecord, 'spentCredits' | 'reservedCredits' | 'budgetCredits'> | undefined, credits: number) =>
  !budget || budget.budgetCredits === undefined || credits <= 0 ? 0 :
    amount(Math.max(0, micro(budget.spentCredits) + micro(budget.reservedCredits) + micro(credits) - micro(budget.budgetCredits)))

export const increaseFor = (session: SessionRecord, objective: ObjectiveRecord | undefined, credits: number) =>
  ({ session: gap(session, credits), objective: gap(objective, credits) })

export const priceType = (charges: readonly ExecutionCharge[]): AgentPlanQuote['pricing'] =>
  new Set(charges.map(x => x.pricing)).size > 1 ? 'mixed' : charges[0]?.pricing ?? 'unavailable'

export const unitsOf = (charges: readonly ExecutionCharge[]) => {
  const groups = new Map<string, number>()
  for (const charge of charges) for (const item of charge.units ?? []) {
    const label = item.label.slice(0, 120)
    groups.set(label, (groups.get(label) ?? 0) + item.count)
  }
  return [...groups].map(([label, count]) => ({ label, count })).slice(0, 8)
}

export const executionHash = (plan: Omit<ExecutionPlan, 'planHash'>) => {
  const { title: _title, summary: _summary, targets, ...body } = plan.body
  return digest({ id: plan.id, sessionId: plan.sessionId, accountId: plan.accountId, actor: plan.actor, request: plan.requestKey,
    tool: plan.tool, version: plan.toolVersion, input: plan.inputHash, scope: plan.scope, expires: plan.expiresAt.toISOString(), body,
    targets: targets.map(({ label: _label, charges, ...terms }) => ({ ...terms,
      charges: charges.map(({ key, pricing, usageHash, credits }) => ({ key, pricing, usageHash, credits: credits.toFixed(6) })) })) })
}

/** A cheaper price may be accepted. Surplus on one node cannot cover a different node. */
export const assertCandidate = (fixed: readonly ExecutionTarget[], current: ExecutionCandidate) => {
  if (!fixed.length || current.targets.length !== fixed.length) throw new ExecutionRefusal('plan_changed', 'The target set changed.')
  total(current.targets.map(item => item.terms))
  for (const [index, original] of fixed.entries()) {
    const next = current.targets[index]!.terms
    const prices = new Map(next.charges.map(item => [item.key, item]))
    if (next.key !== original.key || original.semanticHash !== next.semanticHash || next.charges.length !== original.charges.length
      || digest(next.dependsOn) !== digest(original.dependsOn) || original.charges.some(item => {
        const observed = prices.get(item.key)
        return !observed || item.pricing !== observed.pricing || item.usageHash !== observed.usageHash || micro(observed.credits) > micro(item.credits)
      })) throw new ExecutionRefusal('plan_changed', 'The approved inputs, billing source, usage or price have changed.')
  }
}

/** Recovery may use only what T1 actually reserved. */
export function effectiveTarget(item: ExecutionTarget, decision?: Decision | null): ExecutionTarget {
  if (!decision?.reducedCredits?.length) return item
  const caps = new Map(decision.reducedCredits.map(cap => [cap.key, cap.credits]))
  return { ...item, charges: item.charges.map(charge => ({ ...charge, credits: Math.min(charge.credits, caps.get(charge.key) ?? charge.credits) })) }
}

type Settlement = { status: string; spent: string | null; reserved: string; cancellationRequested: boolean }
const accounting = (rows: Settlement[]) => {
  let spent = 0, reserved = 0, released = 0, skipped = 0, declined = 0, cancelling = 0
  for (const row of rows) {
    const cap = micro(Number(row.reserved))
    if (row.status === 'skipped') skipped++
    if (row.status === 'declined') declined++
    if (row.spent !== null) {
      const actual = micro(Number(row.spent))
      spent += actual
      released += cap - actual
    } else {
      reserved += cap
      if (row.cancellationRequested) cancelling++
    }
  }
  return { spent: amount(spent), reserved: amount(reserved), released: amount(released), skipped, declined, cancelling }
}

export type SummaryProjection = Pick<ExecutionPlan, 'id' | 'planHash' | 'expiresAt' | 'status' | 'tool' | 'quote'
  | 'confirmationRequired' | 'inputHash' | 'callId' | 'requestKey' | 'reason'> & {
  body: Pick<ExecutionBody, 'origin' | 'summary' | 'generation'>
}
export type SummaryCounts = Pick<AgentExecutionSummary, 'pending' | 'accepted' | 'settled' | 'totals'>
export const summaryOfPlan = (plan: SummaryProjection, rows: Settlement[] | SummaryCounts = []): AgentExecutionSummary => ({
  planId: plan.id, planHash: plan.planHash, expiresAt: plan.expiresAt.toISOString(), status: plan.status, tool: plan.tool,
  ...(plan.body.summary ? { scopeSummary: plan.body.summary.slice(0, 2_000) } : {}),
  ...(plan.body.generation ? { generation: plan.body.generation } : {}),
  quote: plan.quote, confirmationRequired: plan.confirmationRequired, inputHash: plan.inputHash, callId: plan.callId,
  ...(plan.body.origin === 'person' ? { clientRequestId: plan.requestKey } : {}),
  ...(plan.reason ? { reason: plan.reason } : {}),
  ...(Array.isArray(rows) ? {
    pending: rows.length ? rows.filter(row => row.status === 'pending').length : plan.status === 'proposed' ? plan.quote.total : 0,
    accepted: rows.filter(row => row.status === 'accepted').length,
    settled: rows.filter(row => row.spent !== null).length,
    ...(rows.length ? { totals: accounting(rows) } : {}),
  } : rows),
})
