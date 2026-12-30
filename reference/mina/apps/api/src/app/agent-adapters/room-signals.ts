import { sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { appLogger } from '../../lib/logger/logger'

// Replicas deliver these invalidations over the existing authenticated chat sockets.
// Resolve peers from committed relationships, never a caller-provided thread id.
export function roomSignals(db: MinaDbClient, send: (thread: string, kind: string) => void) {
  return async (accountId: string, sessionId: string, kind: string, peerOnly = false) => {
    try {
      const threads = await db.execute(sql`
    select linked.thread_id from agent_sessions origin
    join agent_sessions linked on linked.account_id=origin.account_id
      and (linked.id=origin.id or (origin.agent_key='editroom' and linked.id=origin.parent_session_id and linked.agent_key='aigc')
        or (origin.agent_key='aigc' and linked.agent_key='editroom' and linked.parent_session_id=origin.id))
    where origin.id=${sessionId} and origin.account_id=${accountId}
    and origin.settings->>'editing'='advanced' and linked.settings->>'editing'='advanced'
    and origin.deleted_at is null and linked.deleted_at is null
    and linked.workspaces->'production'->'ref'=origin.workspaces->'production'->'ref'
    and (${!peerOnly}::boolean or linked.id<>origin.id)`)
      for (const row of threads) send(String(row.thread_id), 'room.' + kind)
    } catch (error) {
      appLogger.warn({ error }, 'Room notification failed after commit. Clients will resynchronize.')
    }
  }
}
