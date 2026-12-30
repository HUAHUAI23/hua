# 02 — Data Model

All tables follow existing schema conventions in
`apps/api/src/db/schema.ts`: `text` primary keys, `account_id`
ownership references, `...timestamps()`, soft delete via `deleted_at`
where listed, partial unique indexes for active rows, semantic index
names (`<table>_<cols>_idx` / `_uidx`).

## Naming rationale

- **`story_assets`** (not `asset_entities`, not `project_entities`):
  "story" scopes it to the creative production domain and avoids
  colliding with the existing `asset_library_*` namespace; "asset"
  matches the user-facing concept (资产库). An entity row *is* the
  asset; images/voices are bindings under it.
- **`agent_*`** prefix for chain-runtime tables (`agent_prompt_modules`,
  `agent_plans`, `agent_plan_items`): the frontend already calls the
  canvas chat "agent chat", and the API module is `modules/agent`.
- **`generation_profiles`** (not `model_preferences`): it is a complete
  generation default profile (model + resolution + duration), not a
  per-model preference map.

## 1. New table: `story_assets`

```ts
export const storyAssets = pgTable(
  'story_assets',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    // Polymorphic asset scope: project or standalone workflow.
    // Ownership is validated in the service layer.
    scopeType: text('scope_type').$type<AssetScopeType>().notNull(),
    scopeId: text('scope_id').notNull(),
    assetType: text('asset_type').$type<StoryAssetType>().notNull(),
    // 'character' | 'scene' | 'prop'
    name: text('name').notNull(),            // display name, curation language
    refKey: text('ref_key').notNull(),       // 'char_lihua' — type-prefixed slug
    description: text('description'),
    attributes: jsonb('attributes')
      .$type<Record<string, string | number | boolean>>()
      .notNull().default({}),
    createdByUserId: text('created_by_user_id').references(() => users.id),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('story_assets_account_scope_list_idx').on(
      table.accountId,
      table.scopeType,
      table.scopeId,
      table.deletedAt,
      table.assetType,
      table.name,
      table.id,
    ),
    uniqueIndex('story_assets_scope_ref_key_uidx')
      .on(table.scopeType, table.scopeId, table.refKey)
      .where(sql`${table.deletedAt} is null`),
  ],
)
```

`refKey` generation: `<typePrefix>_<slug(name)>`, prefixes
`char|scene|prop`; collision resolved with a short numeric suffix.
refKey is stable inside the asset scope for LLM references. When a
standalone workflow's assets are moved into a project scope, conflicting
ref keys are re-derived and returned to the caller. The list index follows
the complete-scope read path used by the asset board and agent manifest:
filter by account/scope/deleted state and order by `assetType`, `name`,
and `id`.

Project membership is the ownership transition point for asset scope. A
standalone workflow can create and use workflow-scoped story assets; when
that workflow is added to a project, the projects service invokes the
story-asset scope migrator and moves those rows into the project scope
before returning the project mutation. If any migration step fails,
completed moves are restored before the project membership mutation is
compensated, so the agent manifest does not silently lose the workflow's
assets behind a new project scope. If restoring completed moves fails,
the created project remains visible with its memberships instead of being
deleted, leaving the assets in an inspectable/recoverable project scope.

## 2. New table: `story_asset_images`

```ts
export const storyAssetImages = pgTable(
  'story_asset_images',
  {
    id: text('id').primaryKey(),
    storyAssetId: text('story_asset_id').notNull()
      .references(() => storyAssets.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull().references(() => accounts.id),
    mediaObjectId: text('media_object_id').notNull().references(() => mediaObjects.id),
    refKey: text('ref_key').notNull(),        // 'img_<shortId>' — globally unique
    profile: jsonb('profile').$type<StoryAssetImageProfile>(),
    // renderKey links a generation to its target. Use description and tags[]
    // for the visible content, including pose, framing and camera angle.
    isPrimary: boolean('is_primary').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('story_asset_images_asset_sort_idx').on(table.storyAssetId, table.deletedAt, table.sortOrder, table.id),
    index('story_asset_images_media_idx').on(table.mediaObjectId),
    uniqueIndex('story_asset_images_asset_media_uidx')
      .on(table.storyAssetId, table.mediaObjectId)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('story_asset_images_ref_key_uidx')
      .on(table.refKey).where(sql`${table.deletedAt} is null`),
    uniqueIndex('story_asset_images_primary_uidx')
      .on(table.storyAssetId)
      .where(sql`${table.isPrimary} = true and ${table.deletedAt} is null`),
  ],
)
```

Images reference `media_objects` directly (the asset-library rule:
business index over managed media, no second file identity). A new
media purpose `story_asset` is added for direct uploads; binding an
existing library/canvas media object reuses its id. Binding the same
media object to the same asset is idempotent and backed by the active
`storyAssetId + mediaObjectId` uniqueness rule.

## 3. New table: `story_asset_voices`

```ts
export const storyAssetVoices = pgTable(
  'story_asset_voices',
  {
    id: text('id').primaryKey(),
    storyAssetId: text('story_asset_id').notNull()
      .references(() => storyAssets.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull().references(() => accounts.id),
    mediaObjectId: text('media_object_id').notNull().references(() => mediaObjects.id),
    refKey: text('ref_key').notNull(),        // 'voice_<shortId>'
    note: text('note'),
    isPrimary: boolean('is_primary').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('story_asset_voices_asset_idx').on(table.storyAssetId, table.deletedAt, table.id),
    uniqueIndex('story_asset_voices_asset_media_uidx')
      .on(table.storyAssetId, table.mediaObjectId)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('story_asset_voices_ref_key_uidx')
      .on(table.refKey).where(sql`${table.deletedAt} is null`),
    uniqueIndex('story_asset_voices_primary_uidx')
      .on(table.storyAssetId)
      .where(sql`${table.isPrimary} = true and ${table.deletedAt} is null`),
  ],
)
```

Voices are only meaningful on `character` assets; the service rejects
binding to other types (DB stays permissive). Voice binding is
idempotent by media identity for retry-safe chat curation and output
auto-binding.

## 4. New table: `generation_profiles`

```ts
export const generationProfiles = pgTable(
  'generation_profiles',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    projectId: text('project_id').references(() => projects.id),
    // null projectId = account default; project row overrides it wholesale
    imageDefaults: jsonb('image_defaults').$type<ImageGenerationDefaults>().notNull(),
    // { providerName, model, size | aspectRatio+resolution }
    videoDefaults: jsonb('video_defaults').$type<VideoGenerationDefaults>().notNull(),
    // { providerName, model, resolution, aspectRatio, defaultDurationSeconds,
    //   characterImageFallback: boolean }
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('generation_profiles_account_default_uidx')
      .on(table.accountId).where(sql`${table.projectId} is null`),
    uniqueIndex('generation_profiles_account_project_uidx')
      .on(table.accountId, table.projectId)
      .where(sql`${table.projectId} is not null`),
  ],
)
```

The jsonb payloads are validated by contracts schemas **and** against
the task `ModelRegistry` (model exists, duration within the model's
allowed set) at write time. Resolution order at read time:
project row → account row → code default
(`getDefaultGenerationProfile()` in contracts).

## 5. Tables: `agent_prompt_packages` and `agent_prompt_modules`

`agent_prompt_packages` is the account-owned package container. Each
account may have many active rows over time, but at most one non-deleted
row may have `is_active = true`.

```ts
export const agentPromptPackages = pgTable(
  'agent_prompt_packages',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    isActive: boolean('is_active').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('agent_prompt_packages_account_idx').on(table.accountId, table.updatedAt),
    uniqueIndex('agent_prompt_packages_account_active_uidx')
      .on(table.accountId)
      .where(sql`${table.isActive} = true and ${table.deletedAt} is null`),
  ],
)
```

`agent_prompt_modules` stores the editable modules inside one package.
Rows are scoped by package, chain, and locale.

```ts
export const agentPromptModules = pgTable(
  'agent_prompt_modules',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    packageId: text('package_id').notNull().references(() => agentPromptPackages.id),
    chainKey: text('chain_key').$type<ChainKey>().notNull(),
    locale: text('locale').$type<MinaLocale>().notNull().default('en'),
    name: text('name').notNull(),
    content: text('content').notNull(),       // markdown, prompt fragment
    isEnabled: boolean('is_enabled').notNull().default(true),
    sortOrder: integer('sort_order').notNull().default(0),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (table) => [
    index('agent_prompt_modules_package_chain_locale_idx')
      .on(table.accountId, table.packageId, table.chainKey, table.locale, table.sortOrder),
  ],
)
```

Code ships default module sets per chain and locale (English and
Simplified Chinese). A package with zero rows for a chain+locale uses
that locale's defaults; the first edit copies defaults into rows
("fork on write") for that locale only. After a package scope is edited,
API writes require at least one module row; disabling every module is the
supported way to make the user-editable layer contribute no prompt text.
System protocol and output protocol are **not** in this table — they are
locale-aware code-built-ins.

Creating a package with "copy active package" materializes a full
package snapshot for every registered chain and supported locale. Stored
custom modules are copied as-is, and untouched scopes are copied from the
code-owned default modules into package rows. Import uses the same
package-with-modules write path so a partially imported package is not
left behind if one scope fails validation or persistence.

### Migration method

Database migration should create `agent_prompt_packages`, add
`agent_prompt_modules.package_id`, create one active default package per
account that already has prompt modules, point existing module rows at
that package, then set `package_id` to `NOT NULL` and add the package
foreign key/indexes. Accounts without stored prompt modules do not need
eager rows; the service lazily creates their active default package on
first prompt-package access.

## 6. New table: `agent_context_settings`

```ts
export const agentContextSettings = pgTable(
  'agent_context_settings',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    defaults: jsonb('defaults').$type<AgentDefaultContextSettings>().notNull(),
    // { historyEnabled, historyMessageLimit, compression }
    chainOverrides: jsonb('chain_overrides').$type<AgentChainContextOverride[]>()
      .notNull().default([]),
    // [{ chainKey, historyMode: 'inherit' | 'enabled' | 'disabled',
    //    historyMessageLimit? }]
    ...timestamps(),
  },
  (table) => [
    uniqueIndex('agent_context_settings_account_uidx').on(table.accountId),
  ],
)
```

This is the account-level context policy for agent chat. The code
default keeps 20 recent messages. Per-chain overrides can force
history on/off or change the message count. Optional compression is
enabled only after the configured message threshold; older turns are
summarized into one context-only user message and the newest turns remain
verbatim. Historical images/files are never resent to the model as
binary content — only the latest user message may include attachment
content.

## 7. New tables: `agent_plans`, `agent_plan_items`

```ts
export const agentPlans = pgTable(
  'agent_plans',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull().references(() => accounts.id),
    projectId: text('project_id').references(() => projects.id),
    workflowId: text('workflow_id').references(() => workflows.id),
    threadId: text('thread_id').references(() => chatThreads.id),
    assistantMessageId: text('assistant_message_id').references(() => chatMessages.id),
    chainKey: text('chain_key').$type<ChainKey>().notNull(),
    status: text('status').$type<AgentPlanStatus>().notNull(),
    // 'planned' | 'partial' | 'blocked' | 'failed'
    sourceText: text('source_text').notNull(),     // the consumed storyboard/narrative
    planGraph: jsonb('plan_graph').$type<PlanGraph>(),
    errorCode: text('error_code'),
    errorMessageKey: text('error_message_key'),
    errorParams: jsonb('error_params').$type<Record<string, string | number | boolean>>(),
    errorDebugMessage: text('error_debug_message'),
    ...timestamps(),
  },
  (table) => [
    index('agent_plans_account_created_idx').on(table.accountId, table.createdAt),
    index('agent_plans_thread_idx').on(table.threadId, table.createdAt),
    index('agent_plans_workflow_idx').on(table.workflowId, table.createdAt),
  ],
)

export const agentPlanItems = pgTable(
  'agent_plan_items',
  {
    id: text('id').primaryKey(),
    planId: text('plan_id').notNull()
      .references(() => agentPlans.id, { onDelete: 'cascade' }),
    itemIndex: integer('item_index').notNull(),     // shot index, 1-based
    title: text('title').notNull(),
    status: text('status').$type<AgentPlanItemStatus>().notNull(),
    // 'planned' | 'blocked' | 'failed'
    sourceText: text('source_text').notNull(),      // this shot's storyboard text
    generatedText: text('generated_text'),          // raw model output (pre-compile)
    durationSeconds: integer('duration_seconds'),
    compileReport: jsonb('compile_report').$type<CompileReport>(),
    errorCode: text('error_code'),
    errorDebugMessage: text('error_debug_message'),
    ...timestamps(),
  },
  (table) => [
    index('agent_plan_items_plan_idx').on(table.planId, table.itemIndex),
    uniqueIndex('agent_plan_items_plan_index_uidx').on(table.planId, table.itemIndex),
  ],
)
```

Plan error fields follow the established `LocalizedErrorDetails`
pattern (semantic code/key/params/debug; localize at response time).
`generatedText` is kept per item so future revision chains can rewrite
one shot without regenerating the rest.

## 7. Altered tables

### `chat_assistant_runs` — add chain identity and locale

```ts
chainKey: text('chain_key').$type<ChainKey>(),   // null = conversation.general
locale: text('locale').$type<MinaLocale>(),      // request locale at create/retry
```

Set at run creation from the message request; used by run draining to
dispatch the chain instead of the plain responder. Durable so retries
and scheduler recovery re-enter the same chain with the same compile
token language.

### `chat_messages` — no change

The user's chain choice lives on the run; the assistant's plan
reference lives in message parts (below). No new message columns.

### Chat message parts — new part types (jsonb content, no migration)

`ChatMessagePart` union gains:

```ts
{ type: 'plan'; planId: string; chainKey: ChainKey; status: AgentPlanStatus;
  itemCount: number; blockedCount: number; failedCount: number }
{ type: 'document'; protocol: 'storyboard' | 'markdown'; text: string }
{ type: 'asset_changes'; applied: AssetOperationSummary[]; rejected: AssetOperationSummary[] }
```

The storage model (`chat_message_parts.content` jsonb + `type` text)
already supports new part types without schema change — this is the
extension path the chat design reserved.

### `media_objects` — new purpose value

Add `story_asset` to the media purpose union in contracts (no schema
change; purpose is a text column validated in contracts).

## 8. Ownership & deletion semantics

- All new tables carry `account_id` per the tenant ownership rule.
- `story_assets` soft-delete cascades logically (service hides child
  images/voices of deleted assets; rows keep FK integrity).
- Deleting a story asset never deletes `media_objects`.
- `agent_plans` are immutable history once written; a re-run creates a
  new plan. (Revision chains in v3 will add `supersedes_plan_id`.)
- WS chain phase events are ephemeral (not persisted); the durable
  record is the plan row + plan items + the `plan` message part.
