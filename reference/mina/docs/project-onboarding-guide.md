# Project Onboarding Guide

## Start Here

Mina is a Bun/Turbo monorepo with deployable apps under `apps/*` and shared packages under `packages/*`.

Primary references:

- `docs/architecture.md`: package boundaries, backend layering, and workflow semantics.
- `docs/development-standards.md`: repository, TypeScript, API, frontend, testing, and documentation rules.
- `docs/setup-and-operations.md`: install, environment, development, and verification commands.
- `docs/audit-report-2026-06.md`: current high-risk audit closure, verified fixes, and remaining unproven scopes for this branch.

## Current Stack

- Runtime and package manager: Bun
- Monorepo orchestration: Turborepo
- API: Bun + Hono
- Web: Vite + React
- Shared contracts: Zod schemas and inferred TypeScript types in `@mina/contracts`
- Internationalization: Paraglide JS catalogs and locale helpers in `@mina/i18n`
- Database target: PostgreSQL with Drizzle schema in `apps/api/src/db/schema.ts`
- Scheduler: Croner-backed background task/workflow loop
- Runtime logging: Pino
- Object storage: S3-compatible adapter using AWS SDK for JavaScript v3

## Backend Entry Points

API composition starts in:

- `apps/api/src/app/create-app.ts`
- `apps/api/src/app/dependencies.ts`
- `apps/api/src/index.ts`

Feature modules live under `apps/api/src/modules/<feature>/` and follow:

```text
routes -> service -> repository -> data source or adapter
```

## Task And Workflow Core

Shared contracts:

- `packages/contracts/src/modules/tasks/task.schemas.ts`
- `packages/contracts/src/modules/pricing/pricing.schemas.ts`
- `packages/contracts/src/modules/canvas/canvas.schemas.ts`
- `packages/contracts/src/modules/workflows/workflow.schemas.ts`

API modules:

- `apps/api/src/modules/tasks/`
- `apps/api/src/modules/pricing/`
- `apps/api/src/modules/workflows/`
- `apps/api/src/modules/chat/`
- `apps/api/src/modules/assets/`
- `apps/api/src/modules/agent/`
- `apps/api/src/modules/story-assets/`
- `apps/api/src/lib/storage/`

Tasks are a standalone execution primitive. `POST /api/tasks` creates a durable queued task and returns before provider execution. The scheduler/worker path starts queued tasks, polls async provider work, and writes terminal task status and resources.

Task providers are registered as model specs in `ModelRegistry` and dispatched through `ProviderRouter`. Each model spec owns parameter validation, defaults, pricing input, task mode, input resources, and provider request/output mapping. Async provider polling can return pending without failing the task; terminal succeeded/failed/cancelled results drive the durable task status.

Workflow internals:

- `workflows.service.ts`: workflow definition CRUD, version checks, MediaView updates, and node task link lookup.
- `workflow-runs.service.ts`: run creation, run lookup/listing, cancellation, isolated-node preflight, and reconciliation entrypoints.
- `run-executor.ts`: run reconciliation and flow-group DAG scheduling. It does not call providers directly; workflow nodes observe task status through reconciliation.
- `node-executor.ts`: single-node task creation, task observation, node state transitions, and node event recording.
- `run-state.ts`: initial node state creation and pure run/node state builders.
- `graph.ts`: graph traversal and executable/group predicates.
- `media-selection.ts`: media-slot role/kind mapping, MediaView selection, and media input conversion.
- `task-config.ts`: media envelope assembly for task config preparation.
- `validation.ts`: persisted canvas and flow-group validation.
- `workflow-events.ts`: durable workflow run and node lifecycle event logging.

Task lifecycle logic is split across `tasks.service.ts`, `lifecycle.ts`, `models/*`, `config/*`, `output/*`, `pricing.ts`, `resources.ts`, `retry.ts`, and `providers/*`. Durable task lifecycle logging lives in `apps/api/src/modules/tasks/task-events.ts`.

The asset library module records reusable business relationships over `media_objects`. Asset items can come from local uploads or from existing media objects produced by canvas/task workflows. The library is account-scoped, uses a single-level folder card model rather than a directory tree, supports system/custom tags, and stores source snapshots for project/canvas/task provenance. Canvas and task creation should continue to reference the underlying `mediaObjectId`; the asset item is the library/catalog entry, not a second media identity.

The chat module provides the workflow canvas agent conversation runtime. Threads are account-scoped and can be linked to a workflow; a workflow can have multiple active conversations per account. The web panel lazily creates the first thread when history is empty, then lets users explicitly create, select, search, and rename threads. Thread titles can be user-edited and are auto-derived from the first user message only while empty. Messages are stored as ordered structured parts with a durable per-thread `orderIndex`, not a single text blob, and image/file attachments reference `media_objects` by `mediaObjectId`. Chat attachments must be ready account-owned media objects uploaded with `purpose=chat_attachment`, and image parts must reference image media objects. REST endpoints are the source of truth for history, stable cursor pagination, thread metadata, and assistant work-log restoration; assistant messages can include `runTimeline` hydrated from `chat_run_steps` so refreshing the page restores the inline agent process timeline. `/api/chat/threads/:threadId/events` is only the live notification channel, with client-side backoff for transient disconnects. When the assistant responder is wired, chat uses AI SDK Core plus `@ai-sdk/openai-compatible` to generate assistant messages through the configured endpoint. Assistant responses are streamed by durably creating a queued assistant run and a `streaming` placeholder message, publishing sequenced `chat.message.delta` snapshots, persisting/publishing sequenced `chat.run.step` snapshots, and finishing with `chat.message.updated` after pending step writes settle. Thread rename/title derivation publishes `chat.thread.updated` so connected clients can merge thread-list cache updates without refetching the whole conversation history. Runs are drained serially per thread so rapid user messages keep deterministic context order; the background scheduler recovers due queued runs after restarts and requeues stale running runs. Supported image, text, JSON, PDF, and audio attachments are read from object storage into AI SDK model parts; oversized or unsupported files are represented as attachment metadata in the prompt. Assistant errors are persisted as structured `error` parts with code, message key, retryability, and retry state. Network, timeout, rate-limit, provider-unavailable, attachment-read, and response-persistence failures are automatically retried with bounded backoff; exhausted retryable failures can be retried through `POST /api/chat/threads/:threadId/messages/:messageId/retry`. Configuration, auth, invalid-model, and context-size errors are visible in the chat UI but are not retried automatically. If no assistant responder is configured, chat still works as a durable conversation store.

AI chat environment variables:

- `MINA_AI_API_KEY`: bearer key for the configured OpenAI-compatible endpoint.
- `MINA_AI_BASE_URL`: OpenAI-compatible API base URL, for example an AWS API Gateway/Lambda proxy ending at a `/v1`-style API.
- `MINA_AI_MODEL`: model id accepted by that endpoint.
- `MINA_AI_PROVIDER_NAME`: provider label used inside AI SDK metadata, LLM traces, and AI token billing dimensions; defaults to `mina-ai`.
- `MINA_AI_TIMEOUT_MS`: model call timeout; defaults to `120000`.

User/account ownership is represented in PostgreSQL by `users` and `accounts`; task and workflow product records reference `accounts.id`. Object storage keys are account-scoped under `users/{accountId}/...`.

## Agent Chain Runtime

The `agent` module owns the AI chain system documented in `docs/design/agent-collaboration/`. Entry points:

- `agent-responder.ts`: thin dispatcher from `chat_assistant_runs.chain_key` to the executor map.
- `chains/index.ts`: chain composition root. Adding a chain means adding its chain directory and registering its module here.
- `core/chain-registry.ts`: immutable chain lookup. Catalog membership and execution truth come from the same registered module list, so a chain is implemented if and only if it is registered.
- `compiler/`: pure deterministic compile phases (reference grammar, slot packing, capability caps via task `ModelRegistry`, locale token rendering, plan-graph building). No I/O imports allowed here.
- `core/prompting/`: prompt assembly helpers. Chain-owned `prompt.ts` files provide locale-aware built-in system and output protocol modules, while stored prompt modules belong to one account prompt package and remain package/chain/locale-scoped with fork-on-write English and Simplified Chinese defaults. Runtime prompt assembly always reads the account's one active prompt package.
- `story-assets` module: project-scoped character/scene/prop library with image/voice bindings that feeds the agent's asset manifest and the curation chain.
- `assets.extract`: script/storyboard text to story-asset delta plus image-reference plan. The extraction JSON accepts up to 80 new entities and 80 updates per run; per-asset image prompt planning dynamically fans out from 4 to 16 workers, records individual failed image-plan items instead of aborting the whole batch, and protocol LLM calls retry retryable provider failures before bounded repair rounds for invalid structured output.
- `production.storyboard_to_video`: storyboard protocol to per-shot video plan. After storyboard parsing, each shot receives a production prompt call with neighbor context and relevant story assets; this fan-out now uses the same dynamic 4-16 worker envelope as asset image prompt planning, and step data reports item index, total count, and active concurrency for the agent work timeline.

Web counterparts: chain picker, plan card, and inline run timeline under `apps/web/src/features/workflow-canvas/agent-chat/`, the Yjs plan inserter under `agent-chat/plan/`, the story asset board under `features/story-assets/` (route `/projects/$projectId/story-assets`), and agent settings under `features/agent-settings/` (route `/account/agent`). The prompt settings surface opens with a prompt-package card grid; selecting a package opens the per-chain module editor for that package. Prompt package server state lives in `features/agent-settings/hooks/use-prompt-packages.ts`; package cards, dialogs, and editor pieces live under `components/prompt-packages/`.

## Internationalization

Shared i18n lives in `packages/i18n`.

- Catalogs are `packages/i18n/messages/en.json` and `packages/i18n/messages/zh-Hans.json`.
- Paraglide output is generated into `packages/i18n/src/paraglide` by `bun run i18n:compile`.
- Web generated messages are centralized in `apps/web/src/lib/i18n-messages.ts`; UI components read locale-bound messages with `useMessages()`.
- Web locale state lives at app level in `apps/web/src/app/i18n-provider.tsx` and `apps/web/src/app/locale-storage.ts`.
- The web API client sends `X-Mina-Locale` from the selected browser locale.
- Server state whose response varies by `X-Mina-Locale` must include locale in its React Query key; prompt package modules and assembled prompt previews are the current examples and must also include `packageId` and `chainKey`.
- Authenticated user language preference is persisted on `users.preferred_locale` and updated through the account settings API.
- API request locale helpers live in `@mina/i18n/server` and are wired in `apps/api/src/app/create-app.ts`.
- API errors use stable `error.code` values; localized `error.message` is display text only.
- Durable task and workflow errors store semantic code/key/params/debug fields and are localized at response time.

Current i18n non-goals are URL locale routing and future server-generated artifacts such as emails or exports.

## Web UI Styling Quick Rules

The web app has a route-level auth boundary. `/login` is the only public product route for the current password login/register runtime; protected routes redirect there with a `redirect` search parameter and return to the original path after successful authentication.

Web UI should be Tailwind-first. Keep ordinary layout, spacing, typography, colors, borders, radii, sizing, hover, focus, and disabled states in Tailwind utilities rather than handwritten CSS.

Use Tailwind's named scale before arbitrary values:

- Typography: use `text-xs`, `text-sm`, `text-base`, `text-xl`, and `text-2xl` instead of equivalent `text-[...]` values.
- Colors: use semantic theme tokens such as `text-foreground`, `text-muted-foreground`, `bg-accent`, `bg-muted` and `text-primary` instead of raw hex utilities like `bg-[#f3f4f6]` or palette classes like `bg-zinc-100`. Every token has a light and a dark value, so a component needs no `dark:` variant; `bun run check:theme` enforces both rules. The full list and the dark values are in `docs/ui-design.md`.
- Spacing and sizing: use scale classes such as `h-10`, `h-12`, `h-16`, `size-7`, `size-10`, `px-6`, `gap-20`, and `min-h-20` instead of equivalent arbitrary values.
- State classes: avoid `!` modifiers for active or hover states. Prefer complete class mappings, `data-*` variants, or styling an inner element when global element CSS would otherwise win.
- Effects: prefer `border-*`, `ring-1`, `ring-inset`, `ring-border`, and named shadows such as `shadow-floating` before arbitrary `shadow-[...]` utilities.
- Cleanup: when removing or replacing UI components, also remove unused class hooks, stale CSS imports, and empty feature CSS files in the same change.

Arbitrary Tailwind values are allowed when they represent exact product geometry or CSS that has no clean scale equivalent, such as the 295px sidebar, 258px cards, 172px previews, custom grid tracks, `scrollbar-gutter`, and percentage-based preview art positioning. Convert measured pixel values to rem when preserving exact design geometry. Repeated product colors should become named tokens in `packages/ui/src/styles/globals.css`.

## Canvas Semantics

Media edges always represent target media slots.

- Ordinary canvas execution runs only the selected node. Required upstream media is resolved from the source node's persisted `mediaView`.
- Flow-group execution treats edges as media slots and execution dependencies. Roots run first, then downstream nodes resolve upstream outputs by resource kind, role, and index.
- Node groups are visual only.
- Workflow runs remain running until the scheduler/worker completes their linked node tasks and reconciliation marks nodes terminal.

Persist React Flow-compatible stable fields only: `id`, `type`, `position`, `parentId`, `extent`, dimensions, and typed `data`. Do not persist transient UI fields like `selected`, `dragging`, or `measured`.

The workflow canvas also owns an agent chat surface. The launcher remains React Flow panel chrome, but the open chat renders as a page-level shadcn `ResizablePanelGroup` split: the canvas stays on the left and the AI chat panel opens on the right at 30% width, draggable up to 45%. The last user-resized split is stored as a browser preference and restored when the panel is reopened, including after navigating between canvases. Chat internals are not vertically resizable; the transcript sits above a pinned composer, and short transcripts stay content-sized and bottom-aligned instead of stretching message rows to fill the viewport. Canvas dock widths are based on the current canvas container width, so collapsed config, expanded config, and multi-selection docks adapt when the chat panel is widened.

Manual media node defaults use the same resolver whether the node is added from the composer, a double-click/add menu, or a dragged media connection. The resolver prefers the latest edited same-kind media task on the current canvas, then the canvas's resolved generation profile (canvas → project → account), then the first model currently available from the task catalog. Because node form edits update the latest same-kind task, adding node A, editing B after it inherits A, and then adding C causes C to inherit B's config. Connected node creation projects the incoming media slot before resolving defaults so inherited/default models stay compatible with image/video inputs.

## Verification

Use the full check before handing off structural changes:

```bash
bun run check
```

For focused backend iteration:

```bash
bun run typecheck:api
bun --filter @mina/api test
```

For focused i18n iteration:

```bash
bun run i18n:compile
bun --filter @mina/i18n test
bun test tests/web-locale-storage.spec.ts
```
