/** Persists free chat packs, conversations, lanes, outputs and compactions with Drizzle. */
import { and, asc, desc, eq, getTableColumns, ilike, inArray, isNotNull, isNull, lt, lte, max, or, sql, type SQL } from 'drizzle-orm'
import type { AutoCompaction } from '@mina/contracts/modules/free-chat'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import {
  chatMessageParts, chatMessages, chatThreads,
  freeChatConversations, freeChatLaneCompactions, freeChatLaneReferences, freeChatLanes,
  freeChatOutputRevisions, freeChatOutputs, freeChatPacks, freeChatPresetRevisions, freeChatPresets, freeChatProjects, freeChatSettings,
} from '../../db/schema'
import type {
  CompactionRecord, ConversationRecord, FreeChatRepository, LaneRecord, MessageBody, MessageMeta, NewLane,
  OutputRecord, PackRecord, PresetRecord, ProjectRecord, ReferenceRecord,
} from './free-chat.repository'
import { SYSTEM_FREE_CHAT_PACK_ID } from './system-prompt-pack'
import { outputNameTaken } from './free-chat-errors'

type PackRow = typeof freeChatPacks.$inferSelect
type PresetRow = typeof freeChatPresets.$inferSelect
type LaneRow = typeof freeChatLanes.$inferSelect
type ReferenceRow = typeof freeChatLaneReferences.$inferSelect
type CompactionRow = typeof freeChatLaneCompactions.$inferSelect
type OutputRow = typeof freeChatOutputs.$inferSelect

const iso = (value: Date): string => value.toISOString()

export const isUniqueViolation = (error: unknown): boolean => {
  const code = (value: unknown) => value && typeof value === 'object' && 'code' in value ? (value as { code?: unknown }).code : undefined
  return code(error) === '23505' || code(error && typeof error === 'object' && 'cause' in error ? (error as { cause?: unknown }).cause : undefined) === '23505'
}

const packFromRow = (row: PackRow): PackRecord => ({
  id: row.id, accountId: row.accountId, name: row.name, description: row.description, isDefault: row.isDefault,
  sortOrder: row.sortOrder, ...(row.marketListingId ? { marketListingId: row.marketListingId } : {}), updatedAt: iso(row.updatedAt),
})

const presetFromRow = (row: PresetRow): PresetRecord => ({
  id: row.id, accountId: row.accountId, packId: row.packId, name: row.name, summary: row.summary, systemPrompt: row.systemPrompt,
  revision: row.revision, sortOrder: row.sortOrder, deleted: Boolean(row.deletedAt), updatedAt: iso(row.updatedAt),
})

const laneFromRow = (row: LaneRow): LaneRecord => ({
  id: row.id, accountId: row.accountId, threadId: row.threadId, ordinal: row.ordinal, name: row.name,
  ...(row.presetId ? { presetId: row.presetId } : {}), ...(row.presetRevision ? { presetRevision: row.presetRevision } : {}),
  ...(row.systemPreset ? { systemPreset: row.systemPreset } : {}),
  carry: row.carry, ...(row.compress ? { compress: row.compress } : {}), seed: row.seed, seedTokenEstimate: row.seedTokenEstimate,
  status: row.status, ...(row.compressSource ? { compressSource: row.compressSource } : {}),
  ...(row.autoCompaction ? { autoCompaction: row.autoCompaction } : {}),
  ...(row.createdFromMessageId ? { createdFromMessageId: row.createdFromMessageId } : {}),
  ...(row.lastMessageAt ? { lastMessageAt: iso(row.lastMessageAt) } : {}), createdAt: iso(row.createdAt),
})

const referenceFromRow = (row: ReferenceRow): ReferenceRecord => ({
  laneId: row.laneId, position: row.position, kind: row.kind, ...(row.sourceLaneId ? { sourceLaneId: row.sourceLaneId } : {}),
  sourceLabel: row.sourceLabel, ...(row.summaryMessageId ? { summaryMessageId: row.summaryMessageId } : {}), content: row.content,
  contentMode: row.contentMode, turnCount: row.turnCount, omittedTurns: row.omittedTurns, sourceUserOrders: row.sourceUserOrders, tokenEstimate: row.tokenEstimate,
})

const compactionFromRow = (row: CompactionRow): CompactionRecord => ({
  laneId: row.laneId, seq: row.seq, upToOrder: row.upToOrder, foldedTurns: row.foldedTurns, summary: row.summary, tokenEstimate: row.tokenEstimate,
  trigger: row.trigger, ...(row.model ? { model: row.model } : {}), ...(row.runId ? { runId: row.runId } : {}), status: row.status, createdAt: iso(row.createdAt),
})

const outputFromRow = (row: OutputRow, origin?: { title: string | null; available: boolean }): OutputRecord => ({
  id: row.id, accountId: row.accountId, threadId: row.threadId, name: row.name, content: row.content, revision: row.revision, charCount: row.charCount,
  ...(row.sourceLaneId ? { sourceLaneId: row.sourceLaneId } : {}), ...(row.sourceMessageId ? { sourceMessageId: row.sourceMessageId } : {}),
  ...(row.originOutputId && row.originThreadId && row.originRevision ? { origin: {
    outputId: row.originOutputId, threadId: row.originThreadId, revision: row.originRevision,
    ...(origin?.title ? { title: origin.title } : {}), ...(origin ? { available: origin.available } : {}),
  } } : {}),
  createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt),
})

// An output is live while neither it nor its conversation is deleted. Outer columns are written
// qualified: Drizzle may print them bare, and a bare name would bind to the subquery's own table.
const liveConversation = sql`exists (select 1 from free_chat_conversations as c where c.thread_id = free_chat_outputs.thread_id and c.deleted_at is null)`
const originTitle = sql<string | null>`(select t.title from chat_threads as t where t.id = free_chat_outputs.origin_thread_id)`
const originLive = sql<boolean>`coalesce(free_chat_outputs.origin_output_id is not null and exists (
  select 1 from free_chat_outputs as src join free_chat_conversations as sc on sc.thread_id = src.thread_id
  where src.id = free_chat_outputs.origin_output_id and src.deleted_at is null and sc.deleted_at is null), false)`
/** Listing previews never need a whole output. */
const ACCOUNT_LIST_CONTENT_CHARS = 400
const accountOutputColumns = {
  ...getTableColumns(freeChatOutputs),
  content: sql<string>`left(${freeChatOutputs.content}, ${ACCOUNT_LIST_CONTENT_CHARS})`,
}

// The first part's type, read through the (message_id, order_index) index.
const firstPartType = sql<string | null>`(select p.type from chat_message_parts as p where p.message_id = chat_messages.id order by p.order_index limit 1)`
const metaColumns = {
  id: chatMessages.id, role: chatMessages.role, status: chatMessages.status, orderIndex: chatMessages.orderIndex,
  laneId: chatMessages.laneId, tokenEstimate: chatMessages.tokenEstimate, preview: chatMessages.preview, firstPartType,
}
const metaFromRow = (row: { id: string; role: MessageMeta['role']; status: MessageMeta['status']; orderIndex: number; laneId: string | null; tokenEstimate: number; preview: string | null; firstPartType: string | null }): MessageMeta => ({
  id: row.id, role: row.role, status: row.status, orderIndex: row.orderIndex, ...(row.laneId ? { laneId: row.laneId } : {}),
  tokenEstimate: row.tokenEstimate, preview: row.preview ?? '', ...(row.firstPartType ? { firstPartType: row.firstPartType as NonNullable<MessageMeta['firstPartType']> } : {}),
})

// Conversation count and latest activity of a project, read with it (a project lists a handful of rows).
const projectLastMessage = sql<Date | null>`(select max(t.last_message_at) from free_chat_conversations as c join chat_threads as t on t.id = c.thread_id
  where c.project_id = free_chat_projects.id and c.deleted_at is null)`
const projectColumns = {
  project: freeChatProjects,
  conversationCount: sql<number>`(select count(*)::int from free_chat_conversations as c where c.project_id = free_chat_projects.id and c.deleted_at is null)`,
  lastMessageAt: projectLastMessage,
}
const projectFromRow = (row: { project: typeof freeChatProjects.$inferSelect; conversationCount: number; lastMessageAt: Date | string | null }): ProjectRecord => ({
  id: row.project.id, accountId: row.project.accountId, name: row.project.name, conversationCount: row.conversationCount,
  ...(row.lastMessageAt ? { lastMessageAt: new Date(row.lastMessageAt).toISOString() } : {}),
  createdAt: iso(row.project.createdAt), updatedAt: iso(row.project.updatedAt),
})

const conversationColumns = {
  thread: chatThreads,
  conversation: freeChatConversations,
  running: sql<boolean>`exists (select 1 from chat_assistant_runs as r where r.thread_id = chat_threads.id and r.status in ('queued', 'running'))`,
}
const conversationFromRow = (row: { thread: typeof chatThreads.$inferSelect; conversation: typeof freeChatConversations.$inferSelect; running: boolean }): ConversationRecord => ({
  threadId: row.thread.id, accountId: row.thread.accountId, ...(row.thread.title ? { title: row.thread.title } : {}),
  ...(row.thread.model ? { model: row.thread.model } : {}), activeLaneId: row.conversation.activeLaneId, laneCount: row.conversation.laneCount,
  outputCount: row.conversation.outputCount, ...(row.conversation.pinnedAt ? { pinnedAt: iso(row.conversation.pinnedAt) } : {}),
  ...(row.conversation.lastReadAt ? { lastReadAt: iso(row.conversation.lastReadAt) } : {}),
  ...(row.thread.lastMessageAt ? { lastMessageAt: iso(row.thread.lastMessageAt) } : {}),
  ...(row.conversation.autoCompaction ? { autoCompaction: row.conversation.autoCompaction } : {}),
  ...((row.conversation.systemPackId ?? row.conversation.packId) ? { packId: (row.conversation.systemPackId ?? row.conversation.packId)! } : {}),
  ...(row.conversation.projectId ? { projectId: row.conversation.projectId } : {}),
  running: row.running, createdAt: iso(row.thread.createdAt), updatedAt: iso(row.thread.updatedAt),
})

export class DrizzleFreeChatRepository implements FreeChatRepository {
  constructor(private readonly db: MinaDbClient) {}

  // ── Packs and presets ────────────────────────────────────────────────

  async listPacks(accountId: string) {
    const [packs, presets] = await Promise.all([
      this.db.select().from(freeChatPacks).where(and(eq(freeChatPacks.accountId, accountId), isNull(freeChatPacks.deletedAt)))
        .orderBy(asc(freeChatPacks.sortOrder), asc(freeChatPacks.createdAt)),
      this.db.select().from(freeChatPresets).where(and(eq(freeChatPresets.accountId, accountId), isNull(freeChatPresets.deletedAt)))
        .orderBy(asc(freeChatPresets.sortOrder), asc(freeChatPresets.createdAt)),
    ])
    return { packs: packs.map(packFromRow), presets: presets.map(presetFromRow) }
  }

  async ensureDefaultPack(accountId: string, input: { id: string; name: string; description: string }) {
    await this.db.insert(freeChatPacks).values({ id: input.id, accountId, name: input.name, description: input.description, isDefault: true })
      .onConflictDoNothing()
  }

  async findPack(accountId: string, packId: string) {
    const [row] = await this.db.select().from(freeChatPacks)
      .where(and(eq(freeChatPacks.id, packId), eq(freeChatPacks.accountId, accountId), isNull(freeChatPacks.deletedAt)))
    return row ? packFromRow(row) : undefined
  }

  async countPacks(accountId: string) {
    const [row] = await this.db.select({ count: sql<number>`count(*)::int` }).from(freeChatPacks)
      .where(and(eq(freeChatPacks.accountId, accountId), isNull(freeChatPacks.deletedAt)))
    return row?.count ?? 0
  }

  async createPack(input: { id: string; accountId: string; name: string; description: string }) {
    const [last] = await this.db.select({ value: max(freeChatPacks.sortOrder) }).from(freeChatPacks).where(eq(freeChatPacks.accountId, input.accountId))
    const [row] = await this.db.insert(freeChatPacks).values({ ...input, sortOrder: (last?.value ?? 0) + 1 }).returning()
    return packFromRow(row!)
  }

  async updatePack(accountId: string, packId: string, input: { name?: string | undefined; description?: string | undefined }) {
    const [row] = await this.db.update(freeChatPacks).set({ ...(input.name ? { name: input.name } : {}), ...(input.description !== undefined ? { description: input.description } : {}), updatedAt: new Date() })
      .where(and(eq(freeChatPacks.id, packId), eq(freeChatPacks.accountId, accountId), isNull(freeChatPacks.deletedAt))).returning()
    return row ? packFromRow(row) : undefined
  }

  async deletePack(accountId: string, packId: string) {
    return this.db.transaction(async tx => {
      const now = new Date()
      const [row] = await tx.update(freeChatPacks).set({ deletedAt: now, updatedAt: now })
        .where(and(eq(freeChatPacks.id, packId), eq(freeChatPacks.accountId, accountId), eq(freeChatPacks.isDefault, false), isNull(freeChatPacks.deletedAt))).returning({ id: freeChatPacks.id })
      if (!row) return false
      await tx.update(freeChatPresets).set({ deletedAt: now, updatedAt: now })
        .where(and(eq(freeChatPresets.packId, packId), isNull(freeChatPresets.deletedAt)))
      return true
    })
  }

  async reorderPacks(accountId: string, ids: readonly string[]) {
    await this.db.transaction(async tx => {
      for (const [index, id] of ids.entries()) {
        await tx.update(freeChatPacks).set({ sortOrder: index }).where(and(eq(freeChatPacks.id, id), eq(freeChatPacks.accountId, accountId)))
      }
    })
  }

  async findPreset(accountId: string, presetId: string, options: { includeDeleted?: boolean } = {}) {
    const [row] = await this.db.select().from(freeChatPresets).where(and(eq(freeChatPresets.id, presetId), eq(freeChatPresets.accountId, accountId),
      ...(options.includeDeleted ? [] : [isNull(freeChatPresets.deletedAt)])))
    return row ? presetFromRow(row) : undefined
  }

  async countPresets(accountId: string, packId: string) {
    const [row] = await this.db.select({ count: sql<number>`count(*)::int` }).from(freeChatPresets)
      .where(and(eq(freeChatPresets.accountId, accountId), eq(freeChatPresets.packId, packId), isNull(freeChatPresets.deletedAt)))
    return row?.count ?? 0
  }

  async createPreset(input: { id: string; accountId: string; packId: string; name: string; summary: string; systemPrompt: string }) {
    return this.db.transaction(async tx => {
      const [last] = await tx.select({ value: max(freeChatPresets.sortOrder) }).from(freeChatPresets).where(eq(freeChatPresets.packId, input.packId))
      const [row] = await tx.insert(freeChatPresets).values({ ...input, sortOrder: (last?.value ?? 0) + 1 }).returning()
      await tx.insert(freeChatPresetRevisions).values({ presetId: input.id, revision: 1, accountId: input.accountId, name: input.name,
        systemPrompt: input.systemPrompt })
      await tx.update(freeChatPacks).set({ updatedAt: new Date() }).where(eq(freeChatPacks.id, input.packId))
      return presetFromRow(row!)
    })
  }

  async updatePreset(accountId: string, presetId: string, input: { [K in 'name' | 'summary' | 'systemPrompt' | 'packId']?: PresetRecord[K] | undefined }) {
    return this.db.transaction(async tx => {
      const [current] = await tx.select().from(freeChatPresets)
        .where(and(eq(freeChatPresets.id, presetId), eq(freeChatPresets.accountId, accountId), isNull(freeChatPresets.deletedAt))).for('update')
      if (!current) return undefined
      const next = { name: input.name ?? current.name, systemPrompt: input.systemPrompt ?? current.systemPrompt }
      const contentChanged = next.name !== current.name || next.systemPrompt !== current.systemPrompt
      const revision = contentChanged ? current.revision + 1 : current.revision
      if (contentChanged) await tx.insert(freeChatPresetRevisions).values({ presetId, revision, accountId, ...next })
      const [row] = await tx.update(freeChatPresets).set({ ...next, ...(input.summary !== undefined ? { summary: input.summary } : {}),
        ...(input.packId ? { packId: input.packId } : {}), revision, updatedAt: new Date() }).where(eq(freeChatPresets.id, presetId)).returning()
      return presetFromRow(row!)
    })
  }

  async deletePreset(accountId: string, presetId: string) {
    const [row] = await this.db.update(freeChatPresets).set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(freeChatPresets.id, presetId), eq(freeChatPresets.accountId, accountId), isNull(freeChatPresets.deletedAt))).returning({ id: freeChatPresets.id })
    return Boolean(row)
  }

  async reorderPresets(accountId: string, packId: string, ids: readonly string[]) {
    await this.db.transaction(async tx => {
      for (const [index, id] of ids.entries()) {
        await tx.update(freeChatPresets).set({ sortOrder: index })
          .where(and(eq(freeChatPresets.id, id), eq(freeChatPresets.accountId, accountId), eq(freeChatPresets.packId, packId)))
      }
    })
  }

  async findPresetRevision(presetId: string, revision: number) {
    const [row] = await this.db.select().from(freeChatPresetRevisions)
      .where(and(eq(freeChatPresetRevisions.presetId, presetId), eq(freeChatPresetRevisions.revision, revision)))
    return row ? { presetId: row.presetId, revision: row.revision, name: row.name, systemPrompt: row.systemPrompt } : undefined
  }

  async countLanesOnOlderRevision(accountId: string, presetId: string, revision: number) {
    const [row] = await this.db.select({ count: sql<number>`count(*)::int` }).from(freeChatLanes)
      .innerJoin(freeChatConversations, eq(freeChatConversations.threadId, freeChatLanes.threadId))
      .where(and(eq(freeChatLanes.accountId, accountId), eq(freeChatLanes.presetId, presetId), lt(freeChatLanes.presetRevision, revision), isNull(freeChatConversations.deletedAt)))
    return row?.count ?? 0
  }

  async importPack(input: { accountId: string; packId: string; name: string; description: string; presets: Array<{ id: string; name: string; summary: string; systemPrompt: string }> }) {
    return this.db.transaction(async tx => {
      const [last] = await tx.select({ value: max(freeChatPacks.sortOrder) }).from(freeChatPacks).where(eq(freeChatPacks.accountId, input.accountId))
      const [pack] = await tx.insert(freeChatPacks).values({ id: input.packId, accountId: input.accountId, name: input.name, description: input.description,
        sortOrder: (last?.value ?? 0) + 1 }).returning()
      if (input.presets.length) {
        await tx.insert(freeChatPresets).values(input.presets.map((preset, index) => ({ ...preset, accountId: input.accountId, packId: input.packId, sortOrder: index })))
        await tx.insert(freeChatPresetRevisions).values(input.presets.map(preset => ({ presetId: preset.id, revision: 1, accountId: input.accountId,
          name: preset.name, systemPrompt: preset.systemPrompt })))
      }
      return packFromRow(pack!)
    })
  }

  // ── Conversations ────────────────────────────────────────────────────

  async createConversation(input: { threadId: string; accountId: string; userId: string; lane: NewLane; packId?: string; projectId?: string }) {
    await this.db.transaction(async tx => {
      await tx.insert(freeChatConversations).values({ threadId: input.threadId, accountId: input.accountId, activeLaneId: input.lane.id, laneCount: 1,
        packId: input.packId === SYSTEM_FREE_CHAT_PACK_ID ? null : input.packId ?? null,
        systemPackId: input.packId === SYSTEM_FREE_CHAT_PACK_ID ? input.packId : null, projectId: input.projectId ?? null })
      await this.insertLane(tx, { accountId: input.accountId, threadId: input.threadId, userId: input.userId, ordinal: 1, lane: input.lane })
    })
  }

  async listConversations(input: { accountId: string; limit: number; before?: { at: string; id: string }; q?: string; projectId?: string; unfiled?: boolean }) {
    const recency = sql`coalesce(${chatThreads.lastMessageAt}, ${chatThreads.createdAt})`
    const conditions: SQL[] = [eq(chatThreads.accountId, input.accountId), eq(chatThreads.purpose, 'free_chat'), eq(chatThreads.status, 'active'),
      isNull(freeChatConversations.deletedAt), input.projectId ? eq(freeChatConversations.projectId, input.projectId) : isNull(freeChatConversations.pinnedAt)]
    if (input.unfiled) conditions.push(isNull(freeChatConversations.projectId))
    if (input.before) conditions.push(sql`(${recency}, ${chatThreads.id}) < (${input.before.at}::timestamptz, ${input.before.id})`)
    if (input.q) conditions.push(ilike(chatThreads.title, `%${input.q.replace(/[%_\\]/g, char => `\\${char}`)}%`))
    const rows = await this.db.select(conversationColumns).from(chatThreads)
      .innerJoin(freeChatConversations, eq(freeChatConversations.threadId, chatThreads.id))
      .where(and(...conditions)).orderBy(desc(recency), desc(chatThreads.id)).limit(input.limit)
    return rows.map(conversationFromRow)
  }

  async listPinnedConversations(accountId: string) {
    const rows = await this.db.select(conversationColumns).from(freeChatConversations)
      .innerJoin(chatThreads, eq(chatThreads.id, freeChatConversations.threadId))
      .where(and(eq(freeChatConversations.accountId, accountId), isNotNull(freeChatConversations.pinnedAt), isNull(freeChatConversations.deletedAt)))
      .orderBy(desc(freeChatConversations.pinnedAt)).limit(50)
    return rows.map(conversationFromRow)
  }

  async findConversation(accountId: string, threadId: string) {
    const [row] = await this.db.select(conversationColumns).from(freeChatConversations)
      .innerJoin(chatThreads, eq(chatThreads.id, freeChatConversations.threadId))
      .where(and(eq(freeChatConversations.threadId, threadId), eq(freeChatConversations.accountId, accountId), isNull(freeChatConversations.deletedAt)))
    return row ? conversationFromRow(row) : undefined
  }

  async updateConversation(accountId: string, threadId: string, input: { pinnedAt?: string | null; lastReadAt?: string; autoCompaction?: AutoCompaction | null; activeLaneId?: string; deletedAt?: string | null; packId?: string | null; projectId?: string | null }) {
    const set: Partial<typeof freeChatConversations.$inferInsert> = { updatedAt: new Date() }
    if (input.pinnedAt !== undefined) set.pinnedAt = input.pinnedAt ? new Date(input.pinnedAt) : null
    if (input.lastReadAt) set.lastReadAt = new Date(input.lastReadAt)
    if (input.autoCompaction !== undefined) set.autoCompaction = input.autoCompaction
    if (input.activeLaneId) set.activeLaneId = input.activeLaneId
    if (input.deletedAt !== undefined) set.deletedAt = input.deletedAt ? new Date(input.deletedAt) : null
    if (input.packId !== undefined) {
      set.packId = input.packId === SYSTEM_FREE_CHAT_PACK_ID ? null : input.packId
      set.systemPackId = input.packId === SYSTEM_FREE_CHAT_PACK_ID ? input.packId : null
    }
    if (input.projectId !== undefined) set.projectId = input.projectId
    const [row] = await this.db.update(freeChatConversations).set(set)
      .where(and(eq(freeChatConversations.threadId, threadId), eq(freeChatConversations.accountId, accountId),
        // Restoring is the only write a deleted conversation accepts.
        input.deletedAt === null ? isNotNull(freeChatConversations.deletedAt) : isNull(freeChatConversations.deletedAt)))
      .returning({ id: freeChatConversations.threadId })
    return Boolean(row)
  }

  // ── Projects ─────────────────────────────────────────────────────────

  async listProjects(accountId: string) {
    const rows = await this.db.select(projectColumns).from(freeChatProjects).where(eq(freeChatProjects.accountId, accountId))
      .orderBy(desc(sql`coalesce(${projectLastMessage}, ${freeChatProjects.updatedAt})`), desc(freeChatProjects.id)).limit(500)
    return rows.map(projectFromRow)
  }

  async findProject(accountId: string, projectId: string) {
    const [row] = await this.db.select(projectColumns).from(freeChatProjects)
      .where(and(eq(freeChatProjects.id, projectId), eq(freeChatProjects.accountId, accountId)))
    return row ? projectFromRow(row) : undefined
  }

  async createProject(input: { id: string; accountId: string; name: string }) {
    await this.db.insert(freeChatProjects).values(input)
    return (await this.findProject(input.accountId, input.id))!
  }

  async renameProject(accountId: string, projectId: string, name: string) {
    const [row] = await this.db.update(freeChatProjects).set({ name, updatedAt: new Date() })
      .where(and(eq(freeChatProjects.id, projectId), eq(freeChatProjects.accountId, accountId))).returning({ id: freeChatProjects.id })
    return Boolean(row)
  }

  async deleteProject(accountId: string, projectId: string) {
    const [row] = await this.db.delete(freeChatProjects)
      .where(and(eq(freeChatProjects.id, projectId), eq(freeChatProjects.accountId, accountId))).returning({ id: freeChatProjects.id })
    return Boolean(row)
  }

  async countProjects(accountId: string) {
    const [row] = await this.db.select({ count: sql<number>`count(*)::int` }).from(freeChatProjects).where(eq(freeChatProjects.accountId, accountId))
    return row?.count ?? 0
  }

  async countPinned(accountId: string) {
    const [row] = await this.db.select({ count: sql<number>`count(*)::int` }).from(freeChatConversations)
      .where(and(eq(freeChatConversations.accountId, accountId), isNotNull(freeChatConversations.pinnedAt), isNull(freeChatConversations.deletedAt)))
    return row?.count ?? 0
  }

  async listDeletedConversations(before: string, limit: number) {
    const rows = await this.db.select({ id: freeChatConversations.threadId }).from(freeChatConversations)
      .where(and(isNotNull(freeChatConversations.deletedAt), lte(freeChatConversations.deletedAt, new Date(before)))).limit(limit)
    return rows.map(row => row.id)
  }

  // ── Lanes ────────────────────────────────────────────────────────────

  async listLanes(threadId: string) {
    const rows = await this.db.select().from(freeChatLanes).where(eq(freeChatLanes.threadId, threadId)).orderBy(asc(freeChatLanes.ordinal))
    return rows.map(laneFromRow)
  }

  async findLane(threadId: string, laneId: string) {
    const [row] = await this.db.select().from(freeChatLanes).where(and(eq(freeChatLanes.threadId, threadId), eq(freeChatLanes.id, laneId)))
    return row ? laneFromRow(row) : undefined
  }

  async createLane(input: { accountId: string; threadId: string; userId: string; lane: NewLane; activate: boolean }) {
    return this.db.transaction(async tx => {
      const [conversation] = await tx.update(freeChatConversations).set({ laneCount: sql`${freeChatConversations.laneCount} + 1`,
        ...(input.activate ? { activeLaneId: input.lane.id } : {}), updatedAt: new Date() })
        .where(eq(freeChatConversations.threadId, input.threadId)).returning({ laneCount: freeChatConversations.laneCount })
      return this.insertLane(tx, { accountId: input.accountId, threadId: input.threadId, userId: input.userId, ordinal: conversation!.laneCount, lane: input.lane })
    })
  }

  private async insertLane(tx: MinaDbTransaction, input: { accountId: string; threadId: string; userId: string; ordinal: number; lane: NewLane }) {
    const { references, ...lane } = input.lane
    const [row] = await tx.insert(freeChatLanes).values({
      id: lane.id, accountId: input.accountId, threadId: input.threadId, ordinal: input.ordinal, name: lane.name,
      systemPreset: lane.systemPreset ?? null,
      presetId: lane.presetId ?? null, presetRevision: lane.presetRevision ?? null, carry: lane.carry, compress: lane.compress ?? null,
      seed: lane.seed, seedTokenEstimate: lane.seedTokenEstimate, status: lane.status, compressSource: lane.compressSource ?? null,
      createdFromMessageId: lane.createdFromMessageId ?? null, createdByUserId: input.userId,
    }).returning()
    if (references.length) await tx.insert(freeChatLaneReferences).values(references.map(reference => ({ ...reference, laneId: lane.id, accountId: input.accountId,
      sourceLaneId: reference.sourceLaneId ?? null, summaryMessageId: reference.summaryMessageId ?? null })))
    return laneFromRow(row!)
  }

  async updateLane(threadId: string, laneId: string, input: { name?: string | undefined; autoCompaction?: AutoCompaction | null | undefined }) {
    const [row] = await this.db.update(freeChatLanes).set({ ...(input.name ? { name: input.name } : {}),
      ...(input.autoCompaction !== undefined ? { autoCompaction: input.autoCompaction } : {}), updatedAt: new Date() })
      .where(and(eq(freeChatLanes.threadId, threadId), eq(freeChatLanes.id, laneId))).returning()
    return row ? laneFromRow(row) : undefined
  }

  async setLaneStatus(threadId: string, laneId: string, status: LaneRecord['status'], tx?: MinaDbTransaction) {
    await (tx ?? this.db).update(freeChatLanes).set({ status, updatedAt: new Date() })
      .where(and(eq(freeChatLanes.threadId, threadId), eq(freeChatLanes.id, laneId)))
  }

  async replaceLaneReferences(threadId: string, laneId: string, input: { references: Omit<ReferenceRecord, 'laneId'>[]; seed?: LaneRecord['seed']; status: LaneRecord['status'] }) {
    await this.db.transaction(async tx => {
      const [lane] = await tx.select().from(freeChatLanes).where(and(eq(freeChatLanes.threadId, threadId), eq(freeChatLanes.id, laneId))).for('update')
      if (!lane) return
      await tx.delete(freeChatLaneReferences).where(and(eq(freeChatLaneReferences.laneId, laneId), eq(freeChatLaneReferences.kind, 'summary')))
      const [last] = await tx.select({ value: max(freeChatLaneReferences.position) }).from(freeChatLaneReferences).where(eq(freeChatLaneReferences.laneId, laneId))
      const start = (last?.value ?? -1) + 1
      if (input.references.length) await tx.insert(freeChatLaneReferences).values(input.references.map((reference, index) => ({ ...reference, position: start + index,
        laneId, accountId: lane.accountId, sourceLaneId: reference.sourceLaneId ?? null, summaryMessageId: null })))
      const seed = input.seed ? [...lane.seed, ...input.seed] : lane.seed
      await tx.update(freeChatLanes).set({ status: input.status, seed, compressSource: null, compress: null, updatedAt: new Date() }).where(eq(freeChatLanes.id, laneId))
    })
  }

  async touchLane(threadId: string, laneId: string, at: string) {
    await this.db.update(freeChatLanes).set({ lastMessageAt: new Date(at) }).where(and(eq(freeChatLanes.threadId, threadId), eq(freeChatLanes.id, laneId)))
  }

  async listReferences(laneIds: readonly string[]) {
    if (!laneIds.length) return []
    const rows = await this.db.select().from(freeChatLaneReferences).where(inArray(freeChatLaneReferences.laneId, [...laneIds]))
      .orderBy(asc(freeChatLaneReferences.laneId), asc(freeChatLaneReferences.position))
    return rows.map(referenceFromRow)
  }

  async upsertSummaryReference(input: Omit<ReferenceRecord, 'position'> & { accountId: string }, tx?: MinaDbTransaction) {
    const db = tx ?? this.db
    const [existing] = await db.select({ position: freeChatLaneReferences.position }).from(freeChatLaneReferences)
      .where(and(eq(freeChatLaneReferences.laneId, input.laneId), eq(freeChatLaneReferences.kind, 'summary')))
    const values = { kind: 'summary' as const, sourceLaneId: input.sourceLaneId ?? null, sourceLabel: input.sourceLabel, summaryMessageId: input.summaryMessageId ?? null,
      content: input.content, contentMode: input.contentMode, turnCount: input.turnCount, omittedTurns: input.omittedTurns,
      sourceUserOrders: input.sourceUserOrders, tokenEstimate: input.tokenEstimate }
    if (existing) {
      await db.update(freeChatLaneReferences).set(values).where(and(eq(freeChatLaneReferences.laneId, input.laneId), eq(freeChatLaneReferences.position, existing.position)))
      return
    }
    const [last] = await db.select({ value: max(freeChatLaneReferences.position) }).from(freeChatLaneReferences).where(eq(freeChatLaneReferences.laneId, input.laneId))
    await db.insert(freeChatLaneReferences).values({ ...values, laneId: input.laneId, accountId: input.accountId, position: (last?.value ?? -1) + 1 })
  }

  // ── Compactions ──────────────────────────────────────────────────────

  async latestCompactions(laneIds: readonly string[]) {
    if (!laneIds.length) return []
    const rows = await this.db.selectDistinctOn([freeChatLaneCompactions.laneId]).from(freeChatLaneCompactions)
      .where(and(inArray(freeChatLaneCompactions.laneId, [...laneIds]), eq(freeChatLaneCompactions.status, 'active')))
      .orderBy(asc(freeChatLaneCompactions.laneId), desc(freeChatLaneCompactions.seq))
    return rows.map(compactionFromRow)
  }

  async listCompactions(laneId: string) {
    const rows = await this.db.select().from(freeChatLaneCompactions).where(eq(freeChatLaneCompactions.laneId, laneId)).orderBy(desc(freeChatLaneCompactions.seq))
    return rows.map(compactionFromRow)
  }

  async findCompaction(laneId: string, seq: number) {
    const [row] = await this.db.select().from(freeChatLaneCompactions).where(and(eq(freeChatLaneCompactions.laneId, laneId), eq(freeChatLaneCompactions.seq, seq)))
    return row ? compactionFromRow(row) : undefined
  }

  async insertCompaction(input: Omit<CompactionRecord, 'seq' | 'status' | 'createdAt'> & { accountId: string; userId?: string; keep: number }, tx?: MinaDbTransaction) {
    const write = async (db: MinaDbTransaction) => {
      await db.select({ id: freeChatLanes.id }).from(freeChatLanes).where(eq(freeChatLanes.id, input.laneId)).for('update')
      const [last] = await db.select({ value: max(freeChatLaneCompactions.seq) }).from(freeChatLaneCompactions).where(eq(freeChatLaneCompactions.laneId, input.laneId))
      const seq = (last?.value ?? 0) + 1
      const [row] = await db.insert(freeChatLaneCompactions).values({ laneId: input.laneId, seq, accountId: input.accountId, upToOrder: input.upToOrder,
        foldedTurns: input.foldedTurns, summary: input.summary, tokenEstimate: input.tokenEstimate, trigger: input.trigger, model: input.model ?? null,
        runId: input.runId ?? null, createdByUserId: input.userId ?? null }).returning()
      await db.delete(freeChatLaneCompactions).where(and(eq(freeChatLaneCompactions.laneId, input.laneId), lte(freeChatLaneCompactions.seq, seq - input.keep)))
      return compactionFromRow(row!)
    }
    return tx ? write(tx) : this.db.transaction(write)
  }

  async revertLatestCompaction(laneId: string) {
    return this.db.transaction(async tx => {
      const [latest] = await tx.select().from(freeChatLaneCompactions)
        .where(and(eq(freeChatLaneCompactions.laneId, laneId), eq(freeChatLaneCompactions.status, 'active')))
        .orderBy(desc(freeChatLaneCompactions.seq)).limit(1).for('update')
      if (!latest) return undefined
      const [row] = await tx.update(freeChatLaneCompactions).set({ status: 'reverted' })
        .where(and(eq(freeChatLaneCompactions.laneId, laneId), eq(freeChatLaneCompactions.seq, latest.seq))).returning()
      return compactionFromRow(row!)
    })
  }

  // ── Messages ─────────────────────────────────────────────────────────

  async listMessageMetas(input: { threadId: string; lanes: Array<{ laneId: string; fromOrder?: number; toOrder?: number }>; beforeOrder?: number; limit: number }) {
    if (!input.lanes.length) return []
    const scopes = input.lanes.map(lane => and(eq(chatMessages.laneId, lane.laneId),
      ...(lane.fromOrder !== undefined ? [sql`${chatMessages.orderIndex} >= ${lane.fromOrder}`] : []),
      ...(lane.toOrder !== undefined ? [lte(chatMessages.orderIndex, lane.toOrder)] : [])))
    const rows = await this.db.select(metaColumns).from(chatMessages)
      .where(and(eq(chatMessages.threadId, input.threadId), or(...scopes),
        ...(input.beforeOrder !== undefined ? [lt(chatMessages.orderIndex, input.beforeOrder)] : [])))
      .orderBy(desc(chatMessages.orderIndex)).limit(input.limit)
    return rows.map(metaFromRow)
  }

  async loadMessages(threadId: string, ids: readonly string[]) {
    if (!ids.length) return []
    const [messages, parts] = await Promise.all([
      this.db.select().from(chatMessages).where(and(eq(chatMessages.threadId, threadId), inArray(chatMessages.id, [...ids]))),
      this.db.select().from(chatMessageParts).where(inArray(chatMessageParts.messageId, [...ids])).orderBy(asc(chatMessageParts.messageId), asc(chatMessageParts.orderIndex)),
    ])
    const byMessage = new Map<string, typeof parts>()
    for (const part of parts) byMessage.set(part.messageId, [...byMessage.get(part.messageId) ?? [], part])
    return messages.map((message): MessageBody => ({
      id: message.id, role: message.role, status: message.status, orderIndex: message.orderIndex, ...(message.laneId ? { laneId: message.laneId } : {}),
      tokenEstimate: message.tokenEstimate, preview: message.preview ?? '', parts: (byMessage.get(message.id) ?? []).map(part => part.content),
      ...(byMessage.get(message.id)?.[0] ? { firstPartType: byMessage.get(message.id)![0]!.content.type } : {}),
      createdAt: iso(message.createdAt), updatedAt: iso(message.updatedAt),
    })).sort((left, right) => left.orderIndex - right.orderIndex)
  }

  async findMessageMeta(threadId: string, messageId: string) {
    const [row] = await this.db.select(metaColumns).from(chatMessages).where(and(eq(chatMessages.threadId, threadId), eq(chatMessages.id, messageId)))
    return row ? metaFromRow(row) : undefined
  }

  async outline(threadId: string, laneId: string | undefined, limit: number) {
    const rows = await this.db.select({ messageId: chatMessages.id, laneId: chatMessages.laneId, orderIndex: chatMessages.orderIndex, preview: chatMessages.preview, firstPartType })
      .from(chatMessages)
      .where(and(eq(chatMessages.threadId, threadId), eq(chatMessages.role, 'user'), isNotNull(chatMessages.laneId), ...(laneId ? [eq(chatMessages.laneId, laneId)] : [])))
      .orderBy(asc(chatMessages.orderIndex)).limit(limit + 1)
    return {
      items: rows.slice(0, limit).filter(row => row.firstPartType !== 'compress_request')
        .map(row => ({ messageId: row.messageId, laneId: row.laneId!, orderIndex: row.orderIndex, preview: row.preview ?? '' })),
      truncated: rows.length > limit,
    }
  }

  async laneStats(threadId: string) {
    const rows = await this.db.select({ laneId: chatMessages.laneId, messages: sql<number>`count(*)::int`,
      firstOrder: sql<number>`min(${chatMessages.orderIndex})::int`, lastOrder: sql<number>`max(${chatMessages.orderIndex})::int` })
      .from(chatMessages).where(and(eq(chatMessages.threadId, threadId), isNotNull(chatMessages.laneId))).groupBy(chatMessages.laneId)
    return rows.map(row => ({ laneId: row.laneId!, messages: row.messages, firstOrder: row.firstOrder, lastOrder: row.lastOrder }))
  }

  // ── Outputs ──────────────────────────────────────────────────────────

  async listOutputs(threadId: string) {
    const rows = await this.db.select({ output: freeChatOutputs, originTitle, originLive }).from(freeChatOutputs)
      .where(and(eq(freeChatOutputs.threadId, threadId), isNull(freeChatOutputs.deletedAt)))
      .orderBy(asc(freeChatOutputs.createdAt))
    return rows.map(row => outputFromRow(row.output, { title: row.originTitle, available: row.originLive }))
  }

  async findOutputCopy(threadId: string, originOutputId: string) {
    const [row] = await this.db.select().from(freeChatOutputs)
      .where(and(eq(freeChatOutputs.threadId, threadId), eq(freeChatOutputs.originOutputId, originOutputId), isNull(freeChatOutputs.deletedAt)))
    return row ? outputFromRow(row) : undefined
  }

  async listAccountOutputs(input: { accountId: string; q?: string; excludeThreadId?: string; preferProjectId?: string; limit: number }) {
    const conditions: SQL[] = [eq(freeChatOutputs.accountId, input.accountId), isNull(freeChatOutputs.deletedAt), liveConversation, sql`not ${originLive}`]
    if (input.excludeThreadId) conditions.push(sql`${freeChatOutputs.threadId} <> ${input.excludeThreadId}`)
    if (input.q) conditions.push(ilike(freeChatOutputs.name, `%${input.q.replace(/[%_\\]/g, char => `\\${char}`)}%`))
    const projectId = sql<string | null>`(select c.project_id from free_chat_conversations as c where c.thread_id = free_chat_outputs.thread_id)`
    // A project's own outputs come first when one is named, then everything else by recency.
    const order = input.preferProjectId ? [sql`(${projectId} is not distinct from ${input.preferProjectId}) desc`, desc(freeChatOutputs.updatedAt)] : [desc(freeChatOutputs.updatedAt)]
    const rows = await this.db.select({ ...accountOutputColumns, conversationTitle: chatThreads.title, projectId }).from(freeChatOutputs)
      .innerJoin(chatThreads, eq(chatThreads.id, freeChatOutputs.threadId))
      .where(and(...conditions)).orderBy(...order).limit(input.limit)
    return rows.map(({ conversationTitle, projectId: project, ...row }) => ({ ...outputFromRow(row), ...(conversationTitle ? { conversationTitle } : {}), ...(project ? { projectId: project } : {}) }))
  }

  async findAccountOutput(accountId: string, outputId: string) {
    const [row] = await this.db.select({ output: freeChatOutputs, conversationTitle: chatThreads.title }).from(freeChatOutputs)
      .innerJoin(chatThreads, eq(chatThreads.id, freeChatOutputs.threadId))
      .where(and(eq(freeChatOutputs.id, outputId), eq(freeChatOutputs.accountId, accountId), isNull(freeChatOutputs.deletedAt), liveConversation))
    return row ? { ...outputFromRow(row.output), ...(row.conversationTitle ? { conversationTitle: row.conversationTitle } : {}) } : undefined
  }

  async findOutput(threadId: string, outputId: string) {
    const [row] = await this.db.select({ output: freeChatOutputs, originTitle, originLive }).from(freeChatOutputs)
      .where(and(eq(freeChatOutputs.threadId, threadId), eq(freeChatOutputs.id, outputId), isNull(freeChatOutputs.deletedAt)))
    return row ? outputFromRow(row.output, { title: row.originTitle, available: row.originLive }) : undefined
  }

  async createOutput(input: Parameters<FreeChatRepository['createOutput']>[0]) {
    try {
      return await this.db.transaction(async tx => {
        const [row] = await tx.insert(freeChatOutputs).values({ id: input.id, accountId: input.accountId, threadId: input.threadId, name: input.name,
          content: input.content, charCount: input.content.length, sourceLaneId: input.sourceLaneId ?? null, sourceMessageId: input.sourceMessageId ?? null,
          sourceVersion: input.sourceVersion ?? null, sourceExcerpt: input.excerpt ?? null, createdByUserId: input.userId,
          originOutputId: input.origin?.outputId ?? null, originThreadId: input.origin?.threadId ?? null, originRevision: input.origin?.revision ?? null }).returning()
        await tx.insert(freeChatOutputRevisions).values({ outputId: input.id, revision: 1, content: input.content })
        await tx.update(freeChatConversations).set({ outputCount: sql`${freeChatConversations.outputCount} + 1` }).where(eq(freeChatConversations.threadId, input.threadId))
        return outputFromRow(row!)
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw outputNameTaken()
      throw error
    }
  }

  async updateOutput(threadId: string, outputId: string, input: { name?: string | undefined; content?: string | undefined; originRevision?: number; keepRevisions: number }) {
    try {
      return await this.db.transaction(async tx => {
        const [current] = await tx.select().from(freeChatOutputs)
          .where(and(eq(freeChatOutputs.threadId, threadId), eq(freeChatOutputs.id, outputId), isNull(freeChatOutputs.deletedAt))).for('update')
        if (!current) return undefined
        const contentChanged = input.content !== undefined && input.content !== current.content
        const revision = contentChanged ? current.revision + 1 : current.revision
        if (contentChanged) {
          await tx.insert(freeChatOutputRevisions).values({ outputId, revision, content: input.content! })
          await tx.delete(freeChatOutputRevisions).where(and(eq(freeChatOutputRevisions.outputId, outputId), lte(freeChatOutputRevisions.revision, revision - input.keepRevisions)))
        }
        const [row] = await tx.update(freeChatOutputs).set({ ...(input.name ? { name: input.name } : {}),
          ...(contentChanged ? { content: input.content!, charCount: input.content!.length, revision } : {}),
          ...(input.originRevision ? { originRevision: input.originRevision } : {}), updatedAt: new Date() })
          .where(eq(freeChatOutputs.id, outputId)).returning()
        return outputFromRow(row!)
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw outputNameTaken()
      throw error
    }
  }

  async deleteOutput(threadId: string, outputId: string) {
    return this.db.transaction(async tx => {
      const [row] = await tx.update(freeChatOutputs).set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(freeChatOutputs.threadId, threadId), eq(freeChatOutputs.id, outputId), isNull(freeChatOutputs.deletedAt))).returning({ id: freeChatOutputs.id })
      if (!row) return false
      await tx.update(freeChatConversations).set({ outputCount: sql`greatest(${freeChatConversations.outputCount} - 1, 0)` }).where(eq(freeChatConversations.threadId, threadId))
      return true
    })
  }

  async listOutputRevisions(outputId: string) {
    const rows = await this.db.select({ revision: freeChatOutputRevisions.revision, charCount: sql<number>`length(${freeChatOutputRevisions.content})::int`, createdAt: freeChatOutputRevisions.createdAt })
      .from(freeChatOutputRevisions).where(eq(freeChatOutputRevisions.outputId, outputId)).orderBy(desc(freeChatOutputRevisions.revision))
    return rows.map(row => ({ revision: row.revision, charCount: row.charCount, createdAt: iso(row.createdAt) }))
  }

  async findOutputRevision(outputId: string, revision: number) {
    const [row] = await this.db.select({ content: freeChatOutputRevisions.content }).from(freeChatOutputRevisions)
      .where(and(eq(freeChatOutputRevisions.outputId, outputId), eq(freeChatOutputRevisions.revision, revision)))
    return row?.content
  }

  async findOutputThread(outputId: string) {
    const [row] = await this.db.select({ threadId: freeChatOutputs.threadId }).from(freeChatOutputs).where(eq(freeChatOutputs.id, outputId))
    return row?.threadId
  }

  async countOutputs(threadId: string) {
    const [row] = await this.db.select({ count: sql<number>`count(*)::int` }).from(freeChatOutputs)
      .where(and(eq(freeChatOutputs.threadId, threadId), isNull(freeChatOutputs.deletedAt)))
    return row?.count ?? 0
  }

  // ── Settings ─────────────────────────────────────────────────────────

  async getSettings(accountId: string) {
    const [row] = await this.db.select().from(freeChatSettings).where(eq(freeChatSettings.accountId, accountId))
    return row?.autoCompaction
  }

  async saveSettings(accountId: string, autoCompaction: AutoCompaction) {
    await this.db.insert(freeChatSettings).values({ accountId, autoCompaction })
      .onConflictDoUpdate({ target: freeChatSettings.accountId, set: { autoCompaction, updatedAt: new Date() } })
  }
}
