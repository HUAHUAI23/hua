# 03 — Backend Architecture

Follows the established API layering (`route -> service -> repository
-> data source`) and the tasks-module precedent of small internal files
grouped by responsibility under one feature module.

## 1. Module map

Two new modules plus surgical changes to `chat`:

```text
apps/api/src/modules/story-assets/
  story-assets.routes.ts          # CRUD + image/voice binding endpoints
  story-assets.service.ts         # ref-key generation, binding rules, manifest source data
  story-assets.repository.ts      # port
  story-assets.drizzle-repository.ts
  story-asset-mappers.ts          # row -> DTO

apps/api/src/modules/agent/
  agent.routes.ts                 # chain catalog, prompt modules CRUD + preview,
                                  # generation profile GET/PUT, plan GET
  agent-chains.service.ts         # chain catalog responses for the route layer
  agent-responder.ts              # thin AssistantChatResponder dispatcher: run.chainKey ->
                                  # registry validation -> executor map lookup; null chainKey
                                  # means conversation.general (the plain chat responder)
  generation-profile.service.ts   # resolve project -> account -> code default; validate writes
  prompt-modules.service.ts       # fork-on-write defaults, assembled preview
  context-settings.service.ts     # account default + per-chain history/compaction policy
  agent-plans.service.ts          # plan persistence, plan DTO reads
  repositories/                   # ports + drizzle impls for prompt modules, plans, profiles
  chains/
    chain-definition.ts           # ChainDefinition catalog metadata type (no behavior)
    chain-registry.ts             # key -> definition map (code-owned catalog)
    chain-runtime.ts              # ChainRuntimeDeps, ChainExecutor, shared model/phase/
                                  # history helpers incl. attachment-aware message building
    chain-executors.ts            # createChainExecutors(deps): the execution truth —
                                  # a chain is implemented iff it has an executor here
    conversation/general-conversation.chain.ts
    writing/markdown-writing.chain.ts   # shared streaming executor for novel + screenplay
    writing/storyboard.chain.ts
    assets/asset-curation.chain.ts      # not yet implemented (M11)
    production/production-shared.ts     # context resolve, manifest text, uploads,
                                        # generate+repair, plan persistence, status aggregation
    production/single-shot.chain.ts
    production/storyboard-to-video.chain.ts
  context/
    asset-manifest.ts             # story assets -> manifest text + ref index
    relevance.ts                  # input-text filtering for manifest size
    neighbor-window.ts            # prev/current/next shot source-text window
  prompts/
    system-protocols.ts           # per-chain built-in layer 1 (versioned constants)
    output-protocols.ts           # per-chain built-in layer 3 + variants
    default-modules.ts            # seed pluggable modules per chain (data layer)
    assemble-prompt.ts            # [protocol] + [enabled modules] + [output protocol]
  compiler/
    reference-grammar.ts          # re-export of contracts regex + extraction helpers
    envelope-parser.ts            # storyboard + shot production envelope parsing
    reference-resolver.ts         # @ref -> story asset / upload resolution
    slot-packer.ts                # appearance-order packing against explicit slot limits
    capability.ts                 # reads limits/duration sets from task ModelRegistry,
                                  # incl. the image model's inputImages cap for i2i_video
    token-renderer.ts             # locale token rendering + mention map
    plan-graph-builder.ts         # PlanGraph assembly, flow_group decisions, placeholders,
                                  # edges derived from plan_node_output slot sources
    compile-text.ts               # locale catalog for compiler-produced data-plane strings
    compile-report.ts             # adjustment codes, lint issue model
    compile-shot.ts               # orchestrates phases 1–7 for one item (pure)
```

Chat-module seam: `chat/chat-attachment-reader.ts` owns converting
stored message parts into AI SDK model content (object-storage reads,
oversized/unsupported degradation). The plain conversation responder
and the chain runtime share it; chains include attachments only for
the latest user message and degrade read failures to omitted content.
Configured history selection is centralized in the agent runtime:
account defaults keep the latest 20 messages, per-chain overrides can
force history on/off or change the limit, and optional compression
summarizes older turns once the threshold is exceeded. Historical
image/file parts are represented as text placeholders only; binary
attachment content is read only from the latest user turn.

Composition: `createAppDependencies()` wires the new services; the
chain registry, system protocols, and default modules are code-level
data (no DB reads to enumerate chains).

## 2. Layering and dependency rules

- `compiler/*` and `context/*` are **pure** (no I/O, no repositories).
  They receive resolved inputs and return values. This is where the
  bulk of unit tests live.
- `chains/*` orchestrate: load context via services, call the model
  via the existing AI SDK factory, parse, compile, persist. They do
  not touch Drizzle directly.
- `modules/agent` may depend on `modules/story-assets` and the tasks
  module's `ModelRegistry` **read surface** only. Neither tasks nor
  workflows may import from `agent` (checked by
  `bun run check:boundaries`).
- `modules/chat` gains no knowledge of chains beyond the existing
  `AssistantChatResponder` port: `agent-responder.ts` is injected where
  `AiChatService` is today, and dispatches by the run's `chainKey`.
  The plain `AiChatService` remains the `conversation.general`
  implementation detail.
- Provider/model capability facts live only in task model specs.
  `compiler/capability.ts` adapts them; it never hardcodes limits.

## 3. Chain execution lifecycle

Reuses the durable chat run machinery end to end:

```text
POST /api/chat/threads/:id/messages { parts, chainKey? }
  -> chat.service: insert user message + streaming placeholder
     + chat_assistant_runs row (chainKey persisted)        [1 tx]
  -> drain thread (request path now; scheduler recovery later)
  -> agent-responder resolves ChainDefinition by run.chainKey
  -> chain.execute(ChainContext)
       ChainContext = { accountId, projectId?, workflowId?, locale,
                        history, attachments, manifest?, profile?,
                        publishPhase(), streamDelta() }
  -> ChainResult persisted as assistant message parts
       text chains   -> [document part?, text part]
       asset chain   -> [asset_changes part, text part]
       production    -> [plan part, text part(markdown summary)]
  -> chat.message.updated event closes the turn
```

Phase events: chains publish progress through the existing chat event
bus as a new event type `chat.run.phase`
`{ runId, phase, status: 'start' | 'complete' | 'failed', data?, ts }`.
Phase keys are namespaced:
`context.prepare`, `storyboard.parse`, `item.<n>.generate`,
`item.<n>.compile`, `plan.persist`. Events are ephemeral; clients that
reconnect re-render from the final message. Text-delta streaming for
writing/conversation chains keeps using the existing sequenced
`chat.message.delta` snapshots.

Failure semantics follow the chat classifier: transient model/provider
failures retry the run (already built); a chain-level deterministic
failure (unparseable after repair, no executable items) finishes the
run with a structured error part + plan row in `failed` status —
visible state, not a stuck run.

### Production chain internals (`storyboard-to-video`)

```text
parse storyboard input                          phase storyboard.parse
  (loose user input gets one repair call through the
   writing.storyboard prompt before failing)    phase storyboard.repair
for each item with bounded concurrency (3):
    build per-item context: manifest (filtered), neighbor window
      (prev/current/next source text — fan-out is concurrent, so no
       previously generated prompt is included)
    1 LLM call -> envelope + prose              phase item.N.generate
    parse; on envelope error -> 1 repair call   phase item.N.repair
      second failure -> item failed
    compile (pure)                              phase item.N.compile
collect items -> PlanGraph; plan status:
    all planned -> 'planned'; any blocked -> 'blocked';
    any failed but some executable -> 'partial';
    none executable -> 'failed'
persist plan + items; emit plan part            phase plan.persist
```

Run locale is durable: it is persisted on `chat_assistant_runs.locale`
at message create/retry time, so scheduler-recovered runs keep the
same compile token language after a process restart.

`single_shot` is the same pipeline with exactly one item, attachments
mapped to `upload_<n>` refs, and the `plan:` envelope key honored
(`i2i+video` produces image→video inside a `flow_group`).

## 4. Prompt assembly

```text
assemblePrompt(chainKey, accountId, locale):
  [1] system protocol        (code, includes reference grammar contract,
                              asset manifest section, output-language rule)
  [2] enabled prompt modules (DB rows for active package+chain+locale;
                              locale defaults when the package scope has none)
  [3] output protocol        (code; grammar the envelope parser accepts)
```

The same assembler serves execution and the settings UI's read-only
"assembled preview" endpoint
(`GET /api/agent/prompt-packages/:packageId/chains/:chainKey/prompt-preview`),
so users always see exactly what runs for the selected package. Runtime
execution resolves the account's active prompt package before reading
modules.

Prompt content language: built-in system/output protocols and default
pluggable modules are authored for both English and Simplified Chinese,
selected from the request locale. User-edited prompt modules are scoped
by package and locale so customizing a Chinese module set in one package
does not replace the English one or another package.

Prompt package creation has two paths. `system_default` creates package
metadata only and lets untouched chain+locale scopes read code-owned
defaults until first edit. `copy_active` creates a full snapshot in one
repository transaction: all registered chains and supported locales are
materialized into `agent_prompt_modules`, using stored rows where they
exist and code defaults where they do not. Import also creates the
package and all supplied modules through the same transaction-capable
repository method; `activate=true` flips the active package inside that
create transaction.

## 5. Route surface (all under authenticated `/api`)

```text
# story assets
GET    /api/projects/:projectId/story-assets
POST   /api/projects/:projectId/story-assets
GET    /api/story-assets/:id
PATCH  /api/story-assets/:id
DELETE /api/story-assets/:id
POST   /api/story-assets/:id/images          { mediaObjectId, role?, isPrimary? }
PATCH  /api/story-assets/:id/images/:imageId
DELETE /api/story-assets/:id/images/:imageId
POST   /api/story-assets/:id/voices          { mediaObjectId, isPrimary?, note? }
DELETE /api/story-assets/:id/voices/:voiceId

# agent
GET    /api/agent/chains                       # catalog for composer chips
GET    /api/agent/prompt-packages
POST   /api/agent/prompt-packages
PATCH  /api/agent/prompt-packages/:packageId
DELETE /api/agent/prompt-packages/:packageId
POST   /api/agent/prompt-packages/:packageId/activate
GET    /api/agent/prompt-packages/:packageId/export
POST   /api/agent/prompt-packages/import
GET    /api/agent/prompt-packages/:packageId/chains/:chainKey/prompt-modules
PUT    /api/agent/prompt-packages/:packageId/chains/:chainKey/prompt-modules
GET    /api/agent/prompt-packages/:packageId/chains/:chainKey/prompt-preview
GET    /api/agent/plans/:planId                # plan + items + PlanGraph
GET    /api/agent/generation-profile?projectId=
PUT    /api/agent/generation-profile           # account or project scope
GET    /api/agent/context-settings             # account history + compaction policy
PUT    /api/agent/context-settings
```

Validation through `apiValidator` + contracts schemas; errors use
stable codes + `messageKey` per API rules 11–14. New error codes
(examples): `STORY_ASSET_REF_CONFLICT`, `STORY_ASSET_MEDIA_INVALID`,
`AGENT_CHAIN_UNKNOWN`, `AGENT_PLAN_NOT_FOUND`,
`GENERATION_PROFILE_MODEL_UNKNOWN`.

## 6. Contracts layout

```text
packages/contracts/src/modules/story-assets/story-asset.schemas.ts
packages/contracts/src/modules/agent/chain.schemas.ts        # ChainKey, ChainCatalogEntry
packages/contracts/src/modules/agent/reference.schemas.ts    # ref grammar regex + token types
packages/contracts/src/modules/agent/plan-graph.schemas.ts   # PlanGraph/PlanItem/PlanNode/CompileReport
packages/contracts/src/modules/agent/prompt-module.schemas.ts
packages/contracts/src/modules/agent/generation-profile.schemas.ts
packages/contracts/src/modules/chat/chat.schemas.ts          # extended part union, chainKey on create
```

Subpath exports per the boundary rules; web imports only these and the
typed client.

## 7. Testing strategy

- `compiler/*`: pure-function unit tests with fixtures, including the
  worked example from 01 in both locales, cap truncation, fallback
  chains, blocked placeholders, unknown-ref removal, duration clamps.
- `chains/*`: tests with a scripted fake `LanguageModel` (deterministic
  outputs per call) through the real responder path, asserting parts,
  plan rows, and phase event order. Doubles live under
  `apps/api/src/test/doubles/agent/`.
- Route-level Bun tests for every new endpoint (standards rule:
  request-level test per module), using builders under
  `test/builders` for story assets and profiles.
- Boundary check extended so `temp/**` is import-forbidden and
  `modules/agent` direction rules hold.
