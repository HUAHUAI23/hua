import type { AgentControlVersion } from '@mina/contracts/modules/agent-kernel'
import type { AgentTool, CapabilityPack, PackFacts } from '../public/capability'
import type { AgentKernelRepository, SessionRecord } from '../agent-kernel.repository'
import type { MinaDbTransaction } from '../../../db/client'
import { actionScope } from './authority'

/** A follow-up can supersede a decision while a read of this same task is
 * still in flight. It carries evidence only, never an approval or a command. */
export const sameObservationScope = (left: AgentControlVersion, right: AgentControlVersion) =>
  left.permissionRevision === right.permissionRevision && left.objectiveId === right.objectiveId
  && left.objectiveRevision === right.objectiveRevision

export const waitingForObservation = (session: SessionRecord) => ({
  code: 'busy' as const, waiting: true,
  summary: session.locale === 'zh-Hans'
    ? '相关素材的观察结果仍待处理，本次操作尚未开始。结果会随会话通知送达。'
    : 'Not started. An observation of these inputs is pending or has not yet informed a response. Its result arrives in the session.',
})

/** Only the input identifiers and the notice cursor survive. The observations
 * themselves are already in the transcript and the job result. */
export interface UnreadObservation {
  kind: string
  refs: string[]
  /** Original notice positions, even if a subsequent draft advances through. */
  notices: number[]
  /** Only these model calls may consume the decision to rewrite the draft. */
  writers?: string[]
  through: number
  scope: AgentControlVersion
}

export const observedRefs = (tool: AgentTool, args: Record<string, unknown>) =>
  tool.observes ? tool.selectedRefs?.(args, tool.observes) ?? [] : []

export function recordObservation(prior: UnreadObservation | undefined, kind: string, refs: readonly string[],
  through: number, scope: AgentControlVersion): UnreadObservation {
  const previous = prior?.kind === kind && sameObservationScope(prior.scope, scope) ? prior : undefined
  const merged = [...new Set([...(previous?.refs ?? []), ...refs])]
  // Bound the cursor even when many observations finish before the next model reply.
  // An empty selection here means unknown scope, never a truncated allow-list.
  const notices = [...(previous?.notices ?? []), through]
  return { kind, through, scope, notices, refs: previous?.refs.length === 0 || merged.length > 240 ? [] : merged }
}

export type ObservationUse = {
  pack: CapabilityPack
  tool: AgentTool
  callId?: string | undefined
  args: Record<string, unknown>
  facts: PackFacts | undefined
  review?: boolean
}

export const affects = ({ tool, args, facts, review }: ObservationUse, refs: readonly string[]) =>
  !refs.length || (facts?.observationAffects?.(tool.name, args, refs, Boolean(review)) ?? true)

type Input = { name: string; args: Record<string, unknown>; scope?: AgentControlVersion }

export async function observationPending(repository: AgentKernelRepository, session: SessionRecord, use: ObservationUse,
  active: readonly Input[], scope?: AgentControlVersion, tx?: MinaDbTransaction) {
  const { pack, tool } = use
  const kind = tool.waitsForObservations
  if (!kind) return false
  const unread = session.workspaces[pack.key]?.unreadObservation
  if (!unread && !active.length) return false
  // Panel calls have no step offer. A new goal may reuse the same objective id.
  const live = scope ?? actionScope(session, session.activeObjectiveId ? await repository.findObjective(session.activeObjectiveId, tx) : undefined)
  const current = (version?: AgentControlVersion) => !version || sameObservationScope(version, live)
  if (unread?.kind === kind && current(unread.scope)
    && !(use.callId && unread.writers?.includes(use.callId)) && affects(use, unread.refs)) return true
  return active.some(input => {
    const observer = pack.tools.find(item => item.name === input.name && item.observes === kind)
    if (!observer || !current(input.scope)) return false
    const refs = observedRefs(observer, input.args)
    return refs.length > 0 && affects(use, refs)
  })
}

/** Acquire the session lock before this check. Claim, completion, review and
 * authorization must each see either a pending read or its durable notice. */
export async function observationPendingLocked(repository: AgentKernelRepository, session: SessionRecord,
  use: ObservationUse, tx: MinaDbTransaction, scope?: AgentControlVersion) {
  if (!use.tool.waitsForObservations) return false
  const kind = use.tool.waitsForObservations
  const names = use.pack.tools.filter(item => item.observes === kind).map(item => item.name)
  // A decision to recompile must protect the draft even before its job appears.
  const writers = use.review || use.tool.generation
    ? use.pack.tools.filter(item => item.waitsForObservations === kind && !item.generation).map(item => item.name) : []
  const active = await repository.listActiveToolInputs(session.id, [...names, ...writers], tx)
  return active.some(input => writers.includes(input.name)) || observationPending(repository, session, use, active, scope, tx)
}
