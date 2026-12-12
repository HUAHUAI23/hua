# 02 — 数据模型与接口

> 开发阶段，按 `db:push` 直接改表，不写迁移、不回填（数据可丢弃）。
> canary 升级用 `temp/` 下的定向升级脚本，约束名与 `schema.ts` 一致。

## 1. 新表

### 1.1 提示词集与提示词

```ts
export const freeChatPacks = pgTable('free_chat_packs', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  isDefault: boolean('is_default').notNull().default(false),
  sortOrder: integer('sort_order').notNull().default(0),
  // Market reservation, same shape as agent_prompt_packages (docs/design/creative-market).
  marketListingId: text('market_listing_id'),
  marketPurchaseId: text('market_purchase_id'),
  marketTrial: boolean('market_trial').notNull().default(false),
  originListingId: text('origin_listing_id'),
  originVersionId: text('origin_version_id'),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  index('free_chat_packs_account_order_idx').on(table.accountId, table.sortOrder).where(sql`${table.deletedAt} is null`),
  uniqueIndex('free_chat_packs_account_default_uidx').on(table.accountId).where(sql`${table.isDefault} and ${table.deletedAt} is null`),
])

export const freeChatPresets = pgTable('free_chat_presets', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  packId: text('pack_id').notNull().references(() => freeChatPacks.id),
  name: text('name').notNull(),
  summary: text('summary').notNull().default(''),          // one line shown in pickers
  systemPrompt: text('system_prompt').notNull().default(''),
  revision: integer('revision').notNull().default(1),       // latest revision number
  sortOrder: integer('sort_order').notNull().default(0),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  index('free_chat_presets_pack_order_idx').on(table.accountId, table.packId, table.sortOrder).where(sql`${table.deletedAt} is null`),
])

/** Immutable: lanes point here, so editing a preset never rewrites a running lane. */
export const freeChatPresetRevisions = pgTable('free_chat_preset_revisions', {
  presetId: text('preset_id').notNull().references(() => freeChatPresets.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  name: text('name').notNull(),
  systemPrompt: text('system_prompt').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.presetId, table.revision] })])
```

- 列表接口只读 `free_chat_presets`（当前内容）；运行时只读修订（不可变 → 进程内
  LRU 永不失效，05 §3）。
- 保存时内容未变不写修订；`revision` 自增与修订插入同事务。
- 未被任何线程引用、也不是最新的修订，由维护任务清理（05 §7）。

### 1.2 对话旁表

```ts
export const freeChatConversations = pgTable('free_chat_conversations', {
  threadId: text('thread_id').primaryKey().references(() => chatThreads.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull().references(() => accounts.id),
  /** The prompt set offered for new lanes; existing lanes keep their frozen prompts. */
  packId: text('pack_id').references(() => freeChatPacks.id, { onDelete: 'set null' }),
  activeLaneId: text('active_lane_id').notNull(),
  laneCount: integer('lane_count').notNull().default(1),
  outputCount: integer('output_count').notNull().default(0),
  pinnedAt: timestamp('pinned_at', { withTimezone: true }),
  lastReadAt: timestamp('last_read_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  index('free_chat_conversations_pinned_idx').on(table.accountId, table.pinnedAt).where(sql`${table.pinnedAt} is not null`),
])
```

### 1.3 线程

```ts
export const freeChatLanes = pgTable('free_chat_lanes', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  threadId: text('thread_id').notNull().references(() => chatThreads.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull(),
  name: text('name').notNull(),
  presetId: text('preset_id'),                 // no FK: a soft-deleted preset keeps its revisions
  presetRevision: integer('preset_revision'),
  carry: jsonb('carry').$type<LaneCarry>().notNull(),
  seed: jsonb('seed').$type<SeedRange[]>().notNull().default([]),
  seedTokenEstimate: integer('seed_token_estimate').notNull().default(0),
  status: text('status').$type<'ready' | 'preparing' | 'failed'>().notNull().default('ready'),
  /** Frozen ranges handed to the compactor when the lane carries an AI summary (01 §3.6). */
  compressSource: jsonb('compress_source').$type<SeedRange[]>(),
  createdFromMessageId: text('created_from_message_id'),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  uniqueIndex('free_chat_lanes_thread_ordinal_uidx').on(table.threadId, table.ordinal),
  check('free_chat_lanes_preset_pair_check', sql`(${table.presetId} is null) = (${table.presetRevision} is null)`),
])
```

`ordinal` 由 `free_chat_conversations.lane_count` 在同一事务里 `+1` 得到（先锁旁表行），
不需要 `max()+1` 扫描。

```ts
/** Frozen reference transcripts: another preset's turns, carried as material, never as own turns. */
export const freeChatLaneReferences = pgTable('free_chat_lane_references', {
  laneId: text('lane_id').notNull().references(() => freeChatLanes.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),             // chronological order of the source blocks
  accountId: text('account_id').notNull().references(() => accounts.id),
  kind: text('kind').$type<'transcript' | 'summary'>().notNull(),
  sourceLaneId: text('source_lane_id'),                // null on a summary spanning several lanes
  sourceLabel: text('source_label').notNull(),         // “线程 2 · 毒舌评审” / “线程 1–3 摘要” at creation time
  summaryMessageId: text('summary_message_id'),        // the reference_summary message it was frozen from
  content: text('content').notNull(),                  // rendered <reference_transcript> block
  contentMode: text('content_mode').$type<'both' | 'answers' | 'questions'>().notNull(),
  turnCount: integer('turn_count').notNull(),
  omittedTurns: integer('omitted_turns').notNull().default(0),
  sourceUserOrders: jsonb('source_user_orders').$type<number[]>().notNull(),  // for context markers in the UI
  tokenEstimate: integer('token_estimate').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.laneId, table.position] })])
```

- 参考记录（`transcript`）在创建线程的事务里渲染并写入，之后只读；AI 摘要（`summary`）在
  压缩运行完成的事务里写入，线程第一条消息之前可被重新生成 / 编辑替换，之后只读。装配时一条主键范围查询取出
  （通常 0–3 行），不再读来源消息。
- `seed` 只放“按对话轮次带入”的区间；“作为参考记录带入”的轮次只存在于这里。
- `free_chat_lanes.seed_token_estimate` 改为两部分之和（轮次 + 参考记录），供携带预览
  与预算使用。

### 1.3.1 自动压缩

```ts
/** Rolling compaction checkpoints of one lane (01 §3.7). The newest active row is used. */
export const freeChatLaneCompactions = pgTable('free_chat_lane_compactions', {
  laneId: text('lane_id').notNull().references(() => freeChatLanes.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  upToOrder: integer('up_to_order').notNull(),        // last folded message
  foldedTurns: integer('folded_turns').notNull(),      // cumulative
  summary: text('summary').notNull(),
  tokenEstimate: integer('token_estimate').notNull(),
  trigger: text('trigger').$type<'auto' | 'overflow' | 'manual' | 'edit'>().notNull(),
  model: text('model'),
  runId: text('run_id'),
  status: text('status').$type<'active' | 'reverted'>().notNull().default('active'),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.laneId, table.seq] })])

/** Account-wide free-chat defaults; one row per account, created on first write. */
export const freeChatSettings = pgTable('free_chat_settings', {
  accountId: text('account_id').primaryKey().references(() => accounts.id),
  autoCompaction: jsonb('auto_compaction').$type<AutoCompaction>().notNull(),
  ...timestamps(),
})
```

- `free_chat_conversations.auto_compaction jsonb`、`free_chat_lanes.auto_compaction jsonb`：可空，
  `null` = 跟随上一层；生效值在装配时按 线程 → 对话 → 账户 → 内置默认（关闭）解析。
- 检查点只追加；编辑写 `trigger='edit'` 的新行，撤销把行置为 `reverted`。每线程保留最近 20 个，
  更早的在写入时滚动删除（运行详情里引用的检查点内容已在追踪 payload 中留档）。

### 1.4 产出物

```ts
export const freeChatOutputs = pgTable('free_chat_outputs', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  threadId: text('thread_id').notNull().references(() => chatThreads.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  content: text('content').notNull(),          // latest revision, for list preview and copy
  revision: integer('revision').notNull().default(1),
  charCount: integer('char_count').notNull(),
  sourceLaneId: text('source_lane_id'),
  sourceMessageId: text('source_message_id').references(() => chatMessages.id, { onDelete: 'set null' }),
  sourceVersion: integer('source_version'),
  sourceExcerpt: jsonb('source_excerpt').$type<{ start: number; end: number }>(),
  // A copy taken in when another conversation's output was referenced (01 §5); no FK, the origin may be purged.
  originOutputId: text('origin_output_id'),
  originThreadId: text('origin_thread_id'),
  originRevision: integer('origin_revision'),
  createdByUserId: text('created_by_user_id').references(() => users.id),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps(),
}, table => [
  index('free_chat_outputs_thread_idx').on(table.threadId, table.createdAt).where(sql`${table.deletedAt} is null`),
  uniqueIndex('free_chat_outputs_thread_name_uidx').on(table.threadId, sql`lower(${table.name})`).where(sql`${table.deletedAt} is null`),
  uniqueIndex('free_chat_outputs_thread_origin_uidx').on(table.threadId, table.originOutputId).where(sql`${table.originOutputId} is not null and ${table.deletedAt} is null`),
  index('free_chat_outputs_account_recent_idx').on(table.accountId, table.updatedAt).where(sql`${table.deletedAt} is null`),
])

export const freeChatOutputRevisions = pgTable('free_chat_output_revisions', {
  outputId: text('output_id').notNull().references(() => freeChatOutputs.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.outputId, table.revision] })])
```

收录时同时写 outputs（revision=1）与 revisions(1)。引用展开永远按
`(output_id, revision)` 读修订表（主键点查，可缓存）。

### 1.5 消息版本（通用，chat 模块拥有）

```ts
export const chatMessageVersions = pgTable('chat_message_versions', {
  messageId: text('message_id').notNull().references(() => chatMessages.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  accountId: text('account_id').notNull().references(() => accounts.id),
  parts: jsonb('parts').$type<ChatMessagePart[]>().notNull(),
  status: text('status').$type<ChatMessageStatus>().notNull(),
  /** Assistant versions: which user version produced this answer. */
  pairedUserVersion: integer('paired_user_version'),
  model: text('model'),
  runId: text('run_id'),
  tokenEstimate: integer('token_estimate').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.messageId, table.version] })])
```

存档只发生在“重新生成 / 编辑重发”时；当前版本始终在 `chat_message_parts`，
所以消息列表、上下文装配、WS 推送的读法一行不改。每条消息最多保留 10 个
版本，超出时丢弃最旧的非当前版本。

## 2. 改表

| 表 | 改动 | 用途 |
|---|---|---|
| `chat_threads` | `ChatThreadPurpose` 增加 `'free_chat'`；新增部分索引 `chat_threads_free_chat_recent_idx (account_id, status, last_message_at desc, id) where purpose='free_chat'` | 会话列表 keyset 分页 |
| `chat_messages` | `lane_id text`（FK → `free_chat_lanes`，cascade）；`preview text`（纯文本前 160 字）；`token_estimate integer not null default 0`；`selected_version integer not null default 1`；`version_count integer not null default 1`；部分索引 `chat_messages_lane_order_idx (thread_id, lane_id, order_index) where lane_id is not null` | 线程过滤与装配、大纲、token 预算、版本 |
| `chat_assistant_runs` | `model text`（本次运行覆盖模型，null = 跟随对话）；部分索引 `chat_assistant_runs_account_running_idx (account_id) where status='running'` | 换模型重试；每账户并发上限 |

`preview` 与 `token_estimate` 在消息写入（含流式完成落库）时由同一条 INSERT/UPDATE
写入，不新增语句。`preview` 对所有 chat 消息都写，画布对话的消息导航器也可以
改读它（不在本期范围）。

## 3. contracts

新目录 `packages/contracts/src/modules/free-chat/`：

| 文件 | 内容 |
|---|---|
| `preset.schemas.ts` | Pack / Preset / Revision、增删改、排序、`FreeChatPackExportSchema`（`version: 'mina.free-chat-pack.v1'`）、导入预览 |
| `conversation.schemas.ts` | Conversation 列表项（含 `running`、`unread`、`pinned`）、创建 / 更新、`FreeChatAccountEvent` |
| `compaction.schemas.ts` | `AutoCompactionSchema`（含 N、K 的取值约束）、检查点、设置 |
| `lane.schemas.ts` | `LaneCarrySchema`（none / inherit / recent / custom 判别联合）、`CarrySourceSchema`、`SeedRangeSchema`、`LaneReferenceSummarySchema`（不含正文）、Lane、创建线程请求、携带预览响应（轮次 / 参考记录各自的轮数与 token） |
| `output.schemas.ts` | Output、收录 / 更新、修订 |
| `outline.schemas.ts` | 大纲条目 |
| `context-budget.ts` | `estimateTokens(text)` 纯函数（CJK 按字、其余按 4 字符 / token），web 与 api 同一实现 |

chat contracts 的改动：`ChatThreadPurposeSchema` 加 `free_chat`；消息片段加
`ChatOutputRefPartSchema = { type: 'output_ref', outputId, revision, name }`、
`ChatCompressRequestPartSchema`（来源线程、轮数、篇幅、重点）、`ChatReferenceSummaryPartSchema`（摘要正文 + 统计）；
agent contracts 的 `ChainKeySchema` 加 `'conversation.free'`、`'conversation.compact'`；
`ChatMessageSchema` 加 `laneId?`、`selectedVersion`、`versionCount`；
`ListChatMessagesQuerySchema` 加 `laneId?`、`aroundOrder?`（跳转到未加载的消息）。

上限常量放在 `free-chat/limits.ts`，前后端共享（05 §6）。

## 4. REST

全部挂在 `/api/free-chat`，路由只做 HTTP；每个处理函数先以
`(accountId, conversationId)` 断言对话归属且 `purpose='free_chat'`。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/conversations?cursor&limit` | keyset：`(last_message_at, id)` 倒序；首页附带置顶项 |
| POST | `/conversations` | `{ packId?, presetId?, model?, message? }` → 建对话 + 线程 1；带首条消息时同事务入队 |
| GET | `/conversations/:id` | 对话 + 线程列表 + 当前线程 + 产出物列表（一次拿齐首屏） |
| PATCH | `/conversations/:id` | 改名 / 置顶 / 模型 / 提示词集 / `read: true` / `autoCompaction`（`null` 跟随账户） |
| DELETE | `/conversations/:id` | 软删；`POST /conversations/:id/restore` 撤销 |
| GET | `/conversations/:id/messages?laneId&cursor&aroundOrder&limit` | 复用 chat 分页，按 `order_index` |
| POST | `/conversations/:id/messages` | `{ laneId, parts, clientMessageId }`；`laneId` 必须等于 `active_lane_id` 或显式切换 |
| POST | `/conversations/:id/messages/:messageId/regenerate` | `{ model? }` |
| POST | `/conversations/:id/messages/:messageId/edit` | `{ parts }`；非最新一轮返回 `422 FREE_CHAT_EDIT_NOT_LATEST`，前端改走“在新线程继续” |
| PUT | `/conversations/:id/messages/:messageId/version` | `{ version }` |
| POST | `/conversations/:id/messages/:messageId/cancel` | 委托现有取消 |
| GET | `/conversations/:id/messages/:messageId/versions` | 版本元数据（不含正文）+ 按需取单个版本 |
| GET | `/conversations/:id/outline?laneId` | 大纲（05 §2.4）；附每个线程段的条数、产出物数，供收起行使用 |
| POST | `/conversations/:id/lanes` | `{ presetId?, name?, carry, fromMessageId?, firstMessage? }` |
| POST | `/conversations/:id/lanes/carry-preview` | body = `{ presetId, carry }`；返回每个来源的默认带入方式、轮数与 token 估算；带 `compress` 时另返回待压缩的输入 token 与预计摘要篇幅（只读元数据，不写库） |
| GET | `/conversations/:id/lanes/:laneId/carry` | 线程的携带详情：来源、方式、参考记录正文（隐藏包线程的参考记录同样只来自消息，可见） |
| PATCH | `/conversations/:id/lanes/:laneId` | 改名 |
| POST | `/conversations/:id/lanes/:laneId/summary/regenerate` | `{ model?, detail?, focus? }`，仅线程第一条消息之前 |
| PUT | `/conversations/:id/lanes/:laneId/summary` | `{ text }` 手动编辑摘要，仅线程第一条消息之前 |
| POST | `/conversations/:id/lanes/:laneId/summary/skip` | 不等了，改为原文带入 |
| PATCH | `/conversations/:id/lanes/:laneId` 的 `autoCompaction` 字段 | 线程级覆盖（`null` 跟随对话） |
| GET | `/conversations/:id/lanes/:laneId/compactions` | 检查点列表（不含正文）；`/:seq` 取正文 |
| PUT | `/conversations/:id/lanes/:laneId/compactions/latest` | `{ summary }` 编辑最新摘要（写新检查点） |
| POST | `/conversations/:id/lanes/:laneId/compactions/latest/revert` | 撤销最新一次压缩 |
| POST | `/conversations/:id/lanes/:laneId/compact` | 立即压缩（可见卡片，01 §3.7） |
| GET / PUT | `/settings` | 账户默认（含 `autoCompaction`） |
| POST | `/conversations/:id/lanes/:laneId/activate` | 切回已有线程 |
| GET / POST | `/conversations/:id/outputs` | 列表 / 收录 `{ name, sourceMessageId, excerpt? }` |
| GET / PATCH / DELETE | `/conversations/:id/outputs/:outputId` | 详情 / 改名改正文 / 软删 |
| GET | `/conversations/:id/outputs/:outputId/revisions` | 修订列表 |
| GET | `/outputs?q=&exclude=&limit=` | 账户内其他对话的产出物（按名称搜索、按更新时间倒序；来源仍在的副本不列出） |
| GET | `/outputs/:outputId` | 账户内任一未删除对话的产出物详情（只读） |
| GET / POST | `/packs` | 提示词集列表（含提示词摘要，不含提示词正文）/ 新建 |
| PATCH / DELETE | `/packs/:packId` | |
| PUT | `/packs/order`、`/packs/:packId/presets/order` | 拖拽排序 |
| POST | `/packs/:packId/presets` | |
| GET / PATCH / DELETE | `/presets/:presetId` | 详情含正文 |
| POST | `/presets/:presetId/duplicate` | 复制一条提示词（可跨提示词集） |
| GET | `/packs/:packId/export` | 导出 JSON |
| POST | `/packs/import/preview`、`/packs/import` | 导入预览 / 导入为新提示词集 |

新路由必须同步手写进 `apps/api/src/client.ts` 的 `ClientSchema`。

错误码（`HttpError` + `messageKey`）：`FREE_CHAT_NOT_FOUND`、`FREE_CHAT_LANE_NOT_FOUND`、
`FREE_CHAT_RUN_IN_PROGRESS`、`FREE_CHAT_EDIT_NOT_LATEST`、`FREE_CHAT_OUTPUT_NAME_TAKEN`、
`FREE_CHAT_OUTPUT_UNAVAILABLE`、`FREE_CHAT_LIMIT_REACHED`（params：`limit`、`kind`）、
`FREE_CHAT_CONTEXT_TOO_LARGE`（本轮自身 + 引用就超出模型窗口）、`FREE_CHAT_LANE_PREPARING`、
`FREE_CHAT_SUMMARY_FROZEN`、`FREE_CHAT_PACK_IMPORT_INVALID`。

## 5. 导入导出格式

```json
{
  "version": "mina.free-chat-pack.v1",
  "pack": { "name": "短剧开发", "description": "" },
  "presets": [
    { "name": "编剧顾问", "summary": "结构与人物", "systemPrompt": "…" }
  ]
}
```

- zod 校验 + 上限（单库 ≤ 50 组、字段长度同 05 §6）；未知字段忽略（`passthrough`）。
- 导入预览返回：提示词数量、名称与字数、超限项、与现有提示词集重名提示（重名时自动加
  “（导入）”后缀，不拦截）。
- 市场壳包与 `market_hidden` 包不可导出（`403 FREE_CHAT_PACK_NOT_EXPORTABLE`）。

## 6. WebSocket

| 通道 | 路径 | 事件 |
|---|---|---|
| 会话内（复用） | `/api/chat/threads/:threadId/events` | `chat.message.created/updated/delta/snapshot`、`chat.run.step`、`chat.thread.updated`；新增 `free_chat.lane.created`、`free_chat.lane.updated`、`free_chat.output.changed`、`free_chat.conversation.active_lane` |
| 账户级（新） | `/api/free-chat/events` | `free_chat.conversation.upserted`（列表项全量：标题、`lastMessageAt`、`running`、`unread`、`pinned`）、`free_chat.conversation.removed` |

账户级通道在 Redis 桥接下按 `free-chat:account:{accountId}` 频道跨副本扇出；浏览器
Cookie 认证、校验 `MINA_ALLOWED_ORIGIN`（同现有 WS 规范）。
