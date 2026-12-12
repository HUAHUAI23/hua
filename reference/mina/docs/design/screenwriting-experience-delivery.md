# Screenwriting Experience Delivery

Scope: deliver all three batches agreed with the author. This checklist tracks
implementation and verification, not just visible controls.

## Batch 1: Confirmed Manuscripts

- [x] Immutable checkpoint labels: stage, step, confirmation and final adoption.
- [x] Stage/step history first; conversation edits remain available underneath.
- [x] Historical full text, partial selection/copy, full copy and download.
- [x] Desktop/mobile reading, loading/error states and no current-text fallback.
- [x] Legacy history remains readable without invented provenance.
- [x] Earlier saved versions load by cursor; failed pages retain loaded history.
- [x] Stage groups follow the workbench's configured stage order.

## Batch 2: Editing And Recovery

- [x] Undo one change or a whole revision, preserving later unrelated edits.
- [x] Explicit overlapping-edit conflicts and a durable reversal record.
- [x] Redo reverses the actual saved undo, including its conflict choices.
- [x] Cross-stage checkpoint recovery, including completed stages and old cursors.
- [x] Restore-confirmed-text versus keep-current-text-and-rerun are distinct.
- [x] Preview matches atomic execution; stale/idempotent requests are covered.
- [x] Preserve downstream text/history, invalidate affected workflow completion.
- [x] Resume sequentially through later stages with normal confirmation gates.

## Batch 3: Context And Conversation

- [x] Default inheritance and explicit sources, including step confirmations.
- [x] Explicit base manuscript or blank generation; no excluded-content leakage.
- [x] Missing sources fail clearly; actual source revisions persist per run.
- [x] User edit/resend/copy; assistant copy/regenerate; inline failed-run retry.
- [x] Earlier edits use recovery preview; retries preserve original input.
- [x] Legacy messages without provenance require selecting a saved starting point.
- [x] Images reach a vision-capable model as visual content.
- [x] PDF, Word and text extraction, preview, parsing failures and size limits.
- [x] Scanned PDF has explicit OCR handling; legacy Word supports text extraction.
- [x] Attachments persist with requests and obey context inclusion rules.
- [x] Stale attachment requests cannot restore a newer pending revision.

## Verification

- [x] Focused domain/API tests, including concurrency and authorization.
- [x] Browser workflows with desktop/mobile screenshots and computed styles.
- [x] Actual workbench routing updates stage, episode and subsequent send scope.
- [x] Type checks, boundaries and diff checks.
- [x] Requirement-by-requirement final audit against implemented behavior.

UI follows `docs/ui-design.md`: semantic tokens, restrained lists, shared controls,
32px controls, 6px corners, monochrome icons and accessible focus feedback.

## Verification Evidence (2026-09-22)

- 98 focused tests passed across attachment parsing, change reversal, rollback
  planning, explicit context, process visibility, document/stage services, model
  gateway and frontend retry logic. The 34 stage-service tests passed again after
  adding the stale attachment regression assertions.
- Legacy `.doc` extraction was checked with `node-word-extractor`'s `test01.doc`
  fixture at commit `d971d9f69056245ae129bd2ce31436d518293854`: 186 extracted
  characters, including preserved Unicode. PDF, DOCX and TXT fixtures are covered
  by the automated parser tests.
- All 22 PostgreSQL runtime integration tests passed in isolated test schemas.
  The completed-stage test restores a second-stage confirmation after completing
  stage three, verifies preserved downstream text and invalidated finalization,
  blocks premature downstream execution, then completes both stages again.
  Another test inspects actual model input for steps 1 and 2 while excluding
  step 3, current text and automatic inputs. Round persistence covers attachments.
- All 36 tests in `playwright.screenwriting-ui.config.ts` passed. Two added tests
  against `/script/:scriptId` then passed for desktop and mobile, checking restored
  navigation, episode 6 / batch 2, request revision and failed-send draft retention.
- `screenwriting-ai-review-ui.spec.ts` checks selected-passage clipboard contents,
  full copy/download, historical-load failures, paginated history retries,
  per-hunk conflict undo/redo, attachment parsing retries and click-only images.
- `screenwriting-recovery-ui.spec.ts` checks recovery preview, manual-change
  acknowledgment, stale state, ambiguous-response replay and earlier messages.
- `screenwriting-planning-ui.spec.ts` checks context save/reload, stable references
  after reordering, removed-source errors and mobile layout.
- API `tsc --noEmit -p tsconfig.json`, web `tsc -b tsconfig.json`,
  `bun run check:boundaries` and `git diff --check` passed.
- `bun run build:web` and the API Bun bundle passed. The web build retains its
  existing large-chunk warnings.
- Production CSS measured against rendered attachment-button markup: 32px height,
  6px radius, 14px text, 16px icon and 1.75px icon stroke.
- Desktop/mobile screenshots were inspected; affected readers, context controls,
  recovery dialogs and composers fit their viewports. Stage rails retain their
  existing horizontal scrolling on narrow screens. The four screenshot-producing
  history, context, attachment and cross-stage tests also passed after the final
  stage-order changes.
- Local web/API servers run on ports 3000/3001; the web proxy's `/api/health`
  returns `status: ok`. No new database migration is needed for these JSON fields.

## Operating Limits

- Images require a model that accepts visual input. The gateway test verifies the
  real multimodal HTTP payload without calling a paid external model; traces do
  not contain image binary.
- PDF/Word/TXT attachments supply extracted text, not page layout or embedded
  illustrations. Scanned PDFs need OCR before upload. Empty-page PDFs and corrupt
  or encrypted documents fail explicitly rather than silently losing content.
- Up to 6 files per message, 8 MB per file, 200 PDF pages, 120,000 characters per
  file and 200,000 extracted characters per message. DOCX archives have additional
  entry and uncompressed-size limits. UTF-8 and BOM-marked UTF-16 text are supported.
- Attachments belong to their original request and retries. Later steps do not
  inherit them automatically. Selected manuscripts can already contain earlier
  edits; excluding a step does not remove text inherited inside another selected
  snapshot. Use the intended earlier writing base for strict snapshot isolation.
- Recovery preserves old history and subsequent manuscripts, but invalidates
  affected downstream completion. Continuing still uses normal step confirmation
  and downstream reopening; it never automatically runs all later model calls.
- These changes are uncommitted.
