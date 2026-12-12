# Agent Prompt Layering

## Status

Date: 2026-09-10

This document is the authoring reference for Mina's agent prompts. It defines which
layer owns which decision, what the editable layer may and may not say, and how to
write it for each chain.

The prompt modules themselves live in `apps/api/src/modules/agent/chains/prompt-pack/`
as markdown, one file per chain and locale. That directory's README covers the file
format and the compile step; this document covers what to put in the files.

Platform defaults are visible only to administrators and are read-only in the
application. Accounts edit and activate personal packages; inactive accounts use
the platform defaults. See [package and process permissions](prompt-package-privacy.md).

## 1. Four layers, three owners

A chain run passes through four layers. Only one of them is editable.

```text
┌─ layer 1 ─ system protocol ──────────────── code, chains/*/prompt.ts
│  Chain role, reference grammar, manifest format, output language.
│  Hard boundary. The model cannot argue with it.
│
├─ layer 2 ─ pluggable modules ────────────── markdown, chains/prompt-pack/
│  Domain judgment, working method, quality bars, failure fallbacks.
│  Editable: recompile platform source, or edit a personal package in Agent settings.
│
├─ layer 3 ─ output protocol ──────────────── code, chains/*/prompt.ts
│  Envelope shape, required fields, forbidden fields.
│  Hard format. The parser enforces it and repairs violations.
│
└─ layer 4 ─ compiler ─────────────────────── code, agent/compiler/
   Runs after the model. Style injection, reference resolution, slot
   packing, token rendering, mode selection, capability fallback.
   Out of reach of every prompt layer.
```

`assemblePrompt` concatenates layers 1-3 into the system message. Layer 4 rewrites
the model's output. Visual authors receive the exact corresponding image or video
style as run context before generation and repair, so they can write compatible
shot details before the compiler appends the bound style.

### What each layer decides

| Decision | Owner |
|---|---|
| Chain role and reference grammar | layer 1 |
| Available-assets manifest format | layer 1 |
| Output language of the creative payload | layer 1 |
| How to shoot it: framing, camera, blocking, eyeline, beats, dialogue budget, sound | **layer 2** |
| Envelope shape, `duration`, forbidden `aspect` | layer 3 |
| Video body block order and whole-second shot ranges | layer 3 |
| Aspect ratio | Agent settings |
| Model, resolution, default duration | generation profile |
| Plan mode (`reference_images` / `first_frame` / `text_to_video`) | layer 4 |
| Visual style appended to every prompt | layer 4 |
| Which image fills which reference slot, and its `image1` token | layer 4 |

The practical split: **layer 2 owns "how to shoot it". Everything about "what it is shot
with, at what spec, and what look is stamped on it" belongs to code.**

### Why layer 2 cannot reach layers 1, 3, and 4

A module that restates the output protocol competes with the real one. When they
disagree the parser wins, the model gets confused, and repair passes burn tokens. A
module that describes a JSON shape the chain does not emit produces output the parser
rejects. A module that invents a competing visual style can conflict with the scope's
style, which `applyStyleToPrompt` appends at compile time. Appending text does not
resolve semantic contradictions: layer 2 should apply the supplied style to concrete
visuals and remove conflicts introduced by its own additions.

So the rule is not stylistic. Writing into another layer's territory produces text that
is ignored, overridden, or actively harmful.

### Layer 1 and 3 keep only what the program needs

Layers 1 and 3 reach every package, whoever wrote it, so they hold only what the program
depends on or what the model cannot know otherwise:

- the chain's role, what its output feeds, and the output language;
- grammar and formats that code parses or resolves: `@ref`, manifests, envelopes, ids,
  durations, block labels and their order, whole-second ranges, dialogue line format;
- runtime facts: aspect ratio from Agent settings, which assets a chain can see;
- integrity of the person's material: source text, dialogue and order are not deleted or
  rewritten unless asked;
- the product boundary that pictures carry no subtitles or watermarks.

How to shoot, write or perform — staging, axis and eyeline, performance, depth of field,
dialogue budgets, sentence budgets, when to add music — is layer 2, in the default package,
where a person or package author can change it. (2026-11-30: the reading conventions and
the narrative staging rules moved out of code into the default package for this reason;
see `agent-plaza/29-shot-geometry-facts.md`.)

## 2. What belongs in layer 2

A module may state:

- **Judgment** — how to decide between two valid options.
- **Working method** — the order to do things in, what to establish before what.
- **Quality bars** — what "done" looks like, what to check before returning.
- **Failure fallbacks** — what to do when information is missing, instead of inventing.
- **Vocabulary constraints** — permitted terms, forbidden terms, and the reason.

A module must not state:

- JSON shapes, field names, or schema rules.
- The envelope format, or which fields the output must or must not carry.
- The reference grammar (`@char_x` syntax and its rules).
- Visual style intended to reach the generated media.
- Model names, providers, resolutions, aspect ratios.

### Writing style that works

Prefer a scoped rule with a supported reason. For example, default Seedance 2.0
action descriptions to ordered events because precise sub-shot timestamps are not
reliable; Seedance 2.5 can use continuous time intervals when useful. Do not turn
model-specific advice into universal bans on speed, depth of field, or camera terms.

Prefer computable limits over adjectives. "Keep dialogue short" is unenforceable.
`A shot's dialogue budget is roughly (shot seconds − 1.5) × 4.5 characters` is checkable
by the model as it writes.

Prefer a contrast pair over a prohibition for anything the model gets wrong by default.
The eyeline rules pair every forbidden phrase with its replacement, because the failure
mode is not "the model disobeys" but "the model does not know what else to write".

Keep a module to one concern. Modules are the unit a user enables, disables, and edits;
a module that mixes camera vocabulary with dialogue budgeting cannot be turned off
without losing both.

## 3. Per-chain authoring guide

Nine chains, grouped by what their layer 2 has to carry.

### `conversation.general` — plain chat

Owns: answering discipline and chain navigation.

Write here: how direct to be, what counts as an answer, when to point the user at a
specific chain. The chain-navigation module is the only place that explains Mina's
pipeline to the user, including the rule that an existing script still goes through the
screenplay chain once for normalization.

Do not write: anything about creative output format. This chain returns plain markdown
and produces no plan.

### `writing.novel` — narrative

Owns: prose discipline and downstream translatability.

Write here: what every paragraph must move, how to render interiority, how to treat a
duration the user gives ("one minute per episode" is pacing guidance for later stages,
not a word-count instruction here), and what the screenplay stage will need — stable
naming, causal clarity, quotable dialogue, prop state arcs.

Do not write: screenplay formatting, shot language, or `@ref` tokens. Layer 1 already
forbids refs in prose here.

### `writing.screenplay` — screenplay

Owns: filmability, dialogue capacity, naming consistency, and the normalization mode.

Write here: how to convert explanation into performable action, how to split
high-intensity events, the speech-rate table, and the rule that main characters,
locations, and recurring props keep one name throughout. That naming rule is the
cheapest defence in the whole pipeline: asset extraction turns those names into assets,
and the storyboard and video chains reach them through `@ref`. A rename downstream
becomes two assets, two reference sheets, and identity drift.

Also write the normalization mode: when the user supplies a finished script, this chain
aligns structure and naming without rewriting the story.

Do not write: shot numbers, camera moves per shot, or generation parameters. Camera
*awareness* belongs here — which moment needs to be seen close, where the eyeline
points — but not a shot list.

### `writing.storyboard` — storyboard

The heaviest layer 2 in the system, because everything the video chains need must be
decided here or guessed there.

Write here:

- The required elements per shot: blocking, action, eyeline, framing plus one camera
  move, lighting, visible signals, sound, handoff.
- Camera and framing vocabulary, with the forbidden terms and their replacements.
- The character blocking / orientation / eyeline rules.
- The dialogue budget formula.
- The normalization mode for user-supplied storyboards.
- Asset reference discipline, including the rule that **every shot attaches a scene ref
  explicitly** even when the prose only implies the location. The video chains build
  their manifest by matching asset names against the shot text; an unnamed scene is a
  scene the video model cannot reference.

Do not write: the `#shot N` / `duration:` envelope. Layer 3 owns it.

### `assets.curation` — asset library edits

Owns: merge-versus-create judgment and user binding semantics.

Write here: when a mention is the same identity (different age, wardrobe, damage, or
form is still one asset), which objects are wardrobe versus props, and the rule that an
explicit user binding wins over model judgment.

Do not write: the operations JSON. Layer 3 owns it.

### `assets.extract` — extraction plus per-asset image prompts

Special case: **the same modules are assembled into two prompt surfaces** — the
extraction call and the per-asset image-prompt call. A module that applies to only one
surface must say so in its first line.

Write here: extraction conservatism, identity merging, the coverage audit, how to make
descriptions generatable (invariants versus state, no default beautification, explicit
absences), and for the image surface, anchor-image rules and variant restraint.

Do not write: the extraction delta JSON or the image-prompt JSON. Layer 3 owns both.

### `style.bind` — project style

Owns: how to distil a style and how to split it between image and video.

Write here: how to read style out of a reference image without importing its subject,
how many anchors to keep, image-versus-video division of labour, and what belongs in
the long-lived negative prompt.

Note the inversion: this chain's *output* becomes layer 4's style injection for every
other chain. So style vocabulary written here does reach generated media — it is the one
place where a prompt decides a look, and it does so by producing data, not by
instructing a model.

### `production.single_shot` and `production.storyboard_to_video` — video prompts

Own: prompt body structure, blocking rules, dialogue budget, reference discipline.

Write here:

- What goes in each block of the body. The block order itself — an opening line, then
  references, face, performance, wardrobe, scene, opening state, timed shots joined by
  hard cuts, music, camera and light, limits; which blocks are required and the sentence
  budget per block — belongs to the output protocol
  (`chains/production/shared/video-body-protocol.ts`), because the body reaches the video
  model verbatim and every generation unit is independent. Shot ranges are whole
  seconds, at least 2 seconds each.
- Default to one primary camera move per shot; keep existing cuts and action order.
- Sound: the video model renders dialogue, effects and music together. Dialogue,
  ambience and action sounds are always written; background music only when the
  source, user or project style grounds it. Subtitles and watermarks are always excluded.
- Look stays neutral: depth of field, brightness, camera movement and texture follow
  the scene and the project style, not a house aesthetic.
- References: every image reaches the model as a simultaneous reference (the compiler
  uses reference mode whenever a shot has images; first-frame mode is only a capability
  fallback). Only `@keyframe` fixes the opening composition.
- The blocking / orientation / eyeline rules, repeated from the storyboard chain because
  these chains also receive hand-written storyboards that never passed through it.
- The dialogue budget, and for `storyboard_to_video`, the rule that source dialogue is
  never silently edited when it does not fit.
- Reference discipline: explicit primary evidence and a concise set within the runtime reference budget, plus the
  exact ref-writing form (`name@ref`, no brackets of your own).

Difference between the two: `single_shot` consumes only the current message's uploads
and has no asset library, so its reference module talks about upload responsibilities.
Both inherit a bound scope style without granting single-shot access to project
assets. `storyboard_to_video` has the manifest and fans out across shots, so its reference
module talks about cross-shot consistency and handoffs.

Do not write: `plan:` semantics for `storyboard_to_video` — that chain does not accept
`plan`, and the compiler derives the mode.

## 4. The asset manifest contract

Layer 2 for the video chains depends on how the manifest is built, so the rule is worth
stating once.

`filterRelevantStoryAssets` narrows the project's assets to a per-shot manifest by plain
substring matching on asset name, ref key, image ref, and voice ref. Two properties
follow:

1. **A dropped asset is unrecoverable.** Layer 1 forbids inventing ref keys, so an asset
   missing from the manifest is one the model cannot reference at all. The shot loses
   its reference image, and no later stage can put it back.
2. **Matching misses indirect references.** A shot that says "behind the desk" never
   names the tent it stands in, so the scene asset does not match.

Because of (1) and (2), a scope that fits the manifest budget ships whole — the filter
can only lose assets, never improve accuracy, and a 24-asset manifest costs roughly two
thousand characters against a system prompt that is already twice that. Recall only runs
above the budget, and mentioned assets are ordered first so truncation cannot drop a hit.

The prompt-side half of the contract is the storyboard chain's rule that every shot
attaches its scene ref explicitly. Together they mean: below the budget nothing is lost,
and above it the assets the text named are the ones that survive.

## 5. Editing checklist

Before committing a layer 2 change:

- Does it state judgment, method, quality, fallback, or vocabulary — and nothing that
  belongs to layers 1, 3, or 4?
- Does every rule carry the reason it exists?
- Are limits computable rather than adjectival?
- Does every prohibition name the replacement?
- Is the module about one concern, so a user can disable it without collateral loss?
- Are the English and Simplified Chinese files both updated? The loader checks that each
  chain has a non-empty file per locale; it cannot check that they agree.
- Did `prompt-pack:compile` run? It runs from `dev`, `build`, `typecheck`, `test`, and
  `db:seed:prompt-pack`, so this only matters mid-session.
