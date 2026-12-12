# Silent story asset image synchronization

## Product contract

Generation is the primary operation. A node retains its internal asset/state/view reference across executions. A run records that reference and its content/style provenance without asking the user to configure it. A missing, deleted, foreign-account or out-of-scope target simply receives no synchronization work; it never rejects generation. The worker rechecks the target after generation and never recreates deleted assets or states, resolves names, or falls back to a different state.

Each state/reference has at most one automatically managed image association. Successful regeneration replaces that association's media identity in place. Previous files and all batch outputs remain in existing task history; the synchronizer does not delete files, append candidates or duplicate uploads. The stable association ID and reference key remain unchanged. If a user selects a main image, the synchronizer leaves it intact and keeps later outputs only in task history. Explicit image edits, additions and retained images are user-managed and cannot be overwritten. A user-selected or deleted primary remains protected on later reruns. Additional reference views follow the same automatic-versus-manual ownership rule.

There is no destination dialog, publication-status UI, user retry/adoption endpoint, or publication polling. Existing asset-management controls remain the user-facing authority. Existing asset-change events refresh asset and episode projections after a committed change.

## Minimal persistence

`story_asset_image_sync_jobs` is the sole new table. Its database-generated numeric primary key also supplies request order. A unique `(run_id, node_id)` prevents duplicate work. Columns identify the owning account, execution, task, asset, state and view; retain only the necessary image profile, submitted manual-selection version, primary-reference flag and ordering eligibility; and track status, a short reason, attempts, retry time and timestamps. There is no duplicate task configuration, output payload, config hash, adoption flag, first-image ID or editable destination JSON. Readiness and cleanup have partial indexes; the target index supports ordering.

`story_asset_variants.primary_selection_version` fences human changes made during generation. `primary_selection_mode` protects a manually chosen or deleted primary on future runs. `story_asset_images.is_auto_managed` distinguishes the association that the system can replace from user-managed images. One active automatic association per state/reference is enforced by a partial unique index. Media origin alone is insufficient: users can explicitly keep previously generated pictures.

The obsolete `asset_publications` and `task_completion_events` definitions and their public contracts are removed. Existing task-success/resource transactions are the durable completion fact; ordinary unbound tasks write no additional completion receipt. The structure installer replaces the obsolete development tables without historical backfill or dual readers.

## Delivery and concurrency

Eligible synchronization work is registered in the immutable run-snapshot transaction before its deterministic task can complete. Business association validation is best effort: unavailable targets are skipped. Genuine database failures are not hidden with a blanket catch inside the transaction.

Task-status publication wakes the worker for terminal task IDs independently of workflow-link timing. Lost notifications and failed starts recover in a bounded scan every 30 seconds. The frequent worker poll claims only ready or due-retry rows. A pending group reuse is not a new generation request; it never supersedes the original task. Reuse validates provenance from the original immutable workflow execution, so expiry of synchronization history cannot force a paid regeneration. Reuse does not duplicate task-history links or rewrite asset images.

Each database-only transaction claims one row with `FOR UPDATE SKIP LOCKED`, validates scope and current provenance, locks the asset and variants in consistent order, respects manual selection, validates managed media, updates the one association and commits its terminal status together. The newest eligible actual generation request for the target wins, even when it fails. Stale or superseded results remain in task history. From multi-output tasks, the first stable generated image is the automatic current result; the rest remain in task history.

Failures back off exponentially, capped at one hour, without stopping recovery after a fixed number of attempts. They do not resubmit generation, repeat billing or change successful task status. The worker batches at most 20 jobs, runs independently of the general scheduler switch, and stops admitting work before shutdown drains its active work. Event delivery happens after commit and cannot repeat synchronization.

## Record retention and file safety

The implementation default for terminal synchronization records is seven days, centralized in `IMAGE_SYNC_JOB_RETENTION_DAYS`. This is an internal operational default, not a new user setting or a historical-picture expiry promise. Recovery deletes at most 500 expired terminal rows per pass. Pending, waiting, ready and retry work is retained. One latest effective ordering record per live state/reference is retained until a newer effective request replaces it. Unresolved reuse placeholders do not remove that fence. Once the destination is deleted, its terminal fence is no longer needed.

Cleanup never deletes task history, `task_resources`, `media_objects` or object-storage bytes. In particular, `task_scoped` is a classification, not an implemented automatic TTL for all successful task outputs. History files continue to consume storage until existing storage rules make them eligible for reclamation. User deletion still uses the existing recycle-bin/grace/purge lifecycle. There is no new automatic historical-image deletion rule.

## Installation and verification

Before starting the changed API, run:

```sh
bun --filter @mina/api db:upgrade:story-asset-image-sync
```

The installer is transactional and repeatable. It adds the synchronization table and ownership/protection fields and drops only the two superseded development tables. It does not classify old pictures as automatically managed. Fresh development databases can use the canonical schema initializer.

Use `python3 scripts/test-offline.py` for isolated database tests. Verification covers repeat generation with one association, multiple replicas, manual selections/edits/deletions, missing and deleted destinations, content/style changes, cross-scope ownership, ordering across episode canvases, persistence failure recovery, multiple outputs, group reuse after cleanup, safe bounded retention, repeatable structure installation and removal of publication endpoints. No gray or production database is used.

Verification evidence:

- Full isolated API regression: 2,802 passed, zero failed, five optional live-model/Redis/performance cases skipped (346 files).
- Related story-asset/workflow/compiler regression: 199 passed; final synchronization-specific regression: 37 passed after the final ownership and partial-index changes.
- Web unit regression: 696 passed. Canvas browser regression: nine passed, including server-event refresh, no browser asset writes, persistent internal references, run locking/recovery and existing canvas interactions.
- Contracts compilation, API/web type checks and bundles, and API boundary checks passed. The web build retains its existing large-chunk advisory.
- Reproducible probe: `python3 scripts/test-offline.py --script scripts/performance/story-asset-image-sync.ts`. With 100,000 terminal jobs and one ready job, the sample table plus indexes occupies 150,429,696 bytes (about 1,504 bytes per job, with a 710-byte Chinese description profile). Ready claiming and empty recovery both use their partial indexes; five batches each deleted exactly 500 expired jobs while retaining ready work. Observed cleanup times were approximately 11–23 ms. See [the complete evidence](../performance/evidence/story-asset-image-sync.json).

The probe excludes generated media, WAL, backups, sustained concurrency and long-term update bloat. It is not a production capacity benchmark. Normal vacuum makes deleted-row space reusable; record cleanup does not promise immediate shrinkage of allocated database files.
