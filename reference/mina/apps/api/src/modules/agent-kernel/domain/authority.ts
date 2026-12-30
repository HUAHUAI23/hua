import type { AgentControlVersion, UpdateAgentSession } from '@mina/contracts/modules/agent-kernel'
import type { ObjectiveRecord, SessionRecord } from '../agent-kernel.repository'
import { digest } from '../public/execution-identity'

export const openObjective = (objective?: ObjectiveRecord): ObjectiveRecord | undefined =>
  objective && !['completed', 'failed', 'cancelled'].includes(objective.status) ? objective : undefined

export const controlVersion = (session: SessionRecord, objective?: ObjectiveRecord): AgentControlVersion => ({
  permissionRevision: session.permissionRevision,
  ...(objective ? { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision } : {}),
})

export const sameControl = (left: AgentControlVersion, right: AgentControlVersion): boolean =>
  left.permissionRevision === right.permissionRevision && left.objectiveId === right.objectiveId
    && left.objectiveRevision === right.objectiveRevision && left.controlRevision === right.controlRevision

/** A completed objective remains visible, but a subsequent panel action belongs only to the session. */
export const actionScope = (session: SessionRecord, objective?: ObjectiveRecord): AgentControlVersion =>
  controlVersion(session, openObjective(objective))

export const sessionCommand = (session: SessionRecord, current: ObjectiveRecord | undefined, input: UpdateAgentSession) => {
  const mode = input.mode ?? session.workMode
  const entering = mode === 'task' && session.workMode !== 'task'
  const leaving = mode === 'conversation' && session.workMode === 'task'
  const clear = input.workGoal === null || leaving
  const wantsResume = Boolean(input.resume || !clear && session.paused && input.paused === false)
  // A failed goal is closed to automatic work, panel actions and ordinary edits.
  // Only the person's resume command can continue that same goal and ledger.
  const retryFailed = wantsResume && mode === 'task' && !entering && current?.status === 'failed'
    && (input.workGoal === undefined || input.workGoal === current.goal)
  const active = retryFailed ? current : openObjective(current)
  const requested = typeof input.workGoal === 'string' ? input.workGoal : entering ? session.workGoal : undefined
  const goal = !clear && mode === 'task' && requested && (!active || active.goal !== requested) ? requested : undefined
  const paused = clear ? false : input.resume ? false : input.paused ?? session.paused
  // Versioned commands are checked under lock. A repeated legacy command without
  // a version must not interrupt the run that the first one just started.
  const continuing = !session.paused && mode === 'task' && (current?.status === 'reconciling'
    || current?.status === 'waiting' || current?.status === 'active' && session.workStatus === 'working')
  const resume = wantsResume && !continuing
  const pause = paused && !session.paused
  const settings = { ...session.settings, ...input.settings }
  if (session.settings?.editingOwner === 'editor') settings.editing = 'advanced'
  const revoked = input.revokeGrants?.filter(tool => session.granted.includes(tool)) ?? []
  const autonomy = input.autonomy ?? session.autonomy
  const budget = input.budgetCredits === undefined ? session.budgetCredits : input.budgetCredits ?? undefined
  const settingsChanged = digest(settings) !== digest(session.settings ?? {})
  const permissionChange = settingsChanged || autonomy !== session.autonomy || Boolean(revoked.length)
    || (budget !== undefined && (session.budgetCredits === undefined || budget < session.budgetCredits))
    || Boolean(input.brief && digest(input.brief) !== digest(session.brief))
    || Boolean(input.confirmBrief?.some(confirmed => session.brief.items.some(item =>
      item.label === confirmed.label && item.value === confirmed.value && !item.confirmedBy)))
  const revoke = Boolean(goal || clear || entering || pause || resume)
  return { mode, entering, leaving, active, clear, goal, paused, pause, resume, settings, settingsChanged,
    revoked, autonomy, budget, permissionChange, revoke,
    bumpPermission: permissionChange || revoke && (!active || clear || entering),
    wake: !clear && !paused && Boolean(goal || resume || entering && requested),
  }
}
