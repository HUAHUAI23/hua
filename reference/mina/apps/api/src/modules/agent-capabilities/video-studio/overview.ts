import type { SessionRef } from '../../agent-kernel/public/capability'
import type { ProductionWorkspace, WorkspaceReader } from './ports'

/** A read phase is short-lived and local to one immutable observation. There is no shared cache. */
export const readOverview = (reader: WorkspaceReader, session: SessionRef, workspace: ProductionWorkspace) => {
  const phase = session.reads
  if (!phase) return reader.overview(session, workspace)
  const key = JSON.stringify(['production.overview', session.accountId, session.userId, session.sessionId,
    phase.revision, phase.permissionRevision, workspace])
  const existing = phase.values.get(key)
  if (existing) return existing as ReturnType<WorkspaceReader['overview']>
  const result = reader.overview(session, workspace)
  phase.values.set(key, result)
  return result
}
