# 05 — 数据模型与合约

开发期方针与仓库既有设计一致：直接改列、不留兼容层；软删 + 服务层校验。
**本篇的所有新表都属于 `modules/screenwriting`，不改动 series / chat / agent
的任何一张表。** 制片工作台侧唯一的改动在 §6。

## 1. 剧本与集

```ts
export const scripts = pgTable('scripts', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  title: text('title').notNull(),
  logline: text('logline'),
  playbookId: text('playbook_id').references(() => scriptPlaybooks.id),
  // Method language, fixed at creation: a script must not switch
  // languages halfway through.
  locale: text('locale').$type<MinaLocale>().notNull(),
  totalEpisodes: integer('total_episodes'),
  batchSize: integer('batch_size').notNull().default(5),
  status: text('status').$type<ScriptStatus>().notNull().default('drafting'),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, (table) => [
  index('scripts_account_idx').on(table.accountId, table.deletedAt, table.updatedAt, table.id),
])

export const scriptEpisodes = pgTable('script_episodes', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  scriptId: text('script_id').notNull().references(() => scripts.id),
  number: integer('number').notNull(),
  title: text('title').notNull(),
  synopsis: text('synopsis'),
  durationTargetSeconds: integer('duration_target_seconds'),
  size: text('size').$type<EpisodeSize>(),            // 大 | 中 | 小
  sequenceNo: integer('sequence_no'),                 // 对应大纲序列 1..10
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_episodes_script_number_uidx')
    .on(table.scriptId, table.number)
    .where(sql`${table.deletedAt} is null`),
  index('script_episodes_script_idx').on(table.scriptId, table.deletedAt, table.number),
])
```

## 2. 文档层

形态照抄制片工作台已被验证的三张表，字段按本域裁剪。

```ts
export const scriptDocuments = pgTable('script_documents', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  scriptId: text('script_id').notNull().references(() => scripts.id),
  docType: text('doc_type').$type<ScriptDocumentType>().notNull(),
  episodeId: text('episode_id').references(() => scriptEpisodes.id),
  title: text('title').notNull(),
  content: text('content').notNull(),
  version: integer('version').notNull().default(1),
  contentHash: text('content_hash'),
  actorType: text('actor_type').$type<DocumentActorType>().notNull().default('system'),
  changeKind: text('change_kind').$type<DocumentChangeKind>().notNull().default('created'),
  baseVersion: integer('base_version'),
  // The version the user signed off on; a later edit leaves it behind,
  // which is how the workbench knows the draft drifted past sign-off.
  finalizedVersion: integer('finalized_version'),
  sourceStepRunId: text('source_step_run_id'),
  lastEditedByUserId: text('last_edited_by_user_id').references(() => users.id),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_documents_episode_slot_uidx')
    .on(table.scriptId, table.docType, table.episodeId)
    .where(sql`${table.deletedAt} is null and ${table.episodeId} is not null`),
  uniqueIndex('script_documents_slot_uidx')
    .on(table.scriptId, table.docType)
    .where(sql`${table.deletedAt} is null and ${table.episodeId} is null`),
  index('script_documents_script_idx').on(table.scriptId, table.deletedAt, table.docType),
])

export const scriptDocumentVersions = pgTable('script_document_versions', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  documentId: text('document_id').notNull().references(() => scriptDocuments.id),
  version: integer('version').notNull(),
  content: text('content').notNull(),
  contentHash: text('content_hash'),
  parentVersion: integer('parent_version'),
  actorType: text('actor_type').$type<DocumentActorType>().notNull(),
  changeKind: text('change_kind').$type<DocumentChangeKind>().notNull(),
  sourceStepRunId: text('source_step_run_id'),
  authoredByUserId: text('authored_by_user_id').references(() => users.id),
  authoredAt: timestamp('authored_at', { withTimezone: true }).notNull().defaultNow(),
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_document_versions_doc_version_uidx').on(table.documentId, table.version),
])

export const scriptDocumentProposals = pgTable('script_document_proposals', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  documentId: text('document_id').notNull().references(() => scriptDocuments.id),
  baseVersion: integer('base_version').notNull(),
  baseContentHash: text('base_content_hash'),
  proposedContent: text('proposed_content').notNull(),
  status: text('status').$type<ProposalStatus>().notNull().default('pending'),
  decisions: jsonb('decisions').$type<Record<string, ProposalDecision>>().notNull().default({}),
  sectionId: text('section_id'),                 // 本提案改的是哪一段
  sourceStepRunId: text('source_step_run_id'),
  appliedVersion: integer('applied_version'),
  ...timestamps(),
}, (table) => [
  index('script_document_proposals_doc_idx').on(table.documentId, table.status, table.createdAt),
])
```

`ScriptDocumentTypeSchema = z.enum(['synopsis_package','outline_package','story_bible','episode_plan','episode_beatsheet','episode_screenplay'])`

## 3. 会话与记录

```ts
export const scriptSessions = pgTable('script_sessions', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  scriptId: text('script_id').notNull().references(() => scripts.id),
  stage: integer('stage').notNull(),                 // 1..4
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_sessions_script_stage_uidx').on(table.scriptId, table.stage),
])

export const scriptSessionMessages = pgTable('script_session_messages', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  sessionId: text('session_id').notNull().references(() => scriptSessions.id),
  sequence: integer('sequence').notNull(),           // 会话内单调
  kind: text('kind').$type<SessionMessageKind>().notNull(),
  role: text('role').$type<'user' | 'agent' | 'system'>().notNull(),
  body: jsonb('body').$type<SessionMessageBody>().notNull(),
  stepRunId: text('step_run_id'),
  authoredByUserId: text('authored_by_user_id').references(() => users.id),
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_session_messages_seq_uidx').on(table.sessionId, table.sequence),
  index('script_session_messages_list_idx').on(table.sessionId, table.createdAt, table.id),
])
```

`SessionMessageKind = 'user_input' | 'user_note' | 'step_report' | 'violation' | 'proposal' | 'gate' | 'system'`

会话记录是**给人看的审计轨迹**，也是列表 API 的分页对象
（按 `(created_at, id)` 有界分页，遵守仓库的增长列表规则）。

## 4. 运行状态

```ts
export const scriptStageRuns = pgTable('script_stage_runs', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  scriptId: text('script_id').notNull().references(() => scripts.id),
  stage: integer('stage').notNull(),
  sessionId: text('session_id').references(() => scriptSessions.id),
  step: integer('step').notNull().default(1),
  cursorFrom: integer('cursor_from'),
  cursorTo: integer('cursor_to'),
  status: text('status').$type<StageRunStatus>().notNull().default('idle'),
  attempt: integer('attempt').notNull().default(0),
  // 一步可对 S3 当前 5 集产生多个提案，所以待决边界是 step run，
  // 不是单一 document/proposal。
  pendingStepRunId: text('pending_step_run_id'),
  playbookId: text('playbook_id').references(() => scriptPlaybooks.id),
  playbookVersionTag: text('playbook_version_tag'),
  // 启动阶段时冻结解析后的四阶段/模块正文；换绑或编辑方法包只影响未来阶段。
  playbookSnapshot: jsonb('playbook_snapshot').$type<ScriptPlaybookSnapshot>(),
  upstreamVersionTag: text('upstream_version_tag'),
  reopenedFromVersion: integer('reopened_from_version'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_stage_runs_script_stage_uidx').on(table.scriptId, table.stage),
])

export const scriptStepRuns = pgTable('script_step_runs', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  stageRunId: text('stage_run_id').notNull().references(() => scriptStageRuns.id),
  stage: integer('stage').notNull(),
  step: integer('step').notNull(),
  // 0 是 S1/S2 的无游标哨兵值；使幂等唯一键在 PostgreSQL 中真正生效，
  // 避免 nullable unique 允许多条 NULL 组合。
  cursorFrom: integer('cursor_from').notNull().default(0),
  cursorTo: integer('cursor_to').notNull().default(0),
  attempt: integer('attempt').notNull().default(0),
  status: text('status').$type<StepRunStatus>().notNull(),   // running | succeeded | failed | superseded
  moduleKeys: text('module_keys').array().notNull().default(sql`ARRAY[]::text[]`),
  moduleFingerprints: jsonb('module_fingerprints').$type<Record<string, string>>().notNull().default({}),
  stageInstructionHash: text('stage_instruction_hash'),
  violations: jsonb('violations').$type<Violation[]>().notNull().default([]),
  modelTier: text('model_tier').$type<ModelTier>(),
  modelId: text('model_id'),
  promptTokens: integer('prompt_tokens'),
  cachedTokens: integer('cached_tokens'),
  completionTokens: integer('completion_tokens'),
  latencyMs: integer('latency_ms'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  ...timestamps(),
}, (table) => [
  // Idempotency key: replaying the same step after a restart returns
  // the existing row instead of creating a second one.
  uniqueIndex('script_step_runs_idem_uidx')
    .on(table.stageRunId, table.stage, table.step, table.cursorFrom, table.cursorTo, table.attempt),
  index('script_step_runs_stale_idx').on(table.status, table.startedAt),
])

/**
 * 一步的文档输出集。S1/S2 通常一行，S3 默认五行，S4 一行。
 * confirm/reject 以 step_run_id 为事务边界，防止半批次推进。
 */
export const scriptStepRunOutputs = pgTable('script_step_run_outputs', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  stepRunId: text('step_run_id').notNull().references(() => scriptStepRuns.id, { onDelete: 'cascade' }),
  documentId: text('document_id').notNull().references(() => scriptDocuments.id),
  episodeId: text('episode_id').references(() => scriptEpisodes.id),
  sectionId: text('section_id').notNull(),
  mode: text('mode').$type<'replace' | 'transform'>().notNull(),
  proposalId: text('proposal_id').references(() => scriptDocumentProposals.id),
  appliedVersion: integer('applied_version'),
  status: text('status').$type<'pending' | 'applied' | 'rejected' | 'conflict'>().notNull().default('pending'),
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_step_run_outputs_target_uidx')
    .on(table.stepRunId, table.documentId, table.sectionId),
  index('script_step_run_outputs_step_idx').on(table.stepRunId, table.status),
])

export const scriptRunEvents = pgTable('script_run_events', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  scriptId: text('script_id').notNull().references(() => scripts.id),
  sequence: integer('sequence').notNull(),
  type: text('type').$type<ScriptRunEventType>().notNull(),
  payload: jsonb('payload').$type<ScriptRunEventPayload>().notNull(),
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_run_events_seq_uidx').on(table.scriptId, table.sequence),
])

/** One row per model call, including failed ones. */
export const scriptLlmCalls = pgTable('script_llm_calls', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  scriptId: text('script_id').notNull().references(() => scripts.id),
  stepRunId: text('step_run_id').references(() => scriptStepRuns.id, { onDelete: 'cascade' }),
  purpose: text('purpose').$type<ScriptLlmPurpose>().notNull(),   // step | router | judge
  attempt: integer('attempt').notNull().default(1),
  modelTier: text('model_tier').$type<ModelTier>().notNull(),
  providerName: text('provider_name').notNull(),
  modelId: text('model_id'),
  requestSystem: text('request_system').notNull(),
  requestMessages: jsonb('request_messages').$type<TraceMessage[]>().notNull(),
  responseText: text('response_text').notNull(),
  finishReason: text('finish_reason'),
  inputTokens: integer('input_tokens'),
  cachedTokens: integer('cached_tokens'),
  outputTokens: integer('output_tokens'),
  durationMs: integer('duration_ms').notNull(),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }).notNull(),
  ...timestamps(),
}, (table) => [
  index('script_llm_calls_step_idx').on(table.stepRunId, table.startedAt),
  index('script_llm_calls_account_idx').on(table.accountId, table.startedAt),
])

export const scriptContinuity = pgTable('script_continuity', {
  scriptId: text('script_id').primaryKey().references(() => scripts.id),
  accountId: text('account_id').notNull().references(() => accounts.id),
  sourceHash: text('source_hash').notNull(),
  payload: jsonb('payload').$type<ContinuityProjection>().notNull(),
  computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
  ...timestamps(),
})
```

## 5. 方法包

```ts
export const scriptPlaybooks = pgTable('script_playbooks', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  // The single seed/content language of this method configuration.
  locale: text('locale').$type<MinaLocale>().notNull().default('zh-Hans'),
  isDefault: boolean('is_default').notNull().default(false),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_playbooks_account_default_uidx')
    .on(table.accountId)
    .where(sql`${table.isDefault} = true and ${table.deletedAt} is null`),
  index('script_playbooks_account_idx').on(table.accountId, table.updatedAt),
])

/** One row per overridden stage; absent rows fall back to the compiled pack. */
export const scriptPlaybookStages = pgTable('script_playbook_stages', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  playbookId: text('playbook_id').notNull().references(() => scriptPlaybooks.id),
  stage: integer('stage').notNull(),
  locale: text('locale').$type<MinaLocale>().notNull(),
  instruction: text('instruction').notNull(),
  deliverable: jsonb('deliverable').$type<PlaybookSection[]>().notNull(),
  steps: jsonb('steps').$type<PlaybookStep[]>().notNull(),
  gate: jsonb('gate').$type<PlaybookGate>(),
  batching: jsonb('batching').$type<PlaybookBatching>(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_playbook_stages_uidx')
    .on(table.playbookId, table.stage, table.locale)
    .where(sql`${table.deletedAt} is null`),
])

/** One row per overridden or user-added module. */
export const scriptPlaybookModules = pgTable('script_playbook_modules', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  playbookId: text('playbook_id').notNull().references(() => scriptPlaybooks.id),
  moduleKey: text('module_key').notNull(),            // 'M15' | 'X_my_rule'
  stage: integer('stage').notNull(),
  locale: text('locale').$type<MinaLocale>().notNull(),
  name: text('name').notNull(),
  kind: text('kind').$type<ScriptModuleKind>().notNull(),
  purpose: text('purpose').notNull(),
  activateWhen: text('activate_when').array().notNull().default(sql`ARRAY[]::text[]`),
  reads: text('reads').array().notNull().default(sql`ARRAY[]::text[]`),
  redlines: text('redlines').array().notNull().default(sql`ARRAY[]::text[]`),
  validators: text('validators').array().notNull().default(sql`ARRAY[]::text[]`),
  params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
  modelTier: text('model_tier').$type<ModelTier>().notNull().default('main'),
  body: text('body').notNull(),
  isEnabled: boolean('is_enabled').notNull().default(true),
  sortOrder: integer('sort_order').notNull().default(0),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, (table) => [
  uniqueIndex('script_playbook_modules_uidx')
    .on(table.playbookId, table.moduleKey, table.locale)
    .where(sql`${table.deletedAt} is null`),
  index('script_playbook_modules_stage_idx').on(table.playbookId, table.stage, table.locale, table.sortOrder),
])
```

## 6. 制片工作台侧的唯一改动

```ts
// script_batches
+ import_source text NULL        -- 'script_workbench' | NULL（粘贴 / 上传）
+ import_note   text NULL        -- 例：'剧本《XX》第 1–20 集'

// contracts/modules/series/script-batch.schemas.ts
CreateScriptBatchSchema =
  z.union([
    z.object({ content: StoryDocumentContentSchema, label: z.string().optional() }),
    z.object({
      source: z.object({
        kind: z.literal('script'),
        scriptId: z.string().min(1),
        from: z.number().int().min(1),
        to: z.number().int().min(1),
      }),
      label: z.string().optional(),
    }),
  ])
```

服务端处理 `source.kind === 'script'`：

1. 校验剧本属于调用者账户，集范围内每集都有 `finalized` 的 `episode_screenplay`；
2. `assembleScript(...)` 拼装正文 + `stripScriptMarkers` + 按项目下一个可用
   集号确定性重编号；
3. 合成 `outline`（每个「第N集」行为 anchor，title 取集标题）与 `summary`
   （storySummary 与 episodes[] 取自 `episode_plan`）；
4. 批次直接落 `ready`——文本已是规范化剧本，无需再跑规范化对话；
   用户仍可在剧本阶段继续对话调整。

**这是制片工作台侧唯一的代码改动**（加上前端导入弹窗的来源 Tab）。
它读剧本工作台的数据，通过一个服务接口，不共享表、不共享 Agent。

## 7. contracts 新模块

```text
packages/contracts/src/modules/screenwriting/
├── script.schemas.ts          # Script / ScriptEpisode / Overview / 请求响应
├── document.schemas.ts        # ScriptDocument / Version / Proposal / Diff 响应 / Restore
├── playbook.schemas.ts        # Playbook / Stage / Step / Module / Validator 目录
├── run.schemas.ts             # StageRun / StepRun / Advance / Gate / Violation / 事件
├── session.schemas.ts         # SessionMessage 及各 kind 的 body 判别联合
├── script-protocol.ts         # parseScriptDocument / project* / stripScriptMarkers / assembleScript
├── continuity.schemas.ts      # ContinuityProjection / Diagnostics
└── index.ts
```

共享的纯算法提升到中立位置：

```text
packages/contracts/src/modules/diff/
├── text-diff.ts               # 已存在
├── document-diff.ts           # 从 modules/series 移入：格式感知 hunk / 合并冲突 / 决策应用
└── document-splice.ts         # 从 apps/api/src/modules/series 移入：定点替换
```

`modules/series/document-diff.ts` 改为 re-export，制片工作台零行为变化。
**两个 Agent 系统各自独立，但不写两份 diff 实现**——纯函数不属于任何一方。

## 8. API 路由

```text
# 剧本（authority = account owner）
GET    /api/scripts                                   有界分页列表
POST   /api/scripts                                   { title, locale, playbookId? }
GET    /api/scripts/:id
PATCH  /api/scripts/:id                               { title?, logline?, playbookId? }
DELETE /api/scripts/:id                               软删
GET    /api/scripts/:id/overview                      状态真源：四阶段状态 + 游标 + 待决提案 + 文档摘要
GET    /api/scripts/:id/episodes
PATCH  /api/scripts/:id/episodes/:episodeId           title / synopsis / duration
GET    /api/scripts/:id/export?from=&to=&format=text  拼装正文（导入与人工下载共用）

# 阶段与步骤
POST   /api/scripts/:id/stages/:stage/start
POST   /api/scripts/:id/stages/:stage/gate            { totalEpisodes, batchSize }
POST   /api/scripts/:id/stages/:stage/steps           { note? } 运行当前步
POST   /api/scripts/:id/stages/:stage/advance         confirm | revise{notes} | rollback{toStep,toVersion}
POST   /api/scripts/:id/stages/:stage/reopen          { toStep, toVersion, notes? }；完成后反复对话修稿
POST   /api/scripts/:id/stages/3/materialize          物化 script_episodes
GET    /api/scripts/:id/stages/:stage/messages        会话记录，游标分页
GET    /api/scripts/:id/steps?stage=&cursor=          step_runs 审计面
GET    /api/scripts/:id/events?sinceSequence=         WS 事件流
GET    /api/scripts/:id/usage                         token / 成本 / 缓存命中

# 文档
GET    /api/scripts/:id/documents?docType=&episodeId=
GET    /api/script-documents/:docId
PUT    /api/script-documents/:docId                   { content, expectedVersion }
GET    /api/script-documents/:docId/history
GET    /api/script-documents/:docId/versions/:version
GET    /api/script-documents/:docId/diff?fromVersion=&toVersion=
POST   /api/script-documents/:docId/restore           { sourceVersion, expectedCurrentVersion }
POST   /api/script-documents/:docId/finalize
GET    /api/script-documents/:docId/proposals/:proposalId
PATCH  /api/script-documents/:docId/proposals/:proposalId/decisions
POST   /api/script-documents/:docId/proposals/:proposalId/apply
POST   /api/script-documents/:docId/proposals/:proposalId/reject

# 连续性与体检
GET    /api/scripts/:id/continuity
POST   /api/scripts/:id/continuity/rebuild
GET    /api/scripts/:id/diagnostics

# 方法包（authority = account owner）
GET    /api/script-playbooks
POST   /api/script-playbooks                          { name, mode: 'blank' | 'fork', sourceId? }
PATCH  /api/script-playbooks/:id
DELETE /api/script-playbooks/:id
POST   /api/script-playbooks/:id/default
GET    /api/script-playbooks/:id/stages/:stage?locale= 解析后的（内建 ⊕ 覆盖）
PUT    /api/script-playbooks/:id/stages/:stage
DELETE /api/script-playbooks/:id/stages/:stage        恢复默认
GET    /api/script-playbooks/:id/modules?stage=&locale=
GET    /api/script-playbooks/:id/modules/:moduleKey    { resolved, builtin?, overridden }
PUT    /api/script-playbooks/:id/modules/:moduleKey
DELETE /api/script-playbooks/:id/modules/:moduleKey     恢复默认 / 删除自建
POST   /api/script-playbooks/:id/modules/:moduleKey/dry-run
GET    /api/script-playbooks/:id/export
POST   /api/script-playbooks/import
GET    /api/script-validators                          注册表清单（编排 UI 的多选数据源）
```

授权：全部路由校验 `accountId` 归属（账户资源）。剧本协作不在 v1，
`CollaborationResourceTypeSchema` 不扩（01 篇 §7）。

## 9. 级联删除

| 动作 | 级联 |
|---|---|
| 删剧本 | 软删其 episodes / documents / sessions / stage_runs；step_runs 与 llm_calls 保留（审计与账单证据），按账户保留策略清理 |
| 删方法包 | 仍被剧本绑定时 409（提示先换绑）；否则软删，含 stages / modules 行 |
| 删账户 | 沿用现有账户清理流程，新增 screenwriting 一族 |
| 制片项目删除 | **与剧本无关**——导入是复制，项目侧删除不回溯剧本 |
