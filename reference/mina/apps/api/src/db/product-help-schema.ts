/**
 * The help assistant's own tables (docs/design/assistants/02 §5). Content is
 * revised, released as an immutable manifest and switched by one pointer;
 * conversations belong to the account that asked.
 */
import { sql } from 'drizzle-orm'
import { check, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, unique } from 'drizzle-orm/pg-core'
import type {
  HelpActivity, HelpArea, HelpContext, HelpLocale, HelpMessagePart, HelpRetrieval, HelpUnavailable,
} from '@mina/contracts/modules/product-help'

import { accounts } from './schema'

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()

export const helpArticles = pgTable('help_articles', {
  id: text('id').primaryKey(),
  key: text('key').notNull(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
  createdBy: text('created_by'),
  createdAt: createdAt(),
}, t => [unique('help_articles_key_unique').on(t.key)])

export const helpArticleRevisions = pgTable('help_article_revisions', {
  id: text('id').primaryKey(),
  articleId: text('article_id').notNull().references(() => helpArticles.id, { onDelete: 'cascade' }),
  locale: text('locale').$type<HelpLocale>().notNull(),
  version: integer('version').notNull(),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  body: text('body').notNull(),
  areas: jsonb('areas').$type<HelpArea[]>().notNull(),
  contentHash: text('content_hash').notNull(),
  createdBy: text('created_by'),
  createdAt: createdAt(),
}, t => [
  unique('help_article_revisions_version_unique').on(t.articleId, t.locale, t.version),
  check('help_article_revisions_locale_check', sql`${t.locale} in ('zh-Hans', 'en')`),
])

export const helpSettingsRevisions = pgTable('help_settings_revisions', {
  id: text('id').primaryKey(),
  version: integer('version').notNull(),
  prompts: jsonb('prompts').$type<Partial<Record<HelpLocale, string>>>().notNull(),
  recommendedModel: text('recommended_model'),
  suggestions: jsonb('suggestions').$type<Record<string, string[]>>().notNull(),
  createdBy: text('created_by'),
  createdAt: createdAt(),
}, t => [unique('help_settings_revisions_version_unique').on(t.version)])

export const helpEmbeddingSpaces = pgTable('help_embedding_spaces', {
  id: text('id').primaryKey(),
  model: text('model').notNull(),
  dimensions: integer('dimensions').notNull(),
  createdAt: createdAt(),
}, t => [unique('help_embedding_spaces_model_unique').on(t.model, t.dimensions)])

/** The platform's embedding choice: one active space, and a pending one while its index is built. */
export const helpVectorSettings = pgTable('help_vector_settings', {
  id: text('id').primaryKey(),
  embeddingModel: text('embedding_model'),
  dimensions: integer('dimensions'),
  activeSpaceId: text('active_space_id').references(() => helpEmbeddingSpaces.id),
  pendingSpaceId: text('pending_space_id').references(() => helpEmbeddingSpaces.id),
  revision: integer('revision').notNull().default(0),
  updatedAt: updatedAt(),
}, t => [check('help_vector_settings_singleton_check', sql`${t.id} = 'platform'`)])

export const helpReleases = pgTable('help_releases', {
  id: text('id').primaryKey(),
  sequence: integer('sequence').notNull(),
  manifest: jsonb('manifest').$type<{ articleRevisionIds: string[]; settingsRevisionId: string | null }>().notNull(),
  manifestHash: text('manifest_hash').notNull(),
  createdBy: text('created_by'),
  createdAt: createdAt(),
}, t => [unique('help_releases_sequence_unique').on(t.sequence)])

export const helpActiveRelease = pgTable('help_active_release', {
  id: text('id').primaryKey(),
  releaseId: text('release_id').notNull().references(() => helpReleases.id),
  revision: integer('revision').notNull(),
  updatedAt: updatedAt(),
}, t => [check('help_active_release_singleton_check', sql`${t.id} = 'platform'`)])

/** A release cut into sections by heading; immutable with its release. */
export const helpSections = pgTable('help_sections', {
  id: text('id').primaryKey(),
  releaseId: text('release_id').notNull().references(() => helpReleases.id, { onDelete: 'cascade' }),
  articleRevisionId: text('article_revision_id').notNull().references(() => helpArticleRevisions.id),
  articleKey: text('article_key').notNull(),
  locale: text('locale').$type<HelpLocale>().notNull(),
  title: text('title').notNull(),
  headingPath: jsonb('heading_path').$type<string[]>().notNull(),
  body: text('body').notNull(),
  areas: jsonb('areas').$type<HelpArea[]>().notNull(),
  position: integer('position').notNull(),
  contentHash: text('content_hash').notNull(),
}, t => [index('help_sections_release_idx').on(t.releaseId, t.locale, t.articleKey, t.position)])

/** Keyed by section content, so an unchanged section is never embedded twice in a space. */
export const helpEmbeddings = pgTable('help_embeddings', {
  spaceId: text('space_id').notNull().references(() => helpEmbeddingSpaces.id, { onDelete: 'cascade' }),
  contentHash: text('content_hash').notNull(),
  vector: real('vector').array().notNull(),
  createdAt: createdAt(),
}, t => [primaryKey({ name: 'help_embeddings_pkey', columns: [t.spaceId, t.contentHash] })])

export const helpIndexBuilds = pgTable('help_index_builds', {
  releaseId: text('release_id').notNull().references(() => helpReleases.id, { onDelete: 'cascade' }),
  spaceId: text('space_id').notNull().references(() => helpEmbeddingSpaces.id, { onDelete: 'cascade' }),
  status: text('status').$type<'queued' | 'building' | 'ready' | 'failed'>().notNull(),
  attempts: integer('attempts').notNull().default(0),
  sections: integer('sections').notNull().default(0),
  embedded: integer('embedded').notNull().default(0),
  nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  lastErrorCode: text('last_error_code'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  primaryKey({ name: 'help_index_builds_pkey', columns: [t.releaseId, t.spaceId] }),
  check('help_index_builds_status_check', sql`${t.status} in ('queued', 'building', 'ready', 'failed')`),
  index('help_index_builds_due_idx').on(t.status, t.nextRetryAt),
])

export const helpConversations = pgTable('help_conversations', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(),
  title: text('title').notNull(),
  model: text('model'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [index('help_conversations_account_idx').on(t.accountId, t.updatedAt)])

export const helpMessages = pgTable('help_messages', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id').notNull().references(() => helpConversations.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull(),
  position: integer('position').notNull(),
  role: text('role').$type<'user' | 'assistant'>().notNull(),
  parts: jsonb('parts').$type<HelpMessagePart[]>().notNull(),
  context: jsonb('context').$type<HelpContext>(),
  status: text('status').$type<'streaming' | 'complete' | 'failed' | 'cancelled'>().notNull(),
  mode: text('mode').$type<'agent' | 'search'>(),
  model: text('model'),
  releaseId: text('release_id').references(() => helpReleases.id, { onDelete: 'set null' }),
  retrieval: jsonb('retrieval').$type<HelpRetrieval>(),
  unavailable: jsonb('unavailable').$type<HelpUnavailable>(),
  activities: jsonb('activities').$type<HelpActivity[]>(),
  usage: jsonb('usage').$type<{ inputTokens?: number; outputTokens?: number; credentialSource?: 'system' | 'user' }>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('help_messages_position_unique').on(t.conversationId, t.position),
  check('help_messages_role_check', sql`${t.role} in ('user', 'assistant')`),
  index('help_messages_created_idx').on(t.createdAt),
])

/** Older turns folded into a summary when a conversation outgrows the model's window; shown, never silent. */
export const helpCompactions = pgTable('help_compactions', {
  conversationId: text('conversation_id').notNull().references(() => helpConversations.id, { onDelete: 'cascade' }),
  throughPosition: integer('through_position').notNull(),
  throughMessageId: text('through_message_id').notNull(),
  summary: text('summary').notNull(),
  createdAt: createdAt(),
}, t => [primaryKey({ name: 'help_compactions_pkey', columns: [t.conversationId, t.throughPosition] })])

export const helpFeedback = pgTable('help_feedback', {
  messageId: text('message_id').primaryKey().references(() => helpMessages.id, { onDelete: 'cascade' }),
  accountId: text('account_id').notNull(),
  rating: text('rating').$type<'up' | 'down'>().notNull(),
  note: text('note'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [index('help_feedback_rating_idx').on(t.rating, t.updatedAt)])

/** Every model and embedding call the assistant makes, for billing idempotency and diagnosis. */
export const helpModelCalls = pgTable('help_model_calls', {
  id: text('id').primaryKey(),
  accountId: text('account_id'),
  conversationId: text('conversation_id'),
  messageId: text('message_id'),
  purpose: text('purpose').$type<'answer' | 'compaction' | 'title' | 'query_embedding' | 'index_embedding'>().notNull(),
  credentialSource: text('credential_source').$type<'system' | 'user'>().notNull(),
  providerName: text('provider_name').notNull(),
  modelId: text('model_id'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  chargedCredits: real('charged_credits'),
  errorCode: text('error_code'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, t => [index('help_model_calls_started_idx').on(t.startedAt), index('help_model_calls_message_idx').on(t.messageId)])
