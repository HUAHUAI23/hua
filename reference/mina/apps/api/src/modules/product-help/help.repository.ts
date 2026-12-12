/** Persistence of help content, its releases and index, and the conversations people have with it. */
import { and, asc, count, desc, eq, gte, inArray, isNull, lte, max, or, sql } from 'drizzle-orm'
import type { HelpActivity, HelpArea, HelpContext, HelpLocale, HelpMessagePart, HelpRetrieval, HelpUnavailable } from '@mina/contracts/modules/product-help'

import type { MinaDbClient } from '../../db/client'
import {
  helpActiveRelease, helpArticleRevisions, helpArticles, helpCompactions, helpConversations, helpEmbeddingSpaces,
  helpEmbeddings, helpFeedback, helpIndexBuilds, helpMessages, helpModelCalls, helpReleases, helpSections,
  helpSettingsRevisions, helpVectorSettings,
} from '../../db/schema'

export type ArticleRow = typeof helpArticles.$inferSelect
export type RevisionRow = typeof helpArticleRevisions.$inferSelect
export type SettingsRow = typeof helpSettingsRevisions.$inferSelect
export type ReleaseRow = typeof helpReleases.$inferSelect
export type SectionRow = typeof helpSections.$inferSelect
export type SpaceRow = typeof helpEmbeddingSpaces.$inferSelect
export type BuildRow = typeof helpIndexBuilds.$inferSelect
export type VectorSettingsRow = typeof helpVectorSettings.$inferSelect
export type ConversationRow = typeof helpConversations.$inferSelect
export type MessageRow = typeof helpMessages.$inferSelect
export type CompactionRow = typeof helpCompactions.$inferSelect

const PLATFORM = 'platform'

export interface MessagePatch {
  parts?: HelpMessagePart[]
  status?: MessageRow['status']
  mode?: 'agent' | 'search'
  model?: string | null
  retrieval?: HelpRetrieval | null
  unavailable?: HelpUnavailable | null
  activities?: HelpActivity[]
  usage?: MessageRow['usage']
}

export class HelpRepository {
  constructor(private readonly db: MinaDbClient) {}

  /* ---------- articles ---------- */

  async listArticles(): Promise<{ article: ArticleRow; latest: RevisionRow[] }[]> {
    const articles = await this.db.select().from(helpArticles).orderBy(asc(helpArticles.key))
    if (!articles.length) return []
    const latest = await this.db.select().from(helpArticleRevisions)
      .where(sql`(${helpArticleRevisions.articleId}, ${helpArticleRevisions.locale}, ${helpArticleRevisions.version}) in (
        select article_id, locale, max(version) from help_article_revisions group by article_id, locale)`)
    return articles.map(article => ({ article, latest: latest.filter(revision => revision.articleId === article.id) }))
  }

  async findArticle(id: string): Promise<ArticleRow | undefined> {
    const [row] = await this.db.select().from(helpArticles).where(eq(helpArticles.id, id))
    return row
  }

  async findArticleByKey(key: string): Promise<ArticleRow | undefined> {
    const [row] = await this.db.select().from(helpArticles).where(eq(helpArticles.key, key))
    return row
  }

  /** `false` when the key is taken. */
  async createArticle(row: { id: string; key: string; createdBy: string | null }): Promise<boolean> {
    const inserted = await this.db.insert(helpArticles).values(row).onConflictDoNothing().returning({ id: helpArticles.id })
    return inserted.length > 0
  }

  async setArchived(id: string, archived: boolean): Promise<void> {
    await this.db.update(helpArticles).set({ archivedAt: archived ? new Date() : null }).where(eq(helpArticles.id, id))
  }

  async latestRevision(articleId: string, locale: HelpLocale): Promise<RevisionRow | undefined> {
    const [row] = await this.db.select().from(helpArticleRevisions)
      .where(and(eq(helpArticleRevisions.articleId, articleId), eq(helpArticleRevisions.locale, locale)))
      .orderBy(desc(helpArticleRevisions.version)).limit(1)
    return row
  }

  /** `false` when another edit took this version first. */
  async insertRevision(row: typeof helpArticleRevisions.$inferInsert): Promise<boolean> {
    const inserted = await this.db.insert(helpArticleRevisions).values(row).onConflictDoNothing().returning({ id: helpArticleRevisions.id })
    return inserted.length > 0
  }

  async revisions(ids: readonly string[]): Promise<RevisionRow[]> {
    if (!ids.length) return []
    return this.db.select().from(helpArticleRevisions).where(inArray(helpArticleRevisions.id, [...ids]))
  }

  async revisionsWithKeys(ids: readonly string[]): Promise<{ key: string; revision: RevisionRow }[]> {
    if (!ids.length) return []
    const rows = await this.db.select({ key: helpArticles.key, revision: helpArticleRevisions }).from(helpArticleRevisions)
      .innerJoin(helpArticles, eq(helpArticles.id, helpArticleRevisions.articleId))
      .where(inArray(helpArticleRevisions.id, [...ids]))
    return rows
  }

  /** The newest revision of every article not archived, in every locale: what publishing now would release. */
  async draftRevisions(): Promise<{ key: string; revision: RevisionRow }[]> {
    const rows = await this.listArticles()
    return rows.filter(row => !row.article.archivedAt).flatMap(row => row.latest.map(revision => ({ key: row.article.key, revision })))
  }

  /* ---------- settings ---------- */

  async latestSettings(): Promise<SettingsRow | undefined> {
    const [row] = await this.db.select().from(helpSettingsRevisions).orderBy(desc(helpSettingsRevisions.version)).limit(1)
    return row
  }

  async findSettings(id: string): Promise<SettingsRow | undefined> {
    const [row] = await this.db.select().from(helpSettingsRevisions).where(eq(helpSettingsRevisions.id, id))
    return row
  }

  async insertSettings(row: typeof helpSettingsRevisions.$inferInsert): Promise<boolean> {
    const inserted = await this.db.insert(helpSettingsRevisions).values(row).onConflictDoNothing().returning({ id: helpSettingsRevisions.id })
    return inserted.length > 0
  }

  /* ---------- releases ---------- */

  async listReleases(limit = 50): Promise<ReleaseRow[]> {
    return this.db.select().from(helpReleases).orderBy(desc(helpReleases.sequence)).limit(limit)
  }

  async findRelease(id: string): Promise<ReleaseRow | undefined> {
    const [row] = await this.db.select().from(helpReleases).where(eq(helpReleases.id, id))
    return row
  }

  async active(): Promise<{ releaseId: string; revision: number } | undefined> {
    const [row] = await this.db.select().from(helpActiveRelease).where(eq(helpActiveRelease.id, PLATFORM))
    return row ? { releaseId: row.releaseId, revision: row.revision } : undefined
  }

  /**
   * Writes a release with its sections and points the platform at it, all or nothing. The pointer
   * moves only from `expectedRevision`; `false` means someone else published or rolled back first.
   */
  async publish(input: { release: Omit<typeof helpReleases.$inferInsert, 'sequence'>; sections: (typeof helpSections.$inferInsert)[]; expectedRevision: number }): Promise<boolean> {
    return this.db.transaction(async tx => {
      const [{ next } = { next: 1 }] = await tx.select({ next: sql<number>`coalesce(max(${helpReleases.sequence}), 0) + 1` }).from(helpReleases)
      await tx.insert(helpReleases).values({ ...input.release, sequence: Number(next) })
      for (let i = 0; i < input.sections.length; i += 500) await tx.insert(helpSections).values(input.sections.slice(i, i + 500))
      // A conflict throws, and the release goes with the rolled-back transaction.
      await this.movePointer(tx, input.expectedRevision, input.release.id)
      return true
    }).catch(error => {
      // Two publishes at once: one takes the sequence (or the pointer) and the other loses cleanly.
      if (error instanceof PointerConflict || uniqueViolation(error)) return false
      throw error
    })
  }

  /** Points the platform at an earlier release; nothing else changes. */
  async activate(releaseId: string, expectedRevision: number): Promise<boolean> {
    return this.db.transaction(tx => this.movePointer(tx, expectedRevision, releaseId)).catch(error => {
      if (error instanceof PointerConflict) return false
      throw error
    })
  }

  private async movePointer(tx: Parameters<Parameters<MinaDbClient['transaction']>[0]>[0], expectedRevision: number, releaseId: string): Promise<boolean> {
    if (expectedRevision === 0) {
      const inserted = await tx.insert(helpActiveRelease).values({ id: PLATFORM, releaseId, revision: 1 }).onConflictDoNothing().returning({ id: helpActiveRelease.id })
      if (!inserted.length) throw new PointerConflict()
      return true
    }
    const updated = await tx.update(helpActiveRelease).set({ releaseId, revision: expectedRevision + 1, updatedAt: new Date() })
      .where(and(eq(helpActiveRelease.id, PLATFORM), eq(helpActiveRelease.revision, expectedRevision))).returning({ id: helpActiveRelease.id })
    if (!updated.length) throw new PointerConflict()
    return true
  }

  async sections(releaseId: string): Promise<SectionRow[]> {
    return this.db.select().from(helpSections).where(eq(helpSections.releaseId, releaseId))
      .orderBy(asc(helpSections.locale), asc(helpSections.articleKey), asc(helpSections.position))
  }

  async sectionCount(releaseId: string): Promise<number> {
    const [row] = await this.db.select({ n: count() }).from(helpSections).where(eq(helpSections.releaseId, releaseId))
    return Number(row?.n ?? 0)
  }

  /* ---------- vectors ---------- */

  async vectorSettings(): Promise<VectorSettingsRow | undefined> {
    const [row] = await this.db.select().from(helpVectorSettings).where(eq(helpVectorSettings.id, PLATFORM))
    return row
  }

  async saveVectorSettings(input: { embeddingModel: string | null; dimensions: number | null; pendingSpaceId: string | null; activeSpaceId?: string | null; expectedRevision: number }): Promise<boolean> {
    const values = {
      embeddingModel: input.embeddingModel, dimensions: input.dimensions, pendingSpaceId: input.pendingSpaceId,
      ...(input.activeSpaceId !== undefined ? { activeSpaceId: input.activeSpaceId } : {}),
    }
    if (input.expectedRevision === 0) {
      const inserted = await this.db.insert(helpVectorSettings).values({ id: PLATFORM, ...values, revision: 1 }).onConflictDoNothing().returning({ id: helpVectorSettings.id })
      return inserted.length > 0
    }
    const updated = await this.db.update(helpVectorSettings).set({ ...values, revision: input.expectedRevision + 1, updatedAt: new Date() })
      .where(and(eq(helpVectorSettings.id, PLATFORM), eq(helpVectorSettings.revision, input.expectedRevision))).returning({ id: helpVectorSettings.id })
    return updated.length > 0
  }

  /** The pending space takes over once its index of the active release is ready. */
  async promotePendingSpace(spaceId: string): Promise<boolean> {
    const updated = await this.db.update(helpVectorSettings)
      .set({ activeSpaceId: spaceId, pendingSpaceId: null, revision: sql`${helpVectorSettings.revision} + 1`, updatedAt: new Date() })
      .where(and(eq(helpVectorSettings.id, PLATFORM), eq(helpVectorSettings.pendingSpaceId, spaceId))).returning({ id: helpVectorSettings.id })
    return updated.length > 0
  }

  async ensureSpace(id: string, model: string, dimensions: number): Promise<SpaceRow> {
    await this.db.insert(helpEmbeddingSpaces).values({ id, model, dimensions }).onConflictDoNothing()
    const [row] = await this.db.select().from(helpEmbeddingSpaces).where(and(eq(helpEmbeddingSpaces.model, model), eq(helpEmbeddingSpaces.dimensions, dimensions)))
    return row!
  }

  async spaces(ids: readonly string[]): Promise<SpaceRow[]> {
    if (!ids.length) return []
    return this.db.select().from(helpEmbeddingSpaces).where(inArray(helpEmbeddingSpaces.id, [...ids]))
  }

  async embeddings(spaceId: string, hashes: readonly string[]): Promise<Map<string, number[]>> {
    const result = new Map<string, number[]>()
    for (let i = 0; i < hashes.length; i += 1000) {
      const rows = await this.db.select({ hash: helpEmbeddings.contentHash, vector: helpEmbeddings.vector }).from(helpEmbeddings)
        .where(and(eq(helpEmbeddings.spaceId, spaceId), inArray(helpEmbeddings.contentHash, hashes.slice(i, i + 1000))))
      for (const row of rows) result.set(row.hash, row.vector)
    }
    return result
  }

  async insertEmbeddings(spaceId: string, entries: ReadonlyArray<{ hash: string; vector: number[] }>): Promise<void> {
    if (!entries.length) return
    await this.db.insert(helpEmbeddings).values(entries.map(entry => ({ spaceId, contentHash: entry.hash, vector: entry.vector }))).onConflictDoNothing()
  }

  /* ---------- index builds ---------- */

  async queueBuild(releaseId: string, spaceId: string, sections: number): Promise<void> {
    await this.db.insert(helpIndexBuilds).values({ releaseId, spaceId, status: 'queued', sections }).onConflictDoNothing()
  }

  async build(releaseId: string, spaceId: string): Promise<BuildRow | undefined> {
    const [row] = await this.db.select().from(helpIndexBuilds).where(and(eq(helpIndexBuilds.releaseId, releaseId), eq(helpIndexBuilds.spaceId, spaceId)))
    return row
  }

  async builds(releaseIds: readonly string[]): Promise<BuildRow[]> {
    if (!releaseIds.length) return []
    return this.db.select().from(helpIndexBuilds).where(inArray(helpIndexBuilds.releaseId, [...releaseIds])).orderBy(desc(helpIndexBuilds.updatedAt))
  }

  /** Takes one due build for `leaseMs`: queued, failed and due for retry, or a building one whose worker died. */
  async claimBuild(now: Date, leaseMs: number, maxAttempts: number): Promise<BuildRow | undefined> {
    const due = or(
      eq(helpIndexBuilds.status, 'queued'),
      and(eq(helpIndexBuilds.status, 'failed'), lte(helpIndexBuilds.nextRetryAt, now), sql`${helpIndexBuilds.attempts} < ${maxAttempts}`),
      and(eq(helpIndexBuilds.status, 'building'), lte(helpIndexBuilds.leaseUntil, now)),
    )
    return this.db.transaction(async tx => {
      const [candidate] = await tx.select().from(helpIndexBuilds).where(due).orderBy(asc(helpIndexBuilds.updatedAt)).limit(1).for('update', { skipLocked: true })
      if (!candidate) return undefined
      const [claimed] = await tx.update(helpIndexBuilds)
        .set({ status: 'building', attempts: candidate.attempts + 1, leaseUntil: new Date(now.getTime() + leaseMs), updatedAt: now })
        .where(and(eq(helpIndexBuilds.releaseId, candidate.releaseId), eq(helpIndexBuilds.spaceId, candidate.spaceId))).returning()
      return claimed
    })
  }

  async updateBuild(releaseId: string, spaceId: string, patch: Partial<Pick<BuildRow, 'status' | 'embedded' | 'sections' | 'nextRetryAt' | 'leaseUntil' | 'lastErrorCode' | 'attempts'>>): Promise<void> {
    await this.db.update(helpIndexBuilds).set({ ...patch, updatedAt: new Date() })
      .where(and(eq(helpIndexBuilds.releaseId, releaseId), eq(helpIndexBuilds.spaceId, spaceId)))
  }

  /* ---------- conversations ---------- */

  async listConversations(accountId: string, limit = 30): Promise<ConversationRow[]> {
    return this.db.select().from(helpConversations).where(eq(helpConversations.accountId, accountId))
      .orderBy(desc(helpConversations.updatedAt)).limit(limit)
  }

  async findConversation(accountId: string, id: string): Promise<ConversationRow | undefined> {
    const [row] = await this.db.select().from(helpConversations).where(and(eq(helpConversations.id, id), eq(helpConversations.accountId, accountId)))
    return row
  }

  async createConversation(row: typeof helpConversations.$inferInsert): Promise<ConversationRow> {
    const [created] = await this.db.insert(helpConversations).values(row).returning()
    return created!
  }

  async updateConversation(accountId: string, id: string, patch: { title?: string; model?: string | null }): Promise<ConversationRow | undefined> {
    const [row] = await this.db.update(helpConversations).set({ ...patch, updatedAt: new Date() })
      .where(and(eq(helpConversations.id, id), eq(helpConversations.accountId, accountId))).returning()
    return row
  }

  async deleteConversation(accountId: string, id: string): Promise<boolean> {
    const deleted = await this.db.delete(helpConversations).where(and(eq(helpConversations.id, id), eq(helpConversations.accountId, accountId))).returning({ id: helpConversations.id })
    return deleted.length > 0
  }

  async messages(conversationId: string): Promise<MessageRow[]> {
    return this.db.select().from(helpMessages).where(eq(helpMessages.conversationId, conversationId)).orderBy(asc(helpMessages.position))
  }

  async findMessage(accountId: string, id: string): Promise<MessageRow | undefined> {
    const [row] = await this.db.select().from(helpMessages).where(and(eq(helpMessages.id, id), eq(helpMessages.accountId, accountId)))
    return row
  }

  /** Appends messages at the end of a conversation, in order, in one transaction. */
  async appendMessages(conversationId: string, rows: Array<Omit<typeof helpMessages.$inferInsert, 'position' | 'conversationId'>>): Promise<MessageRow[]> {
    return this.db.transaction(async tx => {
      // Serialises appends to one conversation; positions stay dense and ordered.
      await tx.select({ id: helpConversations.id }).from(helpConversations).where(eq(helpConversations.id, conversationId)).for('update')
      const [{ last } = { last: 0 }] = await tx.select({ last: max(helpMessages.position) }).from(helpMessages).where(eq(helpMessages.conversationId, conversationId))
      const created: MessageRow[] = []
      for (const [index, row] of rows.entries()) {
        const [inserted] = await tx.insert(helpMessages).values({ ...row, conversationId, position: Number(last ?? 0) + index + 1 }).returning()
        created.push(inserted!)
      }
      await tx.update(helpConversations).set({ updatedAt: new Date() }).where(eq(helpConversations.id, conversationId))
      return created
    })
  }

  /** Writes a turn still in progress; `false` once it is no longer streaming (cancelled elsewhere). */
  async updateStreamingMessage(id: string, patch: MessagePatch): Promise<boolean> {
    const updated = await this.db.update(helpMessages).set({ ...patch, updatedAt: new Date() })
      .where(and(eq(helpMessages.id, id), eq(helpMessages.status, 'streaming'))).returning({ id: helpMessages.id })
    return updated.length > 0
  }

  /** The last write of a turn that was cancelled: its partial answer is kept. */
  async updateMessage(id: string, patch: MessagePatch): Promise<MessageRow | undefined> {
    const [row] = await this.db.update(helpMessages).set({ ...patch, updatedAt: new Date() }).where(eq(helpMessages.id, id)).returning()
    return row
  }

  async cancelMessage(accountId: string, id: string): Promise<boolean> {
    const updated = await this.db.update(helpMessages).set({ status: 'cancelled', updatedAt: new Date() })
      .where(and(eq(helpMessages.id, id), eq(helpMessages.accountId, accountId), eq(helpMessages.status, 'streaming'))).returning({ id: helpMessages.id })
    return updated.length > 0
  }

  async compactions(conversationId: string): Promise<CompactionRow[]> {
    return this.db.select().from(helpCompactions).where(eq(helpCompactions.conversationId, conversationId)).orderBy(asc(helpCompactions.throughPosition))
  }

  async insertCompaction(row: typeof helpCompactions.$inferInsert): Promise<void> {
    await this.db.insert(helpCompactions).values(row).onConflictDoNothing()
  }

  /* ---------- feedback ---------- */

  async ratings(messageIds: readonly string[]): Promise<Map<string, 'up' | 'down'>> {
    if (!messageIds.length) return new Map()
    const rows = await this.db.select({ id: helpFeedback.messageId, rating: helpFeedback.rating }).from(helpFeedback).where(inArray(helpFeedback.messageId, [...messageIds]))
    return new Map(rows.map(row => [row.id, row.rating]))
  }

  async saveFeedback(accountId: string, messageId: string, rating: 'up' | 'down' | null, note: string | undefined): Promise<void> {
    if (rating === null) {
      await this.db.delete(helpFeedback).where(and(eq(helpFeedback.messageId, messageId), eq(helpFeedback.accountId, accountId)))
      return
    }
    await this.db.insert(helpFeedback).values({ messageId, accountId, rating, note: note ?? null })
      .onConflictDoUpdate({ target: helpFeedback.messageId, set: { rating, note: note ?? null, updatedAt: new Date() } })
  }

  async feedback(rating: 'up' | 'down', limit = 100): Promise<Array<{ feedback: typeof helpFeedback.$inferSelect; answer: MessageRow; question: MessageRow | undefined }>> {
    const rows = await this.db.select({ feedback: helpFeedback, answer: helpMessages }).from(helpFeedback)
      .innerJoin(helpMessages, eq(helpMessages.id, helpFeedback.messageId))
      .where(eq(helpFeedback.rating, rating)).orderBy(desc(helpFeedback.updatedAt)).limit(limit)
    if (!rows.length) return []
    const questions = await this.db.select().from(helpMessages).where(or(...rows.map(row => and(
      eq(helpMessages.conversationId, row.answer.conversationId), eq(helpMessages.position, row.answer.position - 1)))))
    return rows.map(row => ({ ...row, question: questions.find(question => question.conversationId === row.answer.conversationId && question.position === row.answer.position - 1) }))
  }

  /** Assistant turns since `since`, by mode and retrieval. */
  async retrievalCounts(since: Date): Promise<Array<{ mode: string | null; retrievalMode: string | null; reason: string | null; n: number }>> {
    const rows = await this.db.select({
      mode: helpMessages.mode,
      retrievalMode: sql<string | null>`${helpMessages.retrieval}->>'mode'`,
      reason: sql<string | null>`${helpMessages.retrieval}->>'reason'`,
      n: count(),
    }).from(helpMessages).where(and(eq(helpMessages.role, 'assistant'), gte(helpMessages.createdAt, since)))
      .groupBy(helpMessages.mode, sql`${helpMessages.retrieval}->>'mode'`, sql`${helpMessages.retrieval}->>'reason'`)
    return rows.map(row => ({ ...row, n: Number(row.n) }))
  }

  /* ---------- model calls ---------- */

  async beginCall(row: typeof helpModelCalls.$inferInsert): Promise<void> {
    await this.db.insert(helpModelCalls).values(row)
  }

  async finishCall(id: string, patch: Partial<Pick<typeof helpModelCalls.$inferInsert, 'inputTokens' | 'outputTokens' | 'chargedCredits' | 'errorCode' | 'modelId'>>): Promise<void> {
    await this.db.update(helpModelCalls).set({ ...patch, finishedAt: new Date() }).where(eq(helpModelCalls.id, id))
  }

  async pruneUnfinishedCalls(before: Date): Promise<void> {
    await this.db.update(helpModelCalls).set({ errorCode: 'HELP_CALL_ABANDONED', finishedAt: new Date() })
      .where(and(isNull(helpModelCalls.finishedAt), lte(helpModelCalls.startedAt, before)))
  }
}

class PointerConflict extends Error {}

const uniqueViolation = (error: unknown): boolean => {
  for (let current: unknown = error, depth = 0; current && depth < 4; current = (current as { cause?: unknown }).cause, depth++) {
    if ((current as { code?: unknown }).code === '23505') return true
  }
  return false
}

export type { HelpArea, HelpContext }
