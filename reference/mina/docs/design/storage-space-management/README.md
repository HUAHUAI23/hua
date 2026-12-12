# Storage space management

How a stored file is deleted, how long it can be recovered, and when the
platform stops paying to hold it.

## The problem this replaces

`media_objects` was already the single source of truth for what an account is
holding, and it already had a `deleted_at` column — but nothing user-facing ever
set it, and nothing at all ever removed the bytes behind it. Four things were
broken before any of this could be built on top:

1. Deleting an asset-library entry soft-deleted the entry and left the media
   object live, so a user who deleted a file saw their quota unchanged.
2. No path deleted bytes from object storage. The bucket only ever grew.
3. `cleanupExpiredUploading` was implemented and tested but never scheduled, and
   it soft-deleted abandoned uploads rather than discarding them, so every
   abandoned presigned upload leaked its bytes permanently.
4. `createFromBuffer` writes the object before inserting the row, so a failed
   insert strands bytes no row will ever account for.

## Four states, not two

```text
live            deleted_at is null
trashed         deleted_at set, now < restorable_until, purged_at null
pending_purge   now >= restorable_until, purged_at null
purged          purged_at set — bytes gone, row kept as a tombstone
```

`media_objects` carries `restorable_until`, `purged_at`, `deleted_by_user_id`
and `delete_origin`. Two decisions are load-bearing:

**The restore deadline is frozen when the file is deleted, not derived at read
time.** The grace period is a promise: shortening the platform default must not
retract a window someone was already given, and lengthening it must not reopen
one they were already told had closed. This is the same reasoning the blacklist
uses when it turns a duration into a deadline on the server.

**The retention that follows is read from the current policy.** It is a platform
cost decision with no user-facing promise attached, so changing it applies to
whatever is still queued.

The lifecycle state is resolved on the server and sent to the client as a word.
A browser an hour behind would otherwise offer "restore" on a file the sweep has
already stopped protecting.

Rows deleted before this existed have no deadline; they fall back to their
deletion instant, which puts them straight into the purge queue rather than
resurrecting them. They are internal upload rollbacks, not files anyone chose to
delete.

**The row is never removed.** `asset_library_items`, `story_asset_images`,
`story_asset_voices` and `chat_message_attachments` all carry a not-null foreign
key to `media_objects`, and task lineage points at it too. A tombstone is the
only shape a purge can take — which is also why a canvas can say "this file was
deleted" instead of resolving to nothing.

### Indexes

The recycle bin and the purge queue are a small tail of a large table, so both
indexes are partial and stay proportional to what is deleted rather than to what
an account holds. `media_objects_parent_idx` exists because derived frames and
covers are separate rows that must follow their source through both deletion and
purge.

## Quota accounting

Usage is unchanged: `sum(byte_size) where status = 'ready' and deleted_at is
null`. A trashed file stops counting immediately, which is what makes deleting
feel like it did something.

That is also a way to hold unbounded real storage — delete, upload again,
repeat — so the policy carries a recycle-bin ceiling expressed as a multiple of
the quota. Over the ceiling, the oldest deletions lose the rest of their grace,
because they are the ones their owner is least likely to still be looking for.
Setting it to `0` turns the ceiling off.

The owner's storage page reports the bin next to the meter rather than inside
it, so the platform's holding cost stays visible instead of disappearing.

### Where the quota comes from

`storage-entitlement.ts` resolves it once, for the upload guard, the storage
pages and the overage sweep alike:

1. an administrator's ceiling on the account (`accounts.storage_quota_bytes`);
2. the tier the account is on — its live membership, otherwise the default
   tier (`membership_tiers.storage_quota_bytes`);
3. the platform default (1 GB).

A tier with no space of its own gives the platform default, not the default
tier's. The overview also says what the account falls back to when its
membership ends (`fallback`, only when that is smaller) and its space without a
membership (`baseQuotaBytes`), so the membership page can warn before it
happens. Tier space applies whether or not the growth switch is on: switching
growth off must never push members over their space.

### Over the quota

An account goes over when a membership with more space ends, or its quota is
lowered (or a generation lands on a nearly full account).
`accounts.storage_over_quota_since` records when; it is set the moment the
owner looks at their storage, and by the scheduler's overage pass for everyone
else, and cleared as soon as the account is back within.

- **At once:** uploads and new generation tasks are refused
  (`STORAGE_QUOTA_EXCEEDED`), and an owner cannot restore files past the quota
  (`STORAGE_RESTORE_OVER_QUOTA`; administrators can).
- **After `overageGraceDays`** (policy, default 30): the newest live files —
  each with what was derived from it — move into the recycle bin
  (`delete_origin = 'overage'`) until the rest fits. Newest first, so what the
  account keeps is exactly what it had before it outgrew the smaller space.
  The files stay restorable for `overageRestoreDays` (policy, default 7),
  space permitting — the owner's chance to renew and take them back. They sit
  outside the recycle-bin ceiling: they neither count towards it nor lose their
  window to it, so the owner's own later deletions cannot cut it short.
- **`overageCleanupEnabled = false`:** accounts may stay over indefinitely,
  only blocked from adding more; the marks are still kept so a deadline is
  honest the moment cleanup is switched back on.

The pass runs inside the storage sweep (every five minutes): one statement
resolves every account's quota in SQL — kept identical to the TypeScript
resolution, which `storage-overage.integration.test.ts` checks. The cleanup
re-reads the account's quota just before it runs, so a membership bought a
moment earlier is honoured, and recounts usage under the account's row lock, so
two replicas never move more than the excess.

## Retention policy

One row in `storage_settings` with a compare-and-swap revision:

| Field | Meaning |
| --- | --- |
| `trashGraceDays` | How long a deletion stays restorable. Frozen per row on delete. |
| `purgeAfterDays` | How long the platform keeps a file nobody can recover, measured from the moment it stopped being restorable. |
| `maxTrashRatio` | The recycle-bin ceiling, as a multiple of the account's quota. |
| `autoPurgeEnabled` | Whether the scheduler sweeps on its own. |
| `sweepBatchSize` | Rows claimed per pass. |
| `overageCleanupEnabled` | Whether accounts over their quota have their newest files moved to the bin once the grace period ends. |
| `overageGraceDays` | How long an account may stay over its quota before that, counted from when it went over. |
| `overageRestoreDays` | How long files that cleanup moved stay restorable; outside the recycle-bin ceiling. |

The two day counts are separate knobs on purpose. `purgeAfterDays` is an **age
threshold**, not a schedule: the sweep runs every tick and reclaims whatever has
passed it. Writing it as "run a big job every 30 days" would leave a file
sitting for anywhere between 30 and 60 days and turn the work into a periodic
spike.

## The sweep

A cleanup run is a record, not a log line: "what did the platform delete, when,
and who asked for it" has to be answerable after the bytes are gone.
`storage_cleanup_runs` carries the trigger, the scope, the requesting
administrator, the policy the run was decided by, and what it actually freed.

That table is also the mutex. A unique partial index on `status = 'running'`
means the insert *is* the claim: at most one sweep is in flight platform-wide, a
scheduled tick stands down behind an operator who just pressed the button, and
two runs can never double-count what they freed. A run whose process died is
reaped by the next tick after a timeout, so the mutex cannot wedge.

Within a run, the order is fixed: **bytes first, tombstone second.** A crash
between the two leaves a row that still says "not purged", and deleting an
object that is already gone is a no-op. The other order would silently strand
the bytes forever. A batch that deleted nothing stops the run rather than
re-claiming the same failing rows on the next pass.

No row lock is taken. The mutex already guarantees a single sweep, and a lock
held across object-storage deletes would be held for a network round trip per
file.

## What breaks when a file goes

Six surfaces point at a media object through a joinable column:
`asset_library_items`, `story_asset_images`, `story_asset_voices`,
`chat_message_attachments`, `task_resources` — and the canvas, which does not.

Canvas nodes keep their media ids inside Yjs updates, so "is this file still
used" could not be answered by a join. `canvas_media_references` is that answer,
projected whenever a workflow's document is compacted into a snapshot: the
moment the document it describes becomes durable. The projection lags the live
document by one compaction, which is why the storage screens present the canvas
count as indicative and the copy says a node may still reference the file.

Deletion is **not** blocked on references. It warns, and the grace period is
what makes that safe: while a file is in the bin every reference to it can still
be recovered, because references are by id and the id survives. Only the purge
is irreversible. A pinned media object that no longer resolves renders as a
"this file was deleted" slot rather than a broken image.

## Unaccounted files

Bytes in the bucket with no row behind them come from defect 4 above. Nothing
reclaims them, because the sweep only walks rows. An administrator can scan one
account's media prefix and compare it against the rows that account has.

The scan reports before it deletes, and skips objects written in the last hour
by default: an upload in flight looks exactly like an orphan, and a key the
database does not know about is the one case where a wrong deletion cannot be
explained afterwards.

## API

Owner, account-scoped:

```text
GET    /api/account/storage                                 usage, bin, policy days
GET    /api/account/storage/objects?state=live|trashed|in_bin|pending_purge|purged|all
GET    /api/account/storage/objects/:mediaObjectId/usage    what still points at it
POST   /api/account/storage/objects/delete                  → trashed
POST   /api/account/storage/objects/restore                 → live
POST   /api/account/storage/objects/expire                  ends the grace window
POST   /api/account/storage/trash/empty
```

Administration:

```text
POST   /api/admin/users/:userId/storage/objects/delete|restore|expire
POST   /api/admin/users/:userId/storage/orphans
GET|PUT  /api/admin/storage/policy
GET    /api/admin/storage/cleanup/preview[?userId=]
GET|POST /api/admin/storage/cleanup/runs
```

Ending a grace window, emptying a bin, starting a cleanup and deleting
unaccounted files are all refused to a support sign-in session. Such a session
may operate an account; it may never destroy what the account is holding. Every
administration action on someone else's files takes a reason and is written to
that account's own moderation history.

Deleting is reversible and is allowed from a support session, because the whole
point of the grace period is that it can be undone by the person it was done to.

## Screens

`/account/storage` is the owner's: the quota meter, the bin and the
awaiting-cleanup total as separate figures, a file list, and a recycle-bin tab
where each row says how many days are left. Selecting files offers delete, or
restore and permanent delete in the bin.

`/admin/storage` keeps its account picker and quota card and gains selection
actions on the object table, an unaccounted-files card, and a **Platform
cleanup** tab holding the retention policy, a preview of what a cleanup would
reclaim right now, the run button and the run history. The console continues to
read another account's media as metadata only.

## Rollout

Schema is applied by hand, as with the rest of the administration console:

```sh
bun --filter @mina/api db:push
```

`media_objects` gains four columns and three indexes; `storage_settings`,
`storage_cleanup_runs` and `canvas_media_references` are new. Nothing is
backfilled: existing soft-deleted rows are upload rollbacks and are treated as
already past their grace window.

Until an administrator saves a policy, the platform runs on the defaults in
`storage-policy.ts` (7 days restorable, 30 days retention, bin ceiling at twice
the quota, automatic cleanup on).
