# Performance, retention and error implementation evidence

The scope is defined by `performance-retention-error-engineering-plan-2026-10-16.md`.
Completion requires implementation and verification of the full scope, not only this checklist's first items.

## Database boundary

- All tests and database migration rehearsals must use `scripts/test-offline.py`.
- It clears inherited environment variables, masks environment files, isolates the network and PID namespaces, and starts a disposable PostgreSQL cluster.
- Isolation failure must abort execution. Do not fall back to the configured application database.
- Do not run application migration, cleanup, backfill, or seed commands against the current environment's canary database.
- Verified: `offline-isolation.test.ts`, 2 tests passed, 2026-10-16. This establishes the test boundary; it is not evidence of feature correctness.

## Implementation checklist

- [x] Shared final error classification, stable persisted codes, safe versioned evidence.
- [x] Cast compensation backoff and durable work items.
- [x] SQL checkpoint summary pagination, detail/step lookup, frontend consumers.
- [ ] Narrow hot-row projections and avoid redundant writes/large returning values.
- [x] Independent generation targets and durable incremental body storage with owner fencing.
- [x] Immutable proposal revisions.
- [x] Independent immutable playbook snapshots.
- [x] Diagnostic/business-result separation for LLM call request copies; superseded generation chunks now have reference-protected retention.
- [x] Durable usage, billing and idempotency evidence for retained calls; unknown and unsettled calls remain protected.
- [x] Event replay floor/epoch, bounded reset snapshots and configurable event TTL.
- [x] Independent live progress snapshot storage and lower-frequency durable progress writes.
- [x] Administrator retention policies, preview, bounded leased cleanup, audit.
- [x] Frontend availability, expiry, pagination and cache invalidation for events, checkpoints, proposals and document versions.
- [x] Isolated schema upgrade/new-database verification and concurrency regressions for the implemented increments.
- [x] Repository checks and verified performance measurements for the implemented increments.

## Verified first increment

- Shared final classification covers strict string HTTP statuses, root provider codes,
  relayed moderation errors and chat's final 400/422 rejection. Protocol fallback still
  uses the separate known-failure classifier. Step/target/trace code selection shares a helper.
- Empty cast compensation scans have bounded exponential backoff and single-flight
  protection; immediate delivery and manual sync are unchanged. The later outbox
  increment below replaces routine historical scanning with durable jobs.
- Checkpoint lists use persisted summaries, server filtering and a 50-row default
  (100 maximum), with stable timestamp/ID cursors and scoped detail reads. Execution
  and restore still use original snapshots. Both history dialogs and message replay
  support paging; replay can locate an old checkpoint directly by step ID.
- Added an idempotent, bounded summary upgrade. Rehearsal used 560 checkpoints with
  250 document references each. Pagination returned all IDs exactly once, including
  equal timestamps. SQL projection assertions exclude snapshots. Legacy membership,
  search, document filtering and tenant boundaries passed. No canary database was used.
- 73 tests passed across model errors, chat errors, gateway, fresh schema and step isolation.
- 5 tests passed across compensation scheduling and cast failure handling.
- 675 Web tests passed across 156 files. This does not substitute for browser/computed-style verification.
- Contracts build, i18n compile, API type checking and Web TypeScript build passed.
- Final API regression: 2,672 passed, 5 skipped, 0 failed across 326 files
  (2,677 tests; 16,709 assertions) in the isolated offline runner. This includes
  event retention, replay reset and archive conversion regressions.

## UI implementation constraint

Follow `docs/ui-design.md` and the user's Linear interaction direction: quiet hierarchy,
semantic tokens, existing components, compact controls, functional Lucide icons and
locale-bound messages. Retention controls should combine understandable presets with
custom durations. Hide storage machinery behind protected previews and availability states.

## Functional invariants

Keep model inputs, terminal persistence guarantees, owner checks, restore conflict checks, undo/redo,
completed-result reuse, cumulative usage, settlement and tenant visibility equivalent.
History and undoable revisions remain permanent by default. TTL never overrides active
recovery or financial dependencies. Cleanup must not mutate the user's current work.

## Implemented retention increment

`/admin/storage` now includes run data settings using the existing settings rows,
NumberStepper, ToggleGroup, Switch, Badge, Button, Lucide icons, semantic colors and
project i18n. The existing media numeric settings also use NumberStepper.

| Category | Suggested duration | Automatic collection available |
| --- | --- | --- |
| Progress preview events | 1 day | Yes, opt in; quiet/finished scripts only |
| Key run events | 90 days | Yes, opt in; quiet/finished scripts only |
| Successful diagnostic observations | 7 days | Yes, opt in; core error, budget and billing evidence stays |
| Failed diagnostic observations | 30 days | Yes, opt in; uncertain and unsettled calls remain protected |
| Script and assistant call request copies | 90 days | Yes, opt in; business results remain separate |
| Replaced draft text | 7 days | Yes, opt in; unreferenced replacements in closed rounds only |
| Proposal copies | Forever | No: undo dependencies remain |
| Checkpoints | Forever | No: active history chain remains |
| Document history | Forever | No: recovery and undo dependencies remain |
| Run data cleanup audit | 180 days | Yes, opt in |

All durations are administrator-editable; `forever` is an explicit value.
All new cleanup switches default off, so applying additive schema upgrades or
loading the administration page does not start deleting data. The server rejects
enabling unavailable categories even through a direct API call. This is an
intentional rollout boundary. Diagnostic observation TTL is implemented below;
business and error evidence deliberately does not expire with observations.

Schedule defaults: 10 minutes between passes, 100 rows maximum across categories,
10 seconds per transaction. Configured bounds: 1–1440 minutes, 1–1000 rows,
1–30 seconds. Each SQL statement also has a maximum 2-second timeout; budget
exhaustion rolls back the batch. Settings updates use CAS. The settings row lock
is a transaction-held cross-process lease, with SKIP LOCKED for competing workers.
Cleanup counters and changes commit atomically. Empty passes create no audit rows.

Settings have a 24-hour activation grace and a frozen first-save creation boundary.
Script calls predating that boundary are excluded. Turning off a category blocks
further collection immediately; an already executing transaction finishes before
the settings update can commit. Extending retention does not restore expired copies.

`script_llm_calls` and `agent_llm_calls` request copies are stored in payload tables;
`*_llm_call_results` keeps the durable business response independently. Cleanup
deletes request payloads and marks `request_details_expired_at` while
leaving response reuse, token counts, error classification, charge identifiers,
step state, documents and checkpoints intact. Calls with missing/pending finish
reasons, uncertain outcomes or usage, active runs/stages, missing independent
results, billing failures, or unsettled billing remain
protected. Trace exports include the expiry marker and the UI presents a localized
availability notice instead of an empty generation result. The explicit
`--compact-legacy` cutover is separate from additive backfill and is tested as
bounded and idempotent.

The cleanup index uses `(started_at, id)` with an exact partial predicate and
both lower/upper start bounds. This keeps pre-policy history outside the scan
range. A small EXPLAIN regression checks index compatibility, not production
planner cost or throughput. Preview counts are a bounded next-batch sample under
the saved policy; they are not a full-database count or byte-reclamation estimate.

## Additional regression evidence

- Retention, administration authorization, scheduler, media lifecycle and fresh
  schema: 61 tests passed across 5 files before the index-range test was added.
- Latest retention, agent stream, model classifier and script gateway regression:
  102 tests passed across 4 files, including the index-range regression.
- Web existing suite: 675 tests passed across 156 files after the UI changes.
- Final recovery and step-isolation browser regression: 31 tests passed in Chromium
  across desktop and mobile scenarios, including checkpoint summary/detail reads,
  restore conflicts, resend flows, completed-step navigation and event-expiry reconnect. The test fixture
  now uses the same summary/detail response shape as the production checkpoint API.
- This includes a history pagination browser regression with 101 summaries.
  The first request showed 50 rows, loading earlier history fetched
  the next 50, and server search located row 101 without loading all history.
  Snapshot detail requests were limited to the two selected checkpoints.
- `scripts/performance/runtime-retention-browser.ts`: real Chromium, freshly built
  production CSS. Chinese/English × light/dark passed. 390px viewport has no
  horizontal overflow. Title: 14px/600; icon: 16px, stroke width 1.75px. Presets,
  custom 45-day input, explicit permanent mode, save, background revision conflict
  and draft preservation passed. Screenshots and computed-style evidence:
  `evidence/runtime-retention-browser-2026-10-16.json` and matching PNG files.
  This covers the actual editor component; it is not a live deployment test.
- API module boundary check passed.
- Generation bodies: borrowed-source replacement and append both materialize an
  independent revision. Old reader snapshots and original reused source stay
  byte-identical. Existing execution/rollback integration passed with this regression.
- `scripts/performance/generation-target-storage.ts`: five synthetic targets,
  320 saves, 655,360 final characters. Baseline WAL: 116,359,408 bytes; normalized
  WAL: 949,800 bytes (99.18% lower). Bodies match exactly. Synthetic high-entropy
  text and disposable local PostgreSQL; not a production load/capacity forecast.

- `scripts/performance/proposal-revision-storage.ts`: 24 edits of 32 KiB
  high-entropy bodies reduced WAL from 23,335,024 to 1,707,152 bytes (92.68%
  lower). Final body and all history matched exactly; the history list was
  2,272 bytes while full detail materialization was 1,641,264 bytes. This is
  an isolated synthetic measurement, not a production capacity forecast.

New error records use classification version 2. HTTP status strings, root provider
codes, moderation responses, quota and model-not-found signals are classified
consistently. Unfamiliar 4xx responses become a stable request-rejected category;
unclassified provider failures at the actual chat/script transport boundary become
`AI_PROVIDER_REQUEST_FAILED` with uncertain outcome. They are not silently retried.
Local persistence, cancellation, ownership and preflight failures retain their
separate identity. Historical records are not relabeled automatically, and an
unknown request outcome remains unknown rather than being asserted as rejected.

## Release boundary

No migration, backfill, cleanup, seed or deployment has been run against the
configured canary database. Every regression command that can access a database
runs through the offline launcher. i18n compilation alone required cached/network
plugin loading with an empty inherited environment; it does not load API/DB code.

Before deployment, rehearse the additive upgrades in this order on a separate
database: checkpoint summaries, generation targets, LLM call payloads/results,
runtime retention, proposal
revisions, model progress, playbook snapshots, cast sync jobs. The
generation-target backfill removes migrated body copies from round JSON, so
application rollback requires compatible readers or a verified database restore;
do not roll old writers across that backfill. Pause writers for the initial
cutover unless a separately tested dual-write rollout is introduced. These scripts
are prepared and tested locally; their presence is not evidence of canary execution.

At this verification checkpoint, several later increments were still pending.
The final acceptance below supersedes that interim status and records the current
scope and remaining rollout boundary.

## Pinned methods and durable cast indexing

`script_playbook_snapshots` stores content-addressed immutable method versions,
scoped to the owning account. Stages keep only `playbook_snapshot_id`; identical
methods within an account share a version. A composite foreign key rejects
cross-account references. Creation and version insertion share one transaction;
failed stage creation cannot leave a new orphan version. Legacy JSON remains a
read fallback until its bounded, idempotent upgrade commits.

Full stage reads, CAS update results, proposal-history titles, checkpoint labels,
rollback and reopen all resolve the pinned version. Lease, heartbeat and status
queries omit both the legacy JSON and the version pointer. Stage definitions are
not replaced by whichever method happens to be current at recovery time.
Execution conversion recognizes normalized methods and archives referenced
versions together with the execution graph.

`script_cast_sync_jobs` is a transactional outbox: the successful step and its
indexing intent commit together. A failed job insert rolls back success. Frozen
method definitions distinguish final delivery from intermediate work, preserving
the existing automatic-indexing cost policy. The queue uses bounded claims,
`SKIP LOCKED`, expiring leases and lease-token fencing. Historical fallback scans
are separate, starting at five minutes and backing off to an hour when idle.
The initial upgrade backfills only successful steps without existing receipts.

Existing receipt identity remains the model-call fence. A reclaimed job never
creates a different paid-call identity or deletes an uncertain running receipt.
Failed indexing remains available for explicit author refresh; automatic retries
do not resend it. Deleted scripts retire jobs without making a model call.

Isolated checks: 12 tests across fresh-schema, pinned-version and outbox suites
passed, covering account isolation, CAS, deduplication, rollback, absent-table
upgrades, concurrent claim, lease fencing, intermediate skips, uncertain outcomes,
deleted scripts and bounded fallback scans. The existing generation, checkpoint,
restore, custom-stage-order and conversion suites also passed: 55 tests in three
files before the final ownership-lock refinement.

`scripts/performance/playbook-snapshot-storage.ts`: four stages share one version.
Physical method payload storage was 2,443,120 bytes for repeated legacy snapshots
versus 610,780 bytes for the shared version. Across 200 polls, full-row reads
returned 121,082,400 serialized bytes versus 49,400 bytes through the actual status
repository (99.96% lower). Exact pinned content was checked for all four stages.
This synthetic isolated measurement is not a production latency or WAL forecast.

## Earlier local regression checkpoint, 2026-10-16

- API full suite: 2,654 passed, 5 skipped, 0 failed across 323 files
  (2,659 tests; 16,620 assertions), using the isolated PostgreSQL runner.
- Final proposal, progress, retention and cast regression: 30 passed, 0 failed.
- LLM payload migration, retention and chat reliability regression: 21 passed, 0 failed.
- Web targeted expiry/trace regression: 7 passed, 0 failed; Web TypeScript check passed.
- API type checking, API boundary check, i18n compilation and `git diff --check` passed.
- All figures above are local verification. No canary data, migrations or
  retention settings were changed.

## Event retention and replay increment

Process observations (default 1 day) and key events (default 90 days) now have
administrator-editable retention and opt-in automatic collection. All switches
still default off. The first-save data boundary and 24-hour activation grace also
apply to events. Eligibility requires a durable stream cursor, stage ownership,
no running stage or step, and a full retention period after the most recent
stage activity. The combined request/event/audit batch remains bounded by the
same configured limit and transaction budget. Preview uses the same predicates.

`script_event_streams` stores the monotonic last sequence, replay floor and epoch.
Normal append allocates from this small row rather than MAX of retained events.
It retains account and script locks, with a script SHARE lock instead of a no-op
UPDATE. Deleting every event cannot reuse a sequence. Initialization converges
through a unique stream row; failed inserts roll back cursor allocation as well.

Cleanup takes stream locks before deleting events, skips busy streams, and
advances each affected replay floor in the same transaction as deletion and
audit. Failed audit insertion rolls back request expiry, event deletion and
cursor movement together. The additive migration initializes cursors from legacy
event maxima and is idempotent. Development execution conversion also archives
stream metadata and advances the floor/epoch without resetting the sequence.

Replay reads cursor and retained history in a REPEATABLE READ transaction.
Old cursors, changed epochs, changed replay floors and cursors ahead of the
authoritative watermark receive a `stream.reset` packet. Its bounded snapshot
combines retained key events with the latest observation per model call; raw
heartbeat volume cannot evict older lifecycle/context records. A partial
expression index supports latest-per-call selection for legacy observations.
New observations use independent progress storage; legacy rows remain readable
during the additive rollout.
The reset watermark is the committed last sequence, not the replay floor.

Snapshot events undergo the same per-step process-visibility projection as
ordinary events. Nested resets and cross-script rows are excluded. The frontend
replaces cached process details, reloads authoritative REST state and resumes
from the new watermark, epoch and floor. Empty resets also clear the old view.
A 15-second fallback poll detects cleanup and missed live notifications while
a socket is otherwise idle. Manuscripts, checkpoints, versions, billing and
undo/redo continue to use their independent repositories.

New isolated regressions cover concurrent allocation, full deletion, middle
sequence holes, failed allocation rollback, active-script and pre-policy
protection, combined cleanup rollback, migration, archive conversion, prompt
visibility and a 1,000-observation snapshot across three model calls. A real
Chromium regression verifies removal of expired process details, preservation
of the manuscript, new event delivery and reconnect query cursors.

This closes event retention/replay protection and the live-progress write-volume
optimization. The proposal body split and progress snapshot are additive upgrades;
the old columns remain read fallbacks until the migration backfill completes.

## Independent progress snapshots

`script_model_progress` stores one replaceable row per `(step_run_id,
model_call_id)`. The model gateway publishes every accepted observation to the
live bus, while durable writes happen immediately for first/state-transition/
terminal observations and otherwise at most once per five seconds. Event
sequences remain the reconnect watermark; observation packets do not advance it.
Terminal observations cannot be replaced by late older observations, and a new
call start creates a new logical state.

The HTTP events response exposes a separate `observations` collection. WebSocket
replay reads durable events and latest observations independently and bounds both
collections under backpressure. Reset packets clear old observations, reload
authoritative script state and send current snapshots. The frontend merges by
call identity and observed time and does not invalidate manuscript queries for
progress-only packets. Retention applies the process-event rule to snapshots and
rotates the stream epoch after removal. Active steps, deleted scripts, unknown
owners and superseded workers remain protected.

Eight isolated PostgreSQL tests cover pacing, terminal fencing, worker convergence,
tenant ownership, retention protection, cleanup rollback and additive migration;
seven stream tests cover observation backpressure and reset/reconnect behavior.
`scripts/performance/model-progress-storage.ts` measured 600 realtime observations,
31 snapshot writes and one final row versus 600 durable event rows in the baseline.
WAL was 32,416 bytes versus 674,624 (95.19% lower), with the normalized event
cursor unchanged at 7. This uses synthetic input and local PostgreSQL only.

## Safety reconciliation and latest local evidence

The readiness flags now match ten implemented cleanup categories. Proposal
copies, checkpoint payloads and automatic document-version bodies have optional
finite windows; their topology, current work, human edits and recovery roots
remain protected. Every unavailable detail returns a localized HTTP 410 and the
frontend clears only the affected history cache while preserving the current
manuscript and other scripts. The preceding checkpoint removed unconnected GC
preparation. The verified superseded-body adapter below provides the temporary-
text rule's real eligibility, locking and audit implementation.

Script request-copy cleanup now also requires an independent business-result
row, known usage, no unresolved billing error on the owning step, and no held
reservation in the owning account. A missing result row protects payload-only
responses from older rollouts. Another account's hold does not affect eligibility.
Preview and sweep share these predicates. The payload migration, retention and
chat-reliability regression passed 22 tests.

Script trace payloads and results preserve the original ledger's first-write
semantics: duplicate receipts may raise measured usage, but cannot overwrite the
original request or response. The integration test now replays a different,
interrupted response under the same call identity and checks that the original
request, result and successful classification survive. Validation-runtime and
retention regressions passed 44 tests after this refinement.

Chat no longer carries its own provider status parser and message-classification
tree. The shared final classifier covers recognizable nested SDK messages;
malformed statuses and unsupported inferred codes remain unclassified. BYOK
sanitization carries only an allowlisted inferred category. Unknown request
outcomes cannot authorize automatic resend, including message-only rate limits.
The separate classifier used for protocol fallback is unchanged. Shared errors,
chat, Agent transport and script gateway regressions passed 103 tests.

The Web full suite passed 678 tests across 157 files, with zero failures. The
retention editor browser probe was rerun against freshly built production CSS:
Chinese/English, light/dark, 390px mobile, presets, custom 45 days, permanent mode
and stale-draft/CAS handling passed. It measured 14px/600 headings, 16px icons and
1.75px icon stroke, with no horizontal overflow. The fixture makes no database
connections or real provider calls. Evidence and screenshots are in `evidence/`.

All database regressions continue to use the disposable PostgreSQL launcher with
masked environment files and blocked external networking. No configured canary
database migrations, cleanup or data changes were performed.

Final API regression after the safety refinements: **2,675 passed, 5 skipped,
0 failed**, 2,680 tests across 326 files and 16,833 assertions. API TypeScript
checking passed. The isolated Chromium recovery/step-isolation suite passed
**32 tests**, including history pagination, recovery conflicts, mobile flows,
event-expiry reconnect and partial-generation visibility.

The request-retention label and help text now explicitly cover both script and
assistant calls in both locales; they no longer claim assistant calls are excluded.
i18n compilation passed with an empty inherited environment. After recompiling
the copy, the Web suite again passed all 678 tests, Web TypeScript passed, and
the retention browser probe passed all four locale/theme combinations against
newly built production CSS. `git diff --check` passed.

Local logs for this verification:

- `/tmp/noble-maple-api-release-candidate.log`
- `/tmp/noble-maple-api-types-release-candidate.log`
- `/tmp/noble-maple-web-release-candidate.log`
- `/tmp/noble-maple-web-types-release-candidate.log`
- `/tmp/noble-maple-browser-release-candidate.log`
- `/tmp/noble-maple-retention-ui-release-candidate.log`
- `/tmp/noble-maple-i18n-release-candidate.log`

## Superseded generation bodies and document projections

`DrizzleGenerationBodyRetention` now implements the editable temporary-text rule
(7 days suggested, opt in) against replaced chunks. A chunk's retirement time is
recorded atomically when its original owner replaces that body revision. Appends
do not rewrite older chunks. The partial retirement index and account/body/revision
reference index bound eligibility without reading body text.

Eligibility requires a completed/cancelled round, terminal owner target and step,
a non-running stage quiet for the retention period, creation after the first-save
boundary, and no current target or borrower referencing that body revision. Current
drafts, completed reusable outputs and paused/interrupted rounds remain readable.
Migration adds nullable creation/retirement timestamps; legacy chunks with unknown
age stay protected rather than being assigned an invented age. The migration was
rehearsed twice against the old-column shape in a disposable database.

Collection takes account, stage and target locks in writer order, skips busy
parents, rechecks references after locking, and shares the global row/time budget
with requests, events and audit. Chunk deletion, counters, scheduling and audit
commit together. Seven dedicated PostgreSQL regressions cover references, current
results, unfinished work, pre-policy/unknown-age data, two workers, a three-chunk
draft under a two-row budget, active writers, a newly committed reference after
selection, an old MVCC reader, permanent mode, upgrade and audit-failure rollback.
The three-chunk example removes 70,000 obsolete content bytes and retains exactly
the final manuscript bytes; this is a logical-content measurement, not a claim
that PostgreSQL immediately shrinks the table file.

`listDocumentSummaries()` projects no content column. Empty-slot setup, all-finalized
checks, and stage-operation before/after identity/version checks use it. Full
validation reads only documents named in its input snapshot; rollback responses
read only restored IDs. The public document/overview shapes and model context
remain complete. A large-text PostgreSQL regression checks projection SQL,
field-for-field summary equivalence, more than 99% smaller serialized metadata
for the synthetic case, scoped IDs, empty selections, deleted rows and account
isolation. Recovery regressions continue to check restored text and versions.

Targeted generation/retention/stage regression: **89 passed, 0 failed** across
four files. API type checking, API boundary checks and i18n compilation passed.
Web checking uses the actual referenced projects:
`bun --no-env-file apps/web/node_modules/typescript/bin/tsc -b apps/web/tsconfig.json --pretty false`.
The root Web tsconfig is references-only; `tsc --noEmit -p` against that root
does not establish application type correctness. The referenced-project build
passed. The Web suite passed 678 tests, and the retention probe passed all
Chinese/English × light/dark cases with five ready switches and no mobile overflow.

Full regression after this increment: **2,683 API tests passed, 5 skipped,
0 failed** across 327 files (2,688 tests, 16,886 assertions), using disposable
PostgreSQL only. The Chromium recovery/step-isolation suite passed all **32**
tests. Logs: `/tmp/noble-maple-gc-api-full.log`,
`/tmp/noble-maple-gc-web-full.log`, `/tmp/noble-maple-gc-recovery-browser.log`,
`/tmp/noble-maple-runtime-retention-gc-browser.log`,
`/tmp/noble-maple-web-projects-gc-types.log` and
`/tmp/noble-maple-gc-and-projections-types.log`. No canary operations occurred.

### Interim completion ledger (superseded by final acceptance below)

This is a progress ledger, not a release-completion declaration. All remaining
items stay part of the active engineering objective.

| Requirement | Current authoritative implementation/evidence | Still required |
| --- | --- | --- |
| Target writes, proposal state and pinned methods | Independent body chunks, immutable revisions/methods; isolated equivalence/WAL evidence and recovery tests | Finish the remaining hot-row/projection and redundant-return audit |
| Progress/events and cast compensation | Snapshot pacing, ordered replay/reset, event TTL, transactional cast outbox/backoff; dedicated integration/browser evidence | Retain these invariants through the remaining GC adapters |
| Checkpoint and document reads | Summary pagination/detail lookup; document metadata and selected-ID body reads | Further narrow recovery dependency reads while proving identical conflict detection |
| Administrator policy and scheduled collection | CAS, presets/custom/forever, grace, frozen data boundary, bounded leased/audited collection; ten implemented categories | Final coordinated upgrade rehearsal |
| Temporary text | Superseded chunks have time/reference/lifecycle protection and tested collection | Candidate/check-input duplication and other disposable copied bodies |
| Proposal/checkpoint/document history | Reference-safe optional finite windows, tombstones/410 responses, topology and cache protection; defaults remain forever/off | Final coordinated upgrade rehearsal |
| Unified errors | Shared final classifier, local failure correlation, explicit unclassified status, safe grouping, unknown outcome protection and cross-boundary tests | Keep these invariants through final acceptance; no deployment version is fabricated |
| Product invariants and rollout | Disposable PostgreSQL, fake providers, typed contracts, real-browser regressions; no canary operations | Final whole-scope acceptance and coordinated upgrade rehearsal after all adapters exist |

### Diagnostic observations and failure evidence

Success and failure observation windows are now independently administrator-editable
(7 and 30 days suggested, both disabled by default). Cleanup removes only an explicit
set of timing/character/progress counters and format-attempt observations from the
small diagnostics JSON, marking `diagnostic_details_expired_at`. Unknown future fields
survive by default. No extra body table is introduced for this small observation object.

Request/resume hashes, estimates/limits, provider-send proof, routing, usage certainty,
failure code/status/source/phase, correlation, provider request identity and durable
results remain. This window is independent of the 90-day request-copy window. Calls
with unknown usage/outcome, missing independent results, active owners, billing
errors or unsettled holds stay protected. Cleanup uses the existing settings lease,
atomic audit and total row/time budget. Repeated agent receipts cannot overwrite
expired diagnostics; script receipts retain their existing first-write semantics.

Localized availability notices reuse the existing Alert, semantic tokens, Lucide
Clock icon and project messages in both chat traces and script work-process details.
Requests, results, usage and errors remain independently available.

Shared error evidence now includes a locally generated UUID `errorId`,
`classificationStatus` and a bounded `failureGroup`. Identity survives SDK causes,
BYOK sanitization, final model classification and chat wrappers without copying an
upstream-supplied errorId. Unexplained rejections and generic failures remain
unclassified. Grouping hashes only the stable semantic category, validated HTTP
status, source and phase; messages, provider/request IDs and arbitrary provider codes
are excluded. Classification uncertainty and request-outcome uncertainty remain
separate; none of these additions grants new resend permission. No deployment
version is recorded because this project currently supplies no authoritative one.

Targeted database/error regressions: **118 passed**, including exact retained
evidence, result reuse, unchanged budget rejection, tenant isolation, success/failure
windows, duplicate receipts, replica lease, shared batch and audit rollback. The
additive diagnostic migration was rehearsed twice from missing columns without
changing legacy details or enabling policy. The full-scope ledger above still applies.

Full API regression after this increment: **2,688 passed, 5 skipped, 0 failed**
(2,693 tests, 327 files, 16,988 assertions). Web: **680 passed, 0 failed**.
Recovery/step-isolation Chromium: **32 passed**. Retention editor and availability
notice passed Chinese/English × light/dark, 390px overflow, custom duration,
permanent mode, draft/CAS protection and ten ready switches; the notice uses
12px text and a 16px icon measured from production CSS. Contracts build, referenced
Web project types, API types, API boundaries, i18n compilation and whitespace
checks passed. Logs: `/tmp/noble-maple-diagnostic-error-api-full.log`,
`/tmp/noble-maple-diagnostic-error-web-full.log`,
`/tmp/noble-maple-diagnostic-error-recovery.log`,
`/tmp/noble-maple-diagnostic-browser.log`,
`/tmp/noble-maple-diagnostic-api-types.log` and
`/tmp/noble-maple-diagnostic-web-types.log`. All database and browser regressions
used the offline launcher. No canary database operation occurred.

### History retention increment

Checkpoint cleanup nulls only the large record payload and preserves the full
parent/restore/ownership graph. It protects active heads and ancestors, running
or recently changed stages, step owners, valid previews, replay receipts,
message starting points and restored-from links. Lists read summaries; expired
details return `SCRIPT_CHECKPOINT_EXPIRED` (410). Recovery reads the selected
full checkpoint plus a small topology projection, preserving abandoned-branch
conflict detection.

Proposal-copy cleanup uses a weighted batch budget. It considers only old
rejected/applied automatic copies with no manual revision, pending owner,
step-output, session/cast/round/event reference or active script. The proposal
identity remains as an expired tombstone while revision bodies are removed;
current documents and applied versions are unchanged.

Automatic document-version cleanup is independently configurable and defaults to
disabled/forever. It nulls only unreferenced non-human bodies and retains version
identity/provenance for conflict checks. Current/finalized/base versions, human
edits, checkpoints, proposals, context inputs, cast sources, generation targets
and recovery roots protect their bodies. Expired versions return
`SCRIPT_DOCUMENT_VERSION_EXPIRED` (410), and version lists omit them.

The admin editor exposes ten switches with the existing preset/custom/forever
controls and shared batch/time budget. Disposable PostgreSQL regressions covered
checkpoint, proposal-copy, runtime-retention, recovery projection and existing
document-history suites. Chromium covered open-history epoch reset, checkpoint
410, expired proposal comparison and lost-restore-response retry. No canary
connection, migration or cleanup was performed.

Final post-history acceptance rerun: API **2,698 passed, 5 skipped, 0 failed**
(2,703 tests, 17,077 assertions) across 329 files; Web **681 passed, 0 failed**
(158 files); Chromium recovery/step-isolation **35 passed**. API and Web
referenced-project type checks, API boundary checks, i18n compilation and
`git diff --check` also passed. All database and browser commands used the
offline launcher with credentials masked and external networking blocked.

## Final acceptance, 2026-10-17

The remaining history-retention and recovery-projection work is implemented and
locally accepted. All ten categories are readiness-enabled in the contract, but
every automatic cleanup switch still defaults off. The forever defaults for
checkpoints, proposal copies and document history preserve existing history unless
an administrator intentionally changes the policy. Their adapters recheck
references and active owners under locks; expired details keep identity/provenance,
return localized `410` responses, and invalidate only the relevant history view.

The checkpoint recovery source reads the selected snapshot plus a narrow
ownership/branch-topology projection. It retains stage/document locks, author-write
and external-change conflicts, active-worker checks, workflow revision checks and
replay-safe restore semantics. Step reads are limited to fields used by the
recovery planner, and the final restore response loads only documents actually
restored. Existing rollback, redo, stale-preview refresh, manual-edit
acknowledgement, lost-response replay, step isolation and completed-output reuse
tests pass with these projections.

Final local verification results:

- API: **2,712 passed, 5 skipped, 0 failed** across 332 files; 17,180 assertions.
- Web: **681 passed, 0 failed** across 158 files; 6,730 assertions.
- Chromium recovery/step-isolation: **35 passed**, desktop and mobile.
- API TypeScript, referenced Web TypeScript project build, API boundary check,
  runtime retention browser probe in Chinese/English × light/dark, and
  `git diff --check` passed. The browser probe verified 390px overflow,
  custom/permanent durations, stale-draft/CAS behavior and semantic-token styling.
- Coordinated additive upgrade rehearsal ran the complete release order twice on
  an isolated PostgreSQL schema; focused legacy-shape/idempotency tests also ran
  for the migrations. Fresh defaults did not create cleanup policy or audit
  history. Synthetic PostgreSQL WAL evidence for generation targets and proposal
  revisions remains a comparative local measurement, not a production capacity
  claim.

Logs: `/tmp/mina-final-api-full.log`, `/tmp/mina-final-web-full.log`,
`/tmp/mina-final-api-types3.log`, `/tmp/mina-final-web-types.log`,
`/tmp/mina-final-browser-regression.log`, `/tmp/mina-final-retention-ui.log`,
`/tmp/mina-final-boundaries.log` and `/tmp/mina-coordinated-upgrades4.log`.
All database/browser tests used `scripts/test-offline.py`, which masks environment
files and inherited credentials and blocks external network access. No configured
canary database was connected, migrated, cleaned or modified.

The implementation is ready for review and a separately provisioned rollout
rehearsal. It is not deployed. Before production, rehearse the additive migrations
on a separate database copy, pause old writers for generation-body and pinned
method cutovers, verify backup/restore, and keep cleanup policies disabled until
post-migration counts and UI/API compatibility are reviewed. No destructive
cleanup or canary operation is part of this local acceptance.

## Follow-up fixes and default change, 2026-10-17

This section supersedes every earlier statement that automatic cleanup defaults off.

- **Cleanup defaults on.** All ten categories default to enabled. Durations are
  unchanged: checkpoints, proposal copies and document history stay `forever`, so
  enabling them removes nothing. The first scheduled pass persists the default
  policy (revision 0), freezes its new-data boundary and starts the 24-hour grace;
  it deletes nothing. Data created before that boundary is still never collected.
  An administrator save at revision 0 replaces the default and keeps its boundary.
  Reads and schema upgrades still do not create the policy row.
- **Pinned method on status-only writes.** Candidate recovery and checkpoint commits
  return stage state without the method body. `playbookForRun` now re-reads the
  pinned version instead of falling back to the author's current method; only a
  legacy stage with no pinned version uses the current method, as before.
- **Idle realtime probe.** The 15-second WebSocket fallback reads one cursor row
  (last sequence, replay floor, epoch) plus the newest progress-snapshot time.
  Event history and progress snapshots are read only after one of those changes.
  The stream also learns the epoch when the client sent none, so an epoch-only
  rotation now produces a reset.
- **Provider request ID.** Script call failure diagnostics again record the upstream
  `x-request-id` when classification replaces the raw SDK error.

Verification (offline runner only, no canary access): API typecheck passed;
targeted retention/progress/admin suites 128 passed; screenwriting, AI, chat and
agent suites 1,270 passed, 1 skipped; full API suite 2,718 passed, 5 skipped,
0 failed (2,723 tests, 332 files); Web 681 passed. New regressions cover the
pinned-method fallback, request-ID retention, idle probe reads and the default-on
first pass. The pinned-method and request-ID regressions were confirmed to fail
without their fixes.

## Canary upgrade runbook and rehearsal, 2026-10-17

One-off script: `temp/runtime-storage-upgrade/upgrade.ts` (gitignored, like earlier
canary upgrades). It replaces running the eleven `db:upgrade:*` scripts by hand.

Rehearsal on a full `pg_dump` of the canary (4.5 GiB, PostgreSQL 16) restored into a
disposable local cluster found and fixed four release blockers that tests on the
current schema could not see:

- `upgradeProposalRetention` indexes `current_revision_id`, created only by
  `upgradeProposalRevisions`; the documented order failed. The script runs revisions first.
- `upgradeLlmCallPayloads` filtered `script_llm_calls.request_details_expired_at`
  before `upgradeRuntimeRetention` added it; the payload upgrade now adds it itself.
- `upgradeGenerationTargets` rescanned and detoasted every round per 10-round page
  (quadratic, > 10 minutes and still running); it now pages by id.
- Legacy LLM body compaction rescanned and compared copies from the start of the
  ledger for every page (about 4 s per page); it now pages by id (44 s in total).

Final rehearsal, exact production commands:

- `--apply`: 13 steps in one transaction, 16 verification checks passed, 649 s locally;
  database 4,483 → 6,472 MiB before vacuum. Canary round trips are about 15 ms, so
  expect roughly 30 minutes of downtime there.
- Differential check (`verify-equivalence.ts`, pre-upgrade copy vs new repositories):
  0 mismatches across 8,438 rounds' targets, 10,462 proposals, 674 method snapshots,
  6,552 checkpoints, 24,943 script calls, 1,833 assistant calls, 500 result reuses and
  379 event cursors. Skipped rows are proposals of deleted documents (unreadable before
  and after) and 269 assistant calls whose September diagnostics carry
  `maxOutputTokens: 0`, which the unchanged contract already rejects (pre-existing).
- Retention simulation with history included: passes of 1,000 rows took 0.3–1.0 s.
  The 90-day request-copy window covers all current canary data (oldest call
  2026-09-23); a 7-day window expired 17,381 request copies while all 25,002 results stayed.
- `--compact` (online phase): 44 s plus 37 s of VACUUM ANALYZE; no legacy bodies left;
  the differential check again reported 0 mismatches. PostgreSQL keeps file sizes after
  VACUUM (5,965 MiB); the space is reused by later writes and retention.
- `schema-drift.ts`: no missing columns, indexes (including partial predicates) or
  constraints for the release tables; only formatting-equivalent differences.

Production order:

1. Stop every old API replica (the script refuses while `postgres.js` connections remain).
2. `pg_dump -Fc` the canary; keep it until the new release is accepted. Restoring it is the rollback.
3. From `apps/api`: `DATABASE_URL=… bun --no-env-file ../../temp/runtime-storage-upgrade/upgrade.ts --apply --include-history --batch-size 1000 --interval-minutes 5`
4. Deploy the new API.
5. Online: `… upgrade.ts --compact` (clears verified legacy LLM body columns, then VACUUM ANALYZE).
6. Retention starts 24 hours after step 3; it can be paused or adjusted in `/admin/storage`.

### Canary applied: structure only, 2026-10-17

The full data migration was stopped on the canary (single transaction, rolled back with
no change) because remote round trips made it far slower than the rehearsal. The
product decision was to adapt the structure and manage only new data:

- `upgrade.ts --apply --structure-only` committed in 264 s with no application
  connections: all 13 steps, checkpoint summaries filled (required by the history list),
  6 verification checks passed; 4,576 → 4,656 MiB. The other backfills were skipped
  (new `backfill: false` option on the upgrade functions).
- Existing proposals, generation drafts, pinned methods and LLM call bodies stay in
  their legacy columns. A differential rehearsal of exactly this mode reported 0
  mismatches between the pre-upgrade copy and what the new repositories read through
  their fallbacks, including current-round drafts through the validation runtime.
- No retention policy row was written; the first scheduled pass after deploy sets the
  boundary, so only data created after deploy can ever expire. Legacy calls without a
  result row are protected from request-copy cleanup by design.
- After deploy: `upgrade.ts --resync-events` (cheap; protects against events an old
  replica wrote after the upgrade). `--compact` is not needed in this mode.

### Remaining review fixes, 2026-10-17 (no schema change)

- Legacy execution archive now copies `script_llm_call_payloads/results` before their
  cascade delete and locks the split tables; regression fails without the fix.
- `script-workbench-schema.ts` lists the generation target, chunk and call-result tables,
  so the development reset no longer refuses on external foreign keys.
- Cast indexing drains up to 10 jobs per tick (60 s budget; the gap scan still runs only
  on an empty queue) and prunes `done` jobs older than 7 days hourly in batches of 500.
  Receipts remain the resend fence.
- Traces drop stored diagnostic fields the contract now rejects (67 September assistant
  calls with `maxOutputTokens: 0` no longer fail the whole trace).
- API 2,720 passed, 5 skipped, 0 failed (333 files); Web 681 passed; typecheck passed.

### Context checkpoint selection and replaced validation records, 2026-10-17

**Context selection without full history.** Explicit step context walked the whole
stage history with every checkpoint snapshot to choose one. It now walks a
selection chain (`DrizzleScriptCheckpointLedger.chain`: summary fields plus the parent
column, expired checkpoints omitted exactly as before) and loads only the chosen
checkpoint by id. Document filtering, version reads and hash checks are unchanged.
On the restored canary copy, every stage's chain equalled the same fields of its
complete snapshots (6,552 checkpoints, 0 mismatches; parent column 0 mismatches);
selection input fell from 989 MiB to 2.6 MiB across all stages. No schema change.

**Replaced validation records (new retention category, default on, 7 days).**
`script_delivery_checks` rows are read only through a stage's current generation
round (latest run and candidate run). Recovery clears that pointer and replayed
requests for an older round are rejected, so replaced rounds never read their
records again. On the canary copy 204 records (~9 MB) were live and 12,896
(~438 MB) were never read again. Eligibility uses step/stage columns, a quiet
period, no running step, the policy data boundary and a hashed anti-join over
current rounds (1,256 ms → 194 ms on the copy); it never detoasts the record.
Collection takes the stage lock with SKIP LOCKED, rechecks, and shares the global
batch/time budget and audit. Preflight checks without a step stay protected.

- Schema: `runtime_retention_runs.validation_checks integer not null default 0`,
  added by `upgradeRuntimeRetention` (metadata-only). Applied to the canary online on
  2026-10-17 with the new API running; `--resync-events` also ran (0 stale cursors).
- Existing policy rows gain the category through schema defaults (enabled, 7 days).
- Admin UI: one more row in the existing runtime-retention list (same rows, presets,
  switch and copy style); storage and runtime browser regressions passed in both
  locales and themes with 11 switches and no 390px overflow.
- Simulation on the canary copy (boundary moved locally only): 7,540 records collected
  in 1,000-row passes; every remaining record was live or in a recently active stage.
