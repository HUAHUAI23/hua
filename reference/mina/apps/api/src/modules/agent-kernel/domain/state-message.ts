import { estimateTokens } from './tokens'
import type { ActionHistory } from './progress'
import type { AgentToolPolicy, AgentAutonomy, AgentBrief, AgentFocus, AgentPlanItem, AgentWorkMode, AgentWorkStatus } from '@mina/contracts/modules/agent-kernel'

/**
 * The last message of every step (docs/design/agent-plaza/02 §7): everything that changes from
 * step to step lives here, so the prefix before it stays cacheable. It states facts only; the
 * standards for acting on them are in the system prompt.
 */
export interface StateInput {
  workMode: AgentWorkMode
  workStatus: AgentWorkStatus
  workGoal?: string | undefined
  noProgressCount: number
  autonomy: AgentAutonomy
  toolPolicy?: readonly AgentToolPolicy[]
  paused: boolean
  budget: { limit?: number | undefined; spent: number; reserved: number }
  granted: readonly string[]
  plan: readonly AgentPlanItem[]
  brief: AgentBrief
  focus?: AgentFocus | undefined
  jobs: ReadonlyArray<{ id: string; tool: string; title: string; done: number; failed: number; total: number }>
  gates: ReadonlyArray<{ id: string; kind: string; title: string; tool?: string | undefined }>
  /** What the person settled in answers and reviews, oldest first; it outlives the visible history. */
  decisions?: readonly string[]
  /** Each pack's own reading of its workspace, already rendered. */
  packs: ReadonlyArray<{ key: string; text: string }>
  /** What the model last actually did, from the log. */
  actions?: ActionHistory
  stepsLeft: number
}

const autonomyLine: Record<AgentAutonomy, string> = {
  auto: 'auto — the person reviews only the final result; authorized spending runs without asking; an optional platform-credit ceiling still applies',
  checkpoint: 'checkpoint — the person reviews key outputs and approves spending unless explicitly granted',
  step: 'step — the person reviews every declared checkpoint and approves spending unless explicitly granted',
}

const number = (value: number): string => Number.isInteger(value) ? String(value) : value.toFixed(2)

const clip = (text: string, length: number): string => text.length > length ? `${text.slice(0, length - 1)}…` : text

interface DecisionSubject {
  title: string
  reviewKey?: string | undefined
  artifact?: { version?: number | undefined; hash?: string | undefined } | undefined
}

/** This abbreviation is for the transcript only. Authorization compares the entire artifact. */
export const decisionTitle = ({ title, reviewKey, artifact }: DecisionSubject): string => {
  const revision = artifact?.version !== undefined ? `v${artifact.version}` : artifact?.hash?.slice(0, 12)
  const details = [reviewKey, revision].filter(Boolean)
  return clip(title, 120) + (details.length ? ` [${details.join(' ')}]` : '')
}

/**
 * The person's settled answers and reviews as state lines, newest last: a question with the option
 * and words they gave, a review they passed (and whether they edited it first) or did not, with why.
 */
export const decisionLines = (gates: ReadonlyArray<{ kind: string; status: string; payload: DecisionSubject & { options?: ReadonlyArray<{ id: string; label: string }> | undefined };
  resolution?: { optionId?: string | undefined; text?: string | undefined; note?: string | undefined; edited?: boolean | undefined; byMessage?: boolean | undefined } | undefined }>, limit = 12): string[] => gates
  .flatMap(gate => {
    // Legacy sessions inferred a rejection or an answer from ordinary messages.
    if (gate.resolution?.byMessage) return []
    const title = decisionTitle(gate.payload)
    if (gate.kind === 'question' && gate.status === 'answered') {
      const option = gate.resolution?.optionId ? gate.payload.options?.find(entry => entry.id === gate.resolution!.optionId)?.label ?? gate.resolution.optionId : undefined
      const answer = [option, gate.resolution?.text].filter(Boolean).join(' — ')
      return answer ? [`asked "${title}" → ${clip(answer, 300)}`] : []
    }
    if (gate.kind === 'review' && gate.status === 'approved') return [`accepted ${title}${gate.resolution?.edited ? ' (after editing it)' : ''}`]
    if (gate.kind === 'review' && gate.status === 'rejected') return [`did not accept ${title}${gate.resolution?.note ? `: ${clip(gate.resolution.note, 300)}` : ''}`]
    return []
  })
  .slice(-limit)

export const renderState = (input: StateInput, budget = Infinity): string => {
  const lines: string[] = ['<state>', `work: ${input.workMode} — ${input.workStatus}${input.noProgressCount ? ` (no progress ${input.noProgressCount})` : ''}`]
  lines.push(`autonomy: ${autonomyLine[input.autonomy]}`)
  const policy = input.toolPolicy ?? []
  const review = policy.filter(p => p.review && (!p.mode || p.mode === 'active') && input.autonomy !== 'auto' && (input.autonomy === 'step' || p.review === 'key'))
  const approve = policy.filter(p => p.asksBeforeSpend && (!p.mode || p.mode === 'active'))
  if (review.length) lines.push(`review after production: ${review.map(p => p.tool).join(', ')}`)
  if (approve.length) lines.push(`the person confirms each batch before submission: ${approve.map(p => p.tool).join(', ')}`)
  for (const p of policy) {
    if (!p.mode || p.mode === 'active') continue
    const why = p.mode === 'suspended' ? 'paused by the operator' : p.mode === 'compare' ? 'read-only comparison' : 'not enabled for this account'
    lines.push(`${p.tool}: unavailable (${why}); neither the assistant nor a workspace panel can submit new work here.`)
  }
  if (input.paused) lines.push('paused: the person paused the session; start no new work')
  lines.push(input.budget.limit === undefined
    ? `budget: no task-specific ceiling on platform credits (personal BYOK is excluded); spent ${number(input.budget.spent)}, reserved by running work ${number(input.budget.reserved)}`
    : `budget: ${number(input.budget.limit)} platform credits (personal BYOK is excluded); spent ${number(input.budget.spent)}, reserved by running work ${number(input.budget.reserved)}, left ${number(Math.max(0, input.budget.limit - input.budget.spent - input.budget.reserved))}`)
  if (input.granted.length) lines.push(`no longer asks before: ${input.granted.join(', ')}`)
  if (input.workGoal) lines.push(`goal: ${input.workGoal}`)
  if (input.jobs.length) {
    lines.push('running in the background:')
    for (const job of input.jobs) lines.push(`  ${job.id} ${job.tool} — ${job.title} (${job.done}/${job.total} done${job.failed ? `, ${job.failed} failed` : ''})`)
  } else lines.push('running in the background: nothing')
  if (input.actions?.lastCalls) {
    lines.push(`last tool call: ${input.actions.lastCalls.map(call => `${call.name} (${call.status})`).join(', ')}${input.actions.repliesWithoutCalls
      ? `; replies since then that called no tool: ${input.actions.repliesWithoutCalls}` : ''}`)
  } else if (input.actions?.repliesWithoutCalls) lines.push(`last tool call: none in the visible history; replies that called no tool: ${input.actions.repliesWithoutCalls}`)
  if (input.decisions?.length) {
    lines.push('the person decided:')
    for (const decision of input.decisions) lines.push(`  ${decision}`)
  }
  if (input.gates.length) {
    lines.push('waiting for the person:')
    for (const gate of input.gates) lines.push(`  ${gate.id} ${gate.kind}${gate.tool ? ` (${gate.tool})` : ''} — ${gate.title}`)
  }
  if (input.brief.items.length || input.brief.assumptions.length) {
    lines.push('brief:')
    for (const item of input.brief.items) lines.push(`  ${item.label}: ${item.value}${item.from === 'person' ? item.quote ? ` — the person: "${item.quote}"` : ' — the person' : item.from === 'reference' ? ' — seen in the reference' : item.from === 'agent' ? item.quoteSource ? ` — your reading of "${item.quote}"` : ' — your reading' : ''}`)
    for (const assumption of input.brief.assumptions) lines.push(`  assumed: ${assumption}`)
  } else lines.push('brief: not written yet')
  if (input.plan.length) {
    lines.push('plan:')
    for (const item of input.plan) lines.push(`  [${item.status}] ${item.id} ${item.title}`)
  } else lines.push('plan: not written yet')
  if (input.focus?.panel || input.focus?.selection?.length) {
    lines.push(`the person is looking at: ${[input.focus.panel ? `panel ${input.focus.panel}` : '',
      ...(input.focus.selection ?? []).map(entry => `${entry.kind} ${entry.id}${entry.label ? ` "${entry.label}"` : ''}`)].filter(Boolean).join('; ')}`)
  }
  for (const pack of input.packs) lines.push('', `[${pack.key}]`, pack.text.trim())
  if (input.stepsLeft <= 2) lines.push('', `steps left before this turn must end: ${input.stepsLeft}. Say where things stand and stop.`)
  lines.push('</state>')
  const text = lines.join('\n')
  if (estimateTokens(text) <= budget) return text
  const notice = '\n[State shortened for this working window. Read the workspace or read_session_history for original requirements and details.]\n</state>'
  let low = 0, high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (estimateTokens(text.slice(0, mid) + notice) <= budget) low = mid
    else high = mid - 1
  }
  return text.slice(0, low) + notice
}
