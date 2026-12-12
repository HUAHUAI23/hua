import type { StorageLifecycleState, StorageRetentionPolicy } from '@mina/contracts/modules/storage'

/** The singleton row id; the policy is platform-wide, not per account. */
export const STORAGE_SETTINGS_ID = 'storage'

/**
 * Seven days to change your mind, thirty more before the platform stops paying
 * to hold the bytes. Both are editable; these are what a deployment runs on
 * until an administrator says otherwise.
 */
export const DEFAULT_STORAGE_RETENTION_POLICY: StorageRetentionPolicy = {
  autoPurgeEnabled: true,
  // Twice the quota, which is generous enough that ordinary deleting never hits
  // it and tight enough that churn cannot hold storage without limit.
  maxTrashRatio: 2,
  purgeAfterDays: 30,
  sweepBatchSize: 500,
  trashGraceDays: 7,
  // A month to clear the excess, or renew, after a membership with more space ends.
  overageCleanupEnabled: true,
  overageGraceDays: 30,
  // A week to renew and take back what the cleanup moved.
  overageRestoreDays: 7,
}

/** A run that has not reported back within this window is treated as dead. */
export const STORAGE_CLEANUP_RUN_TIMEOUT_MINUTES = 30

const DAY_MS = 24 * 60 * 60 * 1000

export const addDays = (iso: string, days: number): string =>
  new Date(new Date(iso).getTime() + days * DAY_MS).toISOString()

export const subtractDays = (iso: string, days: number): string => addDays(iso, -days)

/**
 * Resolved on the server and sent to the client as a word. A browser an hour
 * behind would otherwise offer "restore" on a file the sweep has already
 * stopped protecting, and one an hour ahead would hide the button early.
 */
export const lifecycleStateOf = (
  row: { deletedAt?: string | undefined; purgedAt?: string | undefined; restorableUntil?: string | undefined },
  nowIso: string,
): StorageLifecycleState => {
  if (row.purgedAt) return 'purged'
  if (!row.deletedAt) return 'live'
  // Rows deleted before the recycle bin existed carry no deadline. Their grace
  // window is treated as already spent rather than reopened: they are internal
  // upload rollbacks, not files anyone chose to delete.
  const deadline = row.restorableUntil ?? row.deletedAt
  return new Date(deadline).getTime() > new Date(nowIso).getTime() ? 'trashed' : 'pending_purge'
}
