# 02 — 数据模型与合约变更

开发期方针与 V2 一致：直接改列、不留兼容层；polymorphic scope 不加外键，
服务层校验 + 删除钩子级联软删。

> 2026-08-31 修订：资产状态与多轮迭代的现行 SSOT 是
> `docs/design/asset-state-and-iteration/`。本篇原有两层资产、episode 宿主
> `ShotRef` 与松散 `chain_options` 已分别升级为 Asset→Variant→Image、
> `{ documentId, shotId }` 和判别联合 `run_intent`。

## 1. 新表（apps/api/src/db/schema.ts）

```ts
export const episodes = pgTable('episodes', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  projectId: text('project_id').notNull().references(() => projects.id),
  episodeNumber: integer('episode_number').notNull(),
  title: text('title').notNull(),
  synopsis: text('synopsis'),
  durationTargetSeconds: integer('duration_target_seconds'),
  // One canvas per episode; created empty by the breakdown apply.
  workflowId: text('workflow_id').notNull().references(() => workflows.id),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, (table) => [
  uniqueIndex('episodes_project_number_uidx')
    .on(table.projectId, table.episodeNumber)
    .where(sql`${table.deletedAt} is null`),
  uniqueIndex('episodes_workflow_uidx').on(table.workflowId),
  index('episodes_account_project_idx')
    .on(table.accountId, table.projectId, table.deletedAt, table.episodeNumber),
])

export const storyDocuments = pgTable('story_documents', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  // Same polymorphic scope rule as story_assets / style_profiles.
  scopeType: text('scope_type').$type<AssetScopeType>().notNull(),
  scopeId: text('scope_id').notNull(),
  docType: text('doc_type').$type<StoryDocumentType>().notNull(),
  episodeId: text('episode_id').references(() => episodes.id),
  title: text('title').notNull(),
  format: text('format').$type<StoryDocumentFormat>().notNull(),
  content: text('content').notNull(),
  version: integer('version').notNull().default(1),
  sourceThreadId: text('source_thread_id'),
  sourceMessageId: text('source_message_id'),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, (table) => [
  // One current document per (scope, docType, episode slot). Postgres
  // treats NULLs as distinct, so master_script uses '' sentinel via a
  // coalesce expression index — or split into two partial uniques:
  uniqueIndex('story_documents_scope_doc_episode_uidx')
    .on(table.scopeType, table.scopeId, table.docType, table.episodeId)
    .where(sql`${table.deletedAt} is null and ${table.episodeId} is not null`),
  uniqueIndex('story_documents_scope_doc_uidx')
    .on(table.scopeType, table.scopeId, table.docType)
    .where(sql`${table.deletedAt} is null and ${table.episodeId} is null`),
  index('story_documents_account_scope_idx')
    .on(table.accountId, table.scopeType, table.scopeId, table.deletedAt, table.docType),
])

// Append-only version history. Written whenever a current document's
// content is replaced (chain save or manual PUT), so
// destructive actions stay recoverable. Read surface is a bounded
// per-document list; no diff/restore UI in v1 beyond copy-out.
export const storyDocumentRevisions = pgTable('story_document_revisions', {
  id: text('id').primaryKey(),
  documentId: text('document_id').notNull().references(() => storyDocuments.id),
  accountId: text('account_id').notNull().references(() => accounts.id),
  version: integer('version').notNull(),
  content: text('content').notNull(),
  sourceThreadId: text('source_thread_id'),
  sourceMessageId: text('source_message_id'),
  ...timestamps(),
}, (table) => [
  uniqueIndex('story_document_revisions_doc_version_uidx').on(table.documentId, table.version),
])

export const episodeAssets = pgTable('episode_assets', {
  episodeId: text('episode_id').notNull().references(() => episodes.id),
  storyAssetId: text('story_asset_id').notNull().references(() => storyAssets.id),
  accountId: text('account_id').notNull().references(() => accounts.id),
  variantId: text('variant_id').references(() => storyAssetVariants.id),
  source: text('source').$type<'extracted' | 'manual'>().notNull(),
  ...timestamps(),
}, (table) => [
  primaryKey({ columns: [table.episodeId, table.storyAssetId] }),
  index('episode_assets_asset_idx').on(table.storyAssetId),
])
```

## 2. 现有表变更

```text
chat_threads
  + project_id text NULL references projects(id)
      -- 项目级 thread（剧本规范化阶段）。workflow_id / project_id 至多一个非空。
  + purpose text NULL
      -- 'series_script' | 'episode' | NULL(普通画布聊天)。
      -- 工作台按 (projectId|workflowId, purpose) 查找/懒建阶段 thread，
      -- 避免把 thread id 记在客户端。
  索引: chat_threads_account_project_idx (account_id, project_id, status, updated_at, id)

chat_assistant_runs
  + document_target jsonb NULL   -- { docType, episodeId? }，见 03 篇
  + run_intent jsonb NULL        -- generate | revise | fill_gaps | append 判别联合；
                                 -- selection/targetIds/scriptBatch durable，重试不丢。

story_assets
  + production_recipe jsonb NULL -- { taskDraft: TaskDraftConfig,
                                 --   referenceMediaObjectIds?: string[] }
      -- 「制作这个资产的表单」快照：extract 链首次投放时写入基准变体，
      -- 用户在资产页重制并提交后覆盖。资产卡表单的初值来源。

story_asset_variants
  + 每个资产一个不可删除的 default variant；非默认行保存 state_key、
    description、inherits_from_variant_id、origin_episode_id 与稳定 var_* refKey。
story_asset_images
  + variant_id text NOT NULL references story_asset_variants(id)
```

## 3. contracts 新模块

`packages/contracts/src/modules/series/`：

```ts
export const StoryDocumentTypeSchema = z.enum(['master_script', 'episode_script', 'storyboard'])
export const StoryDocumentFormatSchema = z.enum(['markdown', 'screenplay', 'storyboard'])

export const StoryDocumentSchema = z.object({
  id, accountId: id, scope: AssetScopeSchema,
  docType: StoryDocumentTypeSchema,
  episodeId: id.optional(),
  title: z.string().trim().min(1).max(300),
  format: StoryDocumentFormatSchema,
  content: z.string().max(500_000),
  version: z.number().int().min(1),
  sourceThreadId: id.optional(), sourceMessageId: id.optional(),
  createdAt: isoDateTime, updatedAt: isoDateTime,
})

export const SaveStoryDocumentSchema = z.object({
  content: z.string().max(500_000),
  title: z.string().trim().min(1).max(300).optional(),
  expectedVersion: z.number().int().min(1).optional(), // 缺省=强写（链落库用）
})

export const EpisodeSchema = z.object({
  id, accountId: id, projectId: id,
  episodeNumber: z.number().int().min(1),
  title: z.string().trim().min(1).max(300),
  synopsis: z.string().max(5_000).optional(),
  durationTargetSeconds: z.number().int().positive().optional(),
  workflowId: id,
  createdAt: isoDateTime, updatedAt: isoDateTime,
})

export const EpisodeWithFactsSchema = EpisodeSchema.extend({
  // 推导阶段所需的存在性事实，一次 overview 查询给足时间轴 UI：
  hasScript: z.boolean(),
  hasStoryboard: z.boolean(),
  assetCount: z.number().int().nonnegative(),
})

export const EpisodeAssetLinkSchema = z.object({
  episodeId: id, storyAssetId: id, source: z.enum(['extracted', 'manual']),
})
```

分镜协议 parser 移入 contracts（web/api 共享，api 侧的修复循环包装保留在
chains/production/shared）：

```ts
// packages/contracts/src/modules/series/storyboard-protocol.ts
export interface StoryboardShot {
  shotId?: string            // 稳定身份；手工编辑可能丢失，缺失即「未绑定」
  shotNumber: number         // 文档内顺序号，仅展示排序
  duration: 'default' | number
  body: string
}
export const parseStoryboardProtocol = (text: string):
  { ok: true; shots: StoryboardShot[] } | { ok: false; errors: string[] } => { ... }
```

## 4. contracts 现有模块变更

```ts
// canvas.schemas.ts
export const ShotRefSchema = z.object({
  documentId: z.string().min(1),
  shotId: z.string().regex(/^sh_[a-z0-9]{4,8}$/),
})
VideoGenerationNodeConfigSchema  += shotRef: ShotRefSchema.optional()
FlowGroupNodeConfigSchema        += shotRef: ShotRefSchema.optional()

// plan-graph.schemas.ts —— 编译产物透传
PlanNodeSchema(video_generation) += shotRef: ShotRefSchema.optional()
PlanGroupSchema                  += shotRef: ShotRefSchema.optional()

// 修订：docs/design/asset-state-and-iteration/03-projection-identity.md §5
// 已改为 { documentId, shotId }，镜头身份宿主从“集”迁到“文档”。

// chat.schemas.ts
CreateChatMessageSchema += documentTarget: z.object({
  docType: StoryDocumentTypeSchema,
  episodeId: id.optional(),
}).optional()
CreateChatMessageSchema += runIntent: z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('generate') }),
  z.object({ mode: z.literal('revise'), selection: DocumentSelectionSchema.optional() }),
  z.object({ mode: z.literal('fill_gaps'), targetIds: z.array(id).min(1) }),
  z.object({ mode: z.literal('append'), scriptBatch: ScriptBatchIntentSchema.optional() }),
]).optional()

// 新消息部件：breakdown apply 的结果卡（与 asset_changes 同形态）
export const ChatEpisodeChangesPartSchema = z.object({
  type: z.literal('episode_changes'),
  created: z.array(z.object({ episodeNumber: z.number().int(), title: z.string() })),
  updated: z.array(z.object({ episodeNumber: z.number().int(), title: z.string() })), // 兼容字段，append-only 流程恒为空
  skipped: z.array(z.object({ episodeNumber: z.number().int(), reason: z.string() })),
})
ChatMessagePartSchema 联合体追加之。

// chain.schemas.ts
ChainKeySchema += 'writing.episode_breakdown'
```

`document_ref` 画布节点（可选里程碑，见 04 篇）也在 canvas.schemas.ts
增加，但排在 M6。

## 5. API 路由

```text
GET    /api/projects/:id/episodes                     -> EpisodeWithFacts[]（全量，一个项目集数有界）
POST   /api/projects/:id/episodes                     -> 手动补一集（创建空画布）
PATCH  /api/episodes/:id                              -> title/synopsis/duration
DELETE /api/episodes/:id                              -> 软删（画布保留在项目里，降级为普通画布）

GET    /api/story-documents?scopeType=&scopeId=&docType=&episodeId=
PUT    /api/story-documents/:id                       -> SaveStoryDocument（expectedVersion 冲突 -> 409）
POST   /api/story-documents                           -> 手动建稿（不经链）
GET    /api/story-documents/:id/revisions             -> 有界分页版本列表（安全垫读面）

GET    /api/episodes/:id/assets                       -> 本集 membership + 资产摘要
PUT    /api/episodes/:id/assets/:assetId              -> manual 加入
DELETE /api/episodes/:id/assets/:assetId              -> 移除关系

PATCH  /api/story-assets/:id/production-recipe        -> 保存重制表单快照
```

全部经 `CollaborationAccessAuthorizer`（资源 = 所属 project；独立画布
scope 的文档资源 = workflow），viewer 读 / editor 写；404 语义与现有一致。
