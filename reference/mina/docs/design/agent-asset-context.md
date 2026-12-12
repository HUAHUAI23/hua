# Agent Asset Context Selection

## Status

Date: 2026-08-25

Implementation status: landed on 2026-08-25. Defines how story assets reach an agent chain's prompt, how the
per-shot manifest stays bounded as a project's asset library grows into the hundreds or
thousands, and how the storyboard and video chains stay aligned on the same assets
regardless of the order the user works in.

## 1. Problem

The defects below are the ones this work removed; they are kept because they explain
every constraint the design carries.

A project or canvas holds one episode, so its asset library grows to several hundred
assets and eventually into the thousands. Three defects follow from the current design.

**Unbounded manifests.** `buildChainContext` loads the whole scope with
`listAssets` (no pagination) and builds `context.manifestText` from every asset.
`assets.extract` and `assets.curation` feed that string straight into a prompt. At 3,000
assets that is roughly 280,000 characters in one call — a hard failure, not a degradation.

**Hydration coupled to matching.** The first fix capped the read at 1,000 assets, which
bounded the prompt but made matching depend on it: an asset outside the cap is one an
extraction chain cannot see, and therefore one it re-creates. The cap existed because a
hydrated asset carries descriptions, image profiles, and media ids — about eight times
the bytes of what matching actually reads.

**Lossy recall in the video chain.** `production.storyboard_to_video` narrows to 24
assets per shot by plain substring matching. A dropped asset is unrecoverable, because
chains forbid inventing ref keys: an asset missing from the manifest is one the model
cannot reference at all, and the shot silently loses its reference image. Measured on a
500-asset library, a shot that says "behind the desk" loses the tent scene it is set in
(ranked 337/500, truncated away), gains three false positives from short names, and
fills 17 of its 24 slots with unrelated extras.

**No binding until the last step.** `writing.storyboard` has `storyAssets: false`. It is
taught the reference grammar and permitted to emit `@ref`, but is given no manifest, so
it cannot legally emit any. Alignment between a storyboard and the asset library
therefore rests entirely on names coinciding, resolved by substring matching at the video
step. The coincidence holds only because asset extraction preserves source-text spelling
and the screenplay chain enforces naming consistency — an implicit chain that breaks
whenever a storyboard and its assets come from different sources.

## 2. Design decisions

**The manifest budget is a user setting, not a model-derived value.** Reference-image
capacity varies by model (Seedance 2.0 accepts 9, 2.5 accepts 50), but deriving the
manifest budget from the active model couples prompt size to a provider detail and
changes behaviour under the user when they switch models. A single explicit setting,
`assetContextLimit`, defaults to 9 and is configurable in Agent settings.

**Matching reads a projection, rendering reads hydrated assets.** Matching, duplicate
detection, and index rendering need type, ref key, name, and the image and voice ref
keys — nothing else. That projection is roughly an eighth of a hydrated asset, so the
whole scope can be summarized at any size while hydration stays proportional to what a
run renders. `buildChainContext` therefore loads summaries without a cap and exposes
`hydrateAssets` for the handful of assets a run actually renders.

Measured: 3,000 assets is 430 KB of summaries against 3.37 MB hydrated, and a twelve-shot
run hydrates 25 assets whether the library holds 1,000, 3,000, or 10,000.

**Two manifest modes.** Production chains need asset *descriptions*, because the text
flows into generation prompts; they take a small, precise set. Asset and storyboard
chains need *breadth* — they must know what exists in order to avoid creating duplicates,
or to know which ref keys they may attach — but not the descriptions. They take a compact
index of ref key, type, and name.

| Chain | Mode | Budget | Rationale |
|---|---|---|---|
| `writing.storyboard` | index | `ASSET_INDEX_LIMIT` | Needs to know which ref keys it may attach |
| `assets.extract` | index | `ASSET_INDEX_LIMIT` | Needs breadth to decide merge versus create |
| `assets.curation` | index | `ASSET_INDEX_LIMIT` | Same |
| `production.storyboard_to_video` | full | `assetContextLimit` (9) | Descriptions reach the generation prompt |
| `production.single_shot` | none | — | Consumes only the current message's uploads |

A 9-asset full manifest costs about 800 characters; a 1,000-entry index about 28,000.

**The index budget bounds what reaches the model, not what is matched.** Matching runs
over every summary, so a literal mention can never be ranked out however large the
library is — which is what stops an extraction chain re-creating an asset it already
has. On a ref-key collision `uniqueAssetRefKey` suffixes rather than rejects, so a
duplicate would land silently and cost two reference sheets, identity drift across
shots, and manual cleanup. With matching guaranteed, the budget only decides how much of
the unmatched tail is worth spending attention on, and 400 entries is about 8,700
characters at any library size.

**Selection happens where the information is richest.** The storyboard chain is already
one LLM call, it holds the screenplay and the conversation, and it is deciding what each
shot depicts. Letting it see the asset index and attach `@ref` while it writes is asset
selection by an LLM at zero additional cost, at the moment with the most context. A
dedicated selection call is a fallback for cases this cannot reach, not the main path.

## 3. Three lines of defence

```text
1. Attach refs while writing        writing.storyboard sees the asset index
   zero extra calls, richest context   → an attached ref is exact and survives renames
        │ when no ref could be attached
2. Deterministic parse and recall   extractReferences reads explicit refs
   zero cost                           run-level pool + same-source name matching
        │ when both come up short
3. LLM semantic recall              gated on the library exceeding the budget and
   one call per run                    the deterministic pool falling short of it
```

All three feed one ranking, and the order is the point: an explicit ref outranks a name
match, a name match outranks carry-over, and every literal signal outranks judgment.
Recall never displaces evidence — it only replaces filler taken in library order.

Design invariant: **every step either leaves a stable identifier behind, or guarantees
that names share a source.** Only when both fail does an LLM get involved.

### Why the deterministic layer covers most orders

Asset extraction's system protocol requires names to keep the source text's spelling, so
an asset's name is literally drawn from the text it was extracted from. A storyboard and
the assets extracted from it therefore match by construction. The failure case is narrow
and specific: a storyboard and an asset library that come from *different* sources.

| Order | Carried by | Alignment | Needs layer 3 |
|---|---|---|---|
| Screenplay → extract → storyboard → video | refs attached at the storyboard step | strongest, survives renames | no |
| Storyboard → extract → video | names share a source | strong, breaks on rename | no |
| Pasted storyboard → extract → video | names share a source | strong | no |
| Image-bound assets first, then writing | naming chain broken at the start | weak | yes |
| Rename assets after the storyboard exists | ref stability | strong with refs, broken without | depends |
| Novel → extract → storyboard → video | refs attached at the storyboard step | strong | no |
| Multi-episode library plus a pasted storyboard | partially shared source | weak | yes |

Two of seven orders need semantic recall; the rest are covered deterministically. No
order is unworkable — the weakest still produces video, just without identity anchors,
and one extraction pass plus one storyboard iteration upgrades it, because the storyboard
chain will attach refs on its next run.

## 4. The selection choke point

All asset context flows through one function. Nothing else may build a manifest.

```text
selectAssetContext({ assets, carryOverRefKeys, focusText, limit, locale, mode, poolText, uploads })
  rank 0  explicit refs   extractReferences(focusText), resolved through image and voice
                          refs too — the window widens rather than dropping one
  rank 1  focus mentions  refKey / name / image ref / voice ref, with a short-name guard
  rank 2  carry-over      assets the previous shot selected — decisive for pronoun shots
  rank 3  pool mentions   the same matching against poolText, the whole run's text
  rank 4  remainder       library order
  then    truncate to max(limit, explicit count)

selectShotAssetContexts({ assets, limit, locale, shotTexts, uploads })
  runs the above once per shot, in order, wiring each shot's selection into the
  next shot's carry-over and every shot's poolText
```

The priority ladder matters most at a 9-asset budget. A shot whose text is "she turns and
walks to the door" matches nothing by name, so its slots fill from carry-over: the
character named in an earlier shot is still present, and the downstream model — which
holds the previous, current, and next shot — resolves the pronoun itself. **Selection is
responsible for recall, not for resolution.** Resolution belongs to the model that is
writing the shot and holds the narrative context.

The short-name guard exists because Chinese has no word boundaries: an asset named 箭
matches 断箭, 图 matches 江防图, 帐 matches 军帐. Only single-character names are
ref-key-only. Two characters is the floor rather than a stricter guard, because ordinary
Chinese names are two characters (周瑜, 鲁肃, 断箭) and excluding them would disable name
matching almost everywhere.

### Run-level pooling

`production.storyboard_to_video` fans out one call per shot. The pool is computed once
against the whole storyboard, before the fan-out, and each shot selects from the pool
rather than from the full library. A scene named in the establishing shot stays available
to every later shot that only refers to it indirectly — which is the normal shape of a
storyboard, and the reason this recovers most indirect references for free.

## 5. Settings

`assetContextLimit` joins `AgentDefaultContextSettingsSchema`, alongside the existing
history and compression settings, and is surfaced in the existing Agent settings context
section.

```ts
assetContextLimit: z.number().int().min(1).max(50).default(9)
```

The maximum is 50 because that is the largest reference capacity any current video model
offers; a budget above it can never be bound. The default is 9 to match Seedance 2.0.
Users on a higher-capacity model raise it themselves.

The setting governs the full-manifest budget for production chains. The index budget for
asset and storyboard chains is a constant, because those chains need breadth rather than
a tuned prompt size.

## 6. Work plan

### Batch 1 — bound every manifest (landed)

The hard guarantee, and the only batch that fixed a live failure.

- Add `selectAssetContext` with both modes and the priority ladder.
- Route `assets.extract` and `assets.curation` off `context.manifestText` and onto an
  index-mode selection. Delete `manifestText` from `ChainContext` so nothing can
  reintroduce an unbounded manifest.
- Split reading in two: `listAssetSummaries` projects the whole scope for matching, and
  `hydrateAssets` loads descriptions and media only for a selected set. `ChainContext`
  carries summaries and exposes hydration, so no chain can hydrate a whole scope.

Landed as `core/context/select-asset-context.ts`, with `ChainContext.manifestText`
removed so the unbounded string no longer exists to reach for. The choke point is
enforced structurally: `scripts/check-api-boundaries.ts` fails any file under
`modules/agent/chains/` that imports `buildAssetManifest` or `buildAssetIndex`.
Matching reads `listAssetSummaries`, which has no cap; hydration goes through
`hydrateAssets` for a known id set and preserves the caller's ranking. The complete-scope
board listing keeps `listAssets` and its existing ordering. The scope listing index now
covers `ref_key` so the projection is served without touching the row heap.

### Batch 2 — attach refs at the storyboard step (landed)

- `writing.storyboard` gains `storyAssets: true` and an index-mode injection.
- Its system protocol gains the asset-index format documentation, matching how the
  manifest format is documented for the chains that receive one.
- Rewrite the prompt-pack rule that currently instructs every shot to attach a scene ref.
  It was authored against a chain that cannot see assets and is unexecutable as written;
  with the index present it becomes executable and should say so precisely.

Landed: `writing.storyboard` declares `storyAssets: true`, injects an index-mode
selection as a leading user message, and its system protocol now documents the index
format next to the reference grammar it already carried. The prompt-pack rule was
rewritten to point at the index and to forbid inventing a scene that is not in it.

### Batch 3 — deterministic recall in the video chain (landed)

- `extractReferences` first: explicit refs enter unconditionally and are exempt from
  truncation.
- Run-level pool computed once before the fan-out.
- Short-name guard.
- Carry-over ordering from the previous shot.
- `maxAssets` sourced from `assetContextLimit` rather than the hardcoded 24.

Landed as `selectShotAssetContexts`, computed once before the fan-out so concurrent
shots do not have to observe each other. The compile step now receives the shot's own
selection rather than re-scanning the library, so a ref the model invents surfaces as a
blocked ref instead of being silently rescued.

One correction from implementation: the short-name guard floors at two characters, not
three. Ordinary Chinese names are two characters (周瑜, 鲁肃, 断箭), so a three-character
floor disables name matching almost everywhere; only single-character names are
ref-key-only.

### Batch 4 — settings (landed)

Landed: `assetContextLimit` sits in `AgentDefaultContextSettingsSchema` beside the
history and compression settings, defaulting to `DEFAULT_ASSET_CONTEXT_LIMIT` (9) and
capped at `MAX_ASSET_CONTEXT_LIMIT` (50). The video chain resolves it through
`AgentContextSettingsService`; the Agent settings context section exposes it.

### Batch 5 — LLM semantic recall (landed)

Landed as `core/context/semantic-asset-recall.ts`. Deterministic matching covers a
storyboard whose vocabulary shares a source with the asset library, which is what the
Mina pipeline produces; it cannot cover an alias used throughout, a synonym, or a
location the prose never names. Those need judgment.

- One call per run, over the compact index plus the whole storyboard, through
  `runProtocolCompletion` so it is traced and billed like every other chain call.
- `shouldRunSemanticRecall` gates it on the two conditions that make it able to change
  the outcome: the library must exceed the budget for truncation to happen at all, and
  the deterministic pool must fall short of it, because a pool that already fills every
  slot leaves nothing to improve.
- The result enters selection at its own rank, below every literal signal and above
  library order. It never displaces evidence; it replaces arbitrary filler.
- Ref keys not present in the library are dropped rather than reported, and a failed
  pass returns nothing, so recall can only improve the ladder, never break it.
- Cached by a key over account, locale, library ref keys, and storyboard text, so a
  rerun selects the same assets and cross-shot identity does not shift. The cache is
  process-local: it stabilizes reruns within a process and saves cost elsewhere, not a
  correctness guarantee.

Batch 2 removes most of batch 5's reason to fire: the hardest judgment — which scene an
indirect reference means — moves to the storyboard step, where refs get attached
directly. The gate reflects that, so a project working through the Mina pipeline
end-to-end will rarely trigger a recall pass at all.

### Batch 6 — reference budget (landed)

The compiler truncates references past the model's binding capacity in the order they
appear in the prose, which drops whichever ref was written last rather than whichever
matters least. `core/context/reference-budget.ts` states the run's image, audio, and
video capacity beside the manifest, so the budget becomes a constraint the model can
spend deliberately — keeping the identity anchors for a six-character shot and letting
an incidental prop go.

The split follows the layering: the numbers are runtime facts about the configured
model and are injected as context, while how to spend a budget that cannot cover the
shot is creative judgment and lives in the production chains' prompt modules, which
rank identity anchors above the main scene, above plot-bearing props.

This is distinct from `assetContextLimit`. That setting governs how many assets the
model *sees*; the budget describes how many it can *bind*.

## 7. What this does not change

- The compiler still owns reference resolution, slot packing, capability truncation, and
  style injection. Manifest size never determines reference-slot count; only the refs the
  model writes into its prose do.
- `production.single_shot` keeps no asset library access.
- The reference grammar still forbids inventing ref keys. Everything here is about what
  the model can see, never about relaxing what it may write.

## 8. Risks

**Above roughly ten thousand assets the summary projection itself grows.** At 10,000 it
is about 1.4 MB per run and selection takes a few hundred milliseconds — workable but no
longer free. The next lever is narrowing the scope rather than widening the projection:
one episode's assets do not belong in the same scope as another's.

**A 9-asset budget is tight for crowd shots.** A shot with four characters, a scene, and
two props uses seven of nine. The priority ladder keeps explicit refs and name matches
ahead of filler, so the assets that lose their slot are the least evidenced ones, and the
setting exists for users who need more.

**Index mode drops descriptions from the extraction prompt.** `assets.extract` currently
sees full descriptions and uses them to decide whether a mention is an existing asset.
Names, types, and ref keys should be sufficient for that judgment, but this is the change
most likely to need tuning; if merge accuracy drops, the index can carry a truncated
description.

**Batch 2 adds context to a chain that had none.** The storyboard chain is a single
non-fanned call, so the index is paid once per storyboard rather than once per shot.
