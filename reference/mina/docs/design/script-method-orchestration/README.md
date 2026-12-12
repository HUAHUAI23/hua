# Script Method Orchestration

Status: implemented 2026-11-08. Canary upgrade pending (see [Upgrade](#upgrade)).

This document describes how a script method ("方法包") is edited and how its
stages, steps and modules reach the model at run time. It replaces the earlier
module metadata (kind, purpose, reading focus, creative boundaries, per-module
model tier) that never reached the model or duplicated platform rules.

## What an author configures

| Level | Fields | Reaches the model |
| --- | --- | --- |
| Stage | Title, stage guidance (`instruction`), opening message, episode advance | Stage guidance, under `# Stage guidance` |
| Step | Title, step guidance, references (`context`), modules (`modules` fixed, `mayActivate` on demand), completion (`checkpoint`), model (`modelTier`, optional) | Title and guidance; references as material; modules as methods |
| Module | Name, instructions (`body`), activation conditions (`activateWhen`) | Name and instructions; conditions only to the router |

- The stage result has one deliverable and its title is the last step's title
  (`normalizeScriptStage`). There is no separate result-name field.
- A step writes with its own model tier; absent means the default model. The
  old rule (the highest tier among the step's modules) is gone.
- Platform rules (each step owns its text, references are read only, only the
  last step synthesizes, method references are guidance) live once in the
  platform protocols. They are no longer copied into stage guidance, step
  guidance or every built-in module.

## System message order

`scriptSystemPromptSections` assembles the system message so that the parts a
whole stage shares come first and stay cacheable:

1. Platform system protocol
2. Platform output protocol
3. `# Stage guidance`
4. `# Methods` — fixed modules, each as `## <module name>`
5. `# Current step: <title>` — step guidance, then the platform step rule
6. `# Methods loaded for this run` — on-demand modules the router loaded for this call
7. Output-language protocol

The user message carries `execution` (stage, step, title), the bound output,
`upstream` (initial material when selected), `readSections` (references, full
text), `currentSections` (this step's current text), `userNotes` (this turn's
request), `priorNotes` (earlier requests, see below) and `creativeNotes`.

## On-demand modules

When a step has on-demand modules, each run first makes one router call on the
fast model (`engine/module-router.ts`):

- Input: each candidate's key, name and activation conditions (never the
  instructions), the step title and guidance, the current and earlier
  requests, creative notes, and the step's material — initial material,
  references and current text — within a character budget
  (`runtimeTuning.screenwriting.routerReferenceChars`, default 12,000). Over
  the budget every piece is cut to an equal share from its start and states
  its real length. The written draft always reads full text.
- Episode batches make one router call and get one verdict per candidate and
  episode; each episode's call loads only its own modules.
- Output: `{ key, activate, reason, episodeNumber? }` per candidate, stored on
  the step run (`script_step_runs.routing`) and the generation round.
- A verdict is reused when the router input fingerprint matches an earlier
  completed run of the same step in the same stage run.
- A failed or timed-out router leaves the step on its fixed modules; the run
  records `status: failed` and the work process says so.
- A step whose on-demand module has no conditions, or whose reference no
  longer exists, cannot run (`SCRIPT_PLAYBOOK_NOT_READY`). Saving is never
  blocked by these readiness issues; only structural errors block a save.

## Earlier requests and creative notes

- `priorNotes`: the author's requests to the same step (same episode for
  episodic stages), oldest first, only those on the version line the current
  text grew from (checkpoint ancestry), only requests that drove a generation
  (`inputScope.generated`), never repeating the current request. Budget
  6,000 characters: the first and the latest requests stay, the omission is marked.
- `creativeNotes`: script-level standing requests (`scripts.creative_notes`),
  read by every step of every stage.
- Writing, routing and the author reply all receive both.

## Editor behaviour

- Adding a stage asks for its title and guidance only; its one step is named
  after the template's result (or the stage title), and that name is the stage
  result's name.
- The stage-arrangement dialog saves the same way and closes with "Done" once
  nothing is pending; there is no save button anywhere in the method editor.
- The method editor autosaves (`use-playbook-autosave.ts`): one second after
  the last edit, immediately when switching stage, module or view, one save at
  a time, each answered with the method revision. A save from a stale revision
  is refused (`SCRIPT_PLAYBOOK_VERSION_CONFLICT`) and the editor reloads.
  Structural edits can be undone with ⌘Z / Ctrl+Z.
- Modules are attached only in steps; the module page edits a module itself
  and lists where it is used. The library is its own view, filterable by use.
- Editor reads return module summaries; instructions are read one module at a
  time (application egress, see `docs/development-standards.md` rule 18).
- Copying a method copies only the modules its steps use. Built-in reference
  modules are imported on demand as copies the method then owns.
- "Preview prompt" assembles a step's system message from the saved method
  without calling a model.

## Run behaviour

- A step set to continue automatically is adopted when complete, and the
  server runs the next step (`continueAutomatically`). The chain stops at a
  step that waits for the author, a failure, the end of the stage, or when the
  author stops it (`POST /scripts/:id/stages/:stage/auto-continue/stop`).
  `script_stage_runs.auto_continue` marks a running chain for every replica.
- A stage begins with the bound method's current snapshot. Before each later
  model run, it silently follows edits to that same method when its active step
  still maps to the edited workflow. Incompatible workflow edits leave the
  stage on its last compatible snapshot; no prompt-update UI is shown.
- Work processes, step runs and replies show module names. A hidden market
  method shows only how many modules it used.

## Upgrade

`bun run db:upgrade:method-orchestration` (`src/db/upgrade-method-orchestration.ts`), in two steps:

1. `--prepare`, **before** the new image starts: adds `scripts.creative_notes`,
   `scripts.follow_latest_method`, `script_step_runs.module_names`,
   `script_step_runs.routing` and `script_stage_runs.auto_continue`, and makes the
   legacy `kind` / `purpose` module columns optional. Both images run on the result.
2. `--finalize`, **after** the new image serves: reports by default; with `--apply`
   it soft-deletes built-in modules no step of their account method uses and drops
   `kind`, `purpose`, `reads`, `redlines`, `model_tier`.

Both steps are repeatable and run in one transaction each. Pinned snapshots and
stored methods with the old module fields need no conversion; the extra fields are
ignored. A step that uses an on-demand module without activation conditions does not
run on the new image until the author adds conditions; count them before switching.
