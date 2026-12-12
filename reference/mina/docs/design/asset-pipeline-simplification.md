# Asset pipeline simplification

## Objective and acceptance evidence

The asset stage must remain complete for ordinary models while presenting identities and
their states rather than connected execution components. Preserve source-grounded states,
population facts, existing media, durable node IDs, manual edits and reusable prior plans.

| Requirement | Implementation / acceptance evidence | Status |
| --- | --- | --- |
| Compact model-only facts, grouped by asset; old delta remains readable | Schema portability, adapter and legacy replay tests | verified |
| Validate identities, states, references, cycles and capacity before asset writes | Invalid-state/cycle/capacity cases and ordered inheritance tests | verified |
| Repair only invalid asset components, preserving independent successful work | Mixed valid/invalid run tests; repair scope and bounded attempts | verified |
| One image-prompt result per requested image; IDs and edges supplied by code | Prompt output-schema and chain tests | verified |
| Scene spatial reference separate from explicit named-person composition, without erasing population facts | Scene/subject compilation and downstream selection tests | verified |
| Asset identity/state display separate from executable dependency closure | Canvas grouping, execution across asset groups, cycle and isolation tests | verified |
| References inspectable on demand, with existing UI and i18n | Browser tests and desktop/mobile screenshots | verified |
| Old plans/media/manual changes remain usable without paid regeneration | Recompilation, idempotency, migration and hand-edit preservation tests | verified |
| Remove duplicated review inventory while preserving stale-review detection | Snapshot/fingerprint and review tests | verified |
| Full validation | Contracts/API/web checks, relevant integration and browser tests, build | verified |

## Verified starting case

The inspected episode produced eight identities, eleven image tasks and six edges. All
eleven plan items compiled. Its canvas had eighteen total nodes and a six-image connected
group combining two people and two locations. Advisory review timed out; the asset plan
itself succeeded. The existing extractor also accepts missing referenced states and cyclic
inheritance before writes. These are separate issues and need separate regression cases.

The source episode and credentials are not checked into this document or test fixtures.
Canary investigation is read-only; implementation and verification use local fixtures.

## Implementation

- Model output contains identities and their persistent states. The server creates durable
  IDs, state actions, main-reference keys and graph edges. Image sub-calls return one prompt.
  The compact portable schema is 2,633 characters versus the inspected legacy schema's
  9,884 (about 73% smaller); this is schema size, not a measured reduction in total tokens.
- Validate before writes, including existing/default states, inheritance order, cycles through
  stored assets, conflicting declarations and model image-input capacity. Repair rejected
  assets only, bounded to two attempts; independent valid facts survive exhausted repair.
  Local aliases are reconciled consistently during initial parsing, repair and durable replay.
- Separate scene spatial references from named-person compositions. Keep story population
  facts and require explicit named-person image coverage when a downstream shot needs it.
- Show asset categories, identities and states by default. Reference details expand on demand;
  the generation graph remains accessible. Use project components, tokens and both locales.
- Group canvas nodes by identity while execution resolves permitted dependencies across
  sibling asset groups. Whole-section runs schedule shared producers once and reuse unchanged
  outputs. Episode and account boundaries remain enforced.
- Legacy group tidying preserves IDs, images, manual prompts, notes and edges; it is scoped,
  idempotent and undoable. Missing upstream images no longer discard paid downstream prompts;
  stored drafts can be recompiled after a base image is supplied without another model call.
- Advisory review sends each full asset snapshot once. Existing omission fingerprints and
  stale-edit protection remain compatible with historical review records.

## Validation

- `python3 scripts/test-offline.py apps/api/src`: **2,375 passed, 5 skipped, 0 failed**,
  including temporary PostgreSQL integration tests. Skips require a paid live model, Redis,
  or an explicitly enabled large performance fixture. Ordinary `bun run test` cannot run
  the seven process/database isolation cases directly; the offline entrypoint passed them.
- `bun test apps/web/src`: **634 passed, 0 failed**.
- Contracts **127 passed**, editor **73 passed**, i18n **6 passed**.
- Final focused extraction/chain/recovery suite: **178 passed, 1 paid-model test skipped**.
  Includes malformed local-alias repair, partial salvage, durable replay, stored cycles,
  spatial coverage and recovery using a subsequently supplied base image.
- `bun run build`: **6/6 workspace tasks successful**, including API and web type checks.
  The final backend-only alias repair was separately bundled and type-checked.
- Browser coverage: 69 distinct episode/runtime cases. Initial run passed 65; two assertions
  were corrected and two cases were interrupted by development-server hot reload during
  compilation. All four passed targeted reruns. The final runtime/catalog suite passed all **8 tests**
  after compilation stopped. Desktop/mobile screenshots were visually inspected and tests
  measured typography, icons and horizontal overflow.
- Local screenshots: `temp/asset-ui-verification/asset-catalog-desktop.png`,
  `asset-references-desktop.png`, `asset-references-mobile.png`.
- `git diff --check` passed. No canary writes, deployment, or paid model calls were performed.
  Success-rate improvements for actual ordinary models still require a live comparison.

## Follow-up: reusable scene compositions and card browsing

- Keep `population` as story presence. The compact model protocol optionally declares
  `imagePopulation` for a state's main image, with a source excerpt and exact character
  states. Explicit named subjects make that main reference a composition; omitted image
  population keeps the spatial default. Anonymous crowds and explicit empty scenes remain
  supported. No empty base or outfit/location combinations are invented by the adapter.
- A required composition uses the existing main-reference key, so episode usage, readiness,
  gap filling and image target selection include it without a duplicate optional view.
  Existing hand-edited reference metadata remains intact when only the prompt changes.
- Main-image subjects participate in alias/base-state normalization, capacity checks and
  local repair propagation. Story presence is validated separately from executable image
  dependencies. The existing asset groups and cross-group scheduler remain in use.
- Browse assets as image cards. Opening a card uses a bounded detail dialog while preserving
  the catalog and its scroll position. State images appear before optional generation
  reference details. Explicit Cards/Canvas selection replaces the inverted graph button.
- One asset conversation (2026-10-13): the 剧本抽取／手动整理 toggle is removed. Every message
  is already classified (`routeAssetRequest`) into discuss / extract / revise / plan images, so
  the toggle only changed the default chain and hid the other half of the transcript. The
  section transcript shows both `assets.extract` and `assets.curation` turns.
- The catalog has one toolbar (scope, type, search, create); a card is a single target that
  opens the detail, with state/image counts and "not in this episode" in its meta line.
- A failed plan item can be retried on its own from the plan card (`fill_gaps` with the
  variant id, or the shot id for video plans); the header carries "retry failed (N)".
- Story presence never becomes an image input (2026-10-13 fix). `assetImageDependencySubjects`
  reads only the reference's own population; `assetReferencePopulation` keeps empty/crowd facts
  but drops named story presence unless the reference declares it. Before this, a scene state
  without a stored main reference (older extractions, curated or hand-made states) fell back to
  its story population and connected every present character. Validation edges, cycle and
  capacity checks, uploads and image confirmations follow the same rule. Existing spatial images
  keep matching (the requirement only loosens). Historical plans whose compositions were implied
  by story presence now recompile as plain scene images; declare a composition to restore one.
- Each assets reply names the operation it was routed to (盘点、问答、抽取资产、修改资产、
  规划参考图、重做参考图、需要确认) from the `assets.intent.route` step.
- Assets stage layout (2026-10-13, replaces the Cards/Canvas switch): the library is a floating
  panel beside the canvas (StageSplit lead, 28%), opened by the 资产库 button like the shot list.
  A card opens its detail in the same panel, so an image generated from it appears as a node on
  the visible canvas. Two image cards per row; back returns focus to the card.
- What a generation uses is written next to its button instead of a separate "生成所用参考"
  block: 「基于：X 的图」 for the parent state or the state's own main image, 「会先用到：…」 for
  characters of an explicit composition, and 「X 还没有图，生成时会先补上」 when one is missing.
  Nothing is shown when the image depends on nothing (`assetReferenceDependencies`).
- Intent: the classifier decides by the result each operation produces, writes a rationale
  first, sees each attachment's ordinal, and records which attachment depicts which identity or
  state (`requirements[].uploads`). Executing chains receive each attachment labelled
  「[附件 n｜upload_n]」; `bind_image` accepts a `stateKey`; an extraction that was also told
  "this picture is X" binds it when X resolves, and reports it otherwise.

## Superseded (2026-10-14): named-person compositions moved to shot keyframes

The `imagePopulation` main-image composition above is removed. Asset images show only their own
asset (scene images: space plus anonymous crowd), `assetImageDependencySubjects` is gone, and a
person placed in a space is a shot keyframe decided by the production model at video compile
time. See [shot-keyframes.md](./shot-keyframes.md).
