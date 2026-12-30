import type { ObjectiveRecord, SessionRecord } from '../agent-kernel.repository'

/** The model result and queued wake keep the authority under which they were created. */
export const runScopeMatches = (claim: SessionRecord['activeRun'], objective: ObjectiveRecord | undefined): boolean =>
  !claim?.objectiveId || Boolean(objective && objective.id === claim.objectiveId
    && objective.revision === claim.objectiveRevision && objective.controlRevision === claim.controlRevision)

export const automaticRunAllowed = (session: SessionRecord, objective?: ObjectiveRecord): boolean =>
  !session.paused && session.workStopReason !== 'generation_deferred' && (session.workMode !== 'task' || Boolean(objective && ['active', 'waiting'].includes(objective.status)
    && !['completed', 'blocked', 'stalled', 'failed', 'paused', 'reconciling'].includes(session.workStatus)))
