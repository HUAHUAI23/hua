import { getTableColumns, sql } from 'drizzle-orm'
import type { ScriptPlaybookSnapshot } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from '../../db/client'
import { scriptPlaybookSnapshots, scriptSharedPlaybookSnapshots, scriptStageRuns } from '../../db/schema'
import { checkHash } from './validation/core'

const { playbookSnapshot: legacySnapshot, playbookSnapshotId: _snapshotId, sharedPlaybookSnapshotId: _sharedId, ...status } = getTableColumns(scriptStageRuns)
/** Lease, heartbeat and status reads must never fetch method bodies. */
export const stageStatusColumns = status
/**
 * Scalar lookup keeps FOR UPDATE limited to the stage row. Old snapshots stay readable. A market
 * method's version is shared by every buyer and lives in its own table.
 */
export const stageSnapshot = sql<ScriptPlaybookSnapshot | null>`coalesce(${legacySnapshot},
  (select pinned.snapshot from script_playbook_snapshots pinned
   where pinned.id = ${scriptStageRuns.playbookSnapshotId} and pinned.account_id = ${scriptStageRuns.accountId}),
  (select shared.snapshot from script_shared_playbook_snapshots shared where shared.id = ${scriptStageRuns.sharedPlaybookSnapshotId}))`
export const stageReadColumns = { ...getTableColumns(scriptStageRuns), playbookSnapshot: stageSnapshot }

/**
 * Stores a pinned method version and says which column pins it: account methods stay in the
 * account's table; market methods are shared by every buyer of the same version.
 */
export async function putPlaybookSnapshot(db: MinaDbClient, accountId: string, snapshot: ScriptPlaybookSnapshot, timestamp: Date): Promise<{ playbookSnapshotId: string | null; sharedPlaybookSnapshotId: string | null }> {
  if (snapshot.promptSource === 'market_hidden' || snapshot.promptSource === 'market_public') {
    const id = `playbook_snapshot_market_${checkHash({ snapshot })}`
    await db.insert(scriptSharedPlaybookSnapshots).values({ id, snapshot, createdAt: timestamp }).onConflictDoNothing()
    return { playbookSnapshotId: null, sharedPlaybookSnapshotId: id }
  }
  const id = `playbook_snapshot_${checkHash({ accountId, snapshot })}`
  await db.insert(scriptPlaybookSnapshots).values({ id, accountId, snapshot, createdAt: timestamp }).onConflictDoNothing()
  return { playbookSnapshotId: id, sharedPlaybookSnapshotId: null }
}
