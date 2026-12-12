import {
  DEFAULT_AUTO_COMPACTION, FREE_CHAT_LIMITS,
  type AutoCompaction, type FreeChatConversation, type FreeChatConversationListResponse, type FreeChatOutline,
} from '@mina/contracts/modules/free-chat'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { MinaLocale } from '@mina/i18n'

import type { FreeChatPresetsService } from './presets.service'
import type { FreeChatRepository } from '../free-chat.repository'
import { conversationNotFound, limitReached, packNotFound, presetNotFound, projectNotFound } from '../free-chat-errors'
import type { FreeChatLanesService, LaneRequest } from './lanes.service'
import type { FreeChatMessagesService, OutgoingMessage } from './messages.service'
import type { FreeChatNotifier } from './notifier'
import type { ConversationPurger, FreeChatRuntime } from './ports'
import { conversationSummaryView, outputSummaryView } from './views'

const OUTLINE_LIMIT = 2_000
/** Deleted conversations wait this long (for undo) before they are removed for good. */
export const CONVERSATION_PURGE_DELAY_MS = 24 * 60 * 60 * 1000

const cursorOf = (at: string, id: string) => Buffer.from(JSON.stringify([at, id])).toString('base64url')
const parseCursor = (cursor: string): { at: string; id: string } | undefined => {
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as [string, string]
    return typeof at === 'string' && typeof id === 'string' && Number.isFinite(Date.parse(at)) ? { at, id } : undefined
  } catch { return undefined }
}

/** Conversations (docs/design/free-chat/01 §2): list, first screen, settings and their lifecycle. */
export class FreeChatConversationsService {
  constructor(
    private readonly repository: FreeChatRepository,
    private readonly runtime: FreeChatRuntime,
    private readonly lanes: FreeChatLanesService,
    private readonly messages: FreeChatMessagesService,
    private readonly notifier: FreeChatNotifier,
    private readonly purger: ConversationPurger,
    private readonly presets?: FreeChatPresetsService,
  ) {}

  async list(accountId: string, query: { cursor?: string | undefined; limit: number; q?: string | undefined; projectId?: string | undefined; unfiled?: boolean | undefined }): Promise<FreeChatConversationListResponse> {
    const before = query.cursor ? parseCursor(query.cursor) : undefined
    // A project's list holds its pinned conversations in place; only the full list lifts them out.
    const [pinned, rows] = await Promise.all([
      before || query.projectId ? Promise.resolve([]) : this.repository.listPinnedConversations(accountId),
      this.repository.listConversations({ accountId, limit: query.limit + 1, ...(before ? { before } : {}), ...(query.q ? { q: query.q } : {}),
        ...(query.projectId ? { projectId: query.projectId } : {}), ...(query.unfiled ? { unfiled: true } : {}) }),
    ])
    const page = rows.slice(0, query.limit)
    const last = page.at(-1)
    return {
      pinned: pinned.filter(item => (!query.unfiled || !item.projectId) && (!query.q || item.title?.toLowerCase().includes(query.q.toLowerCase()))).map(conversationSummaryView),
      items: page.map(conversationSummaryView),
      ...(rows.length > query.limit && last ? { nextCursor: cursorOf(last.lastMessageAt ?? last.createdAt, last.threadId) } : {}),
    }
  }

  async create(accountId: string, userId: string, input: { packId?: string | null | undefined; presetId?: string | null | undefined; model?: string | undefined; projectId?: string | undefined; message?: OutgoingMessage | undefined }, locale: MinaLocale, sourceClientId?: string) {
    if (input.projectId && !await this.repository.findProject(accountId, input.projectId)) throw projectNotFound()
    const preset = input.presetId ? await (this.presets ? this.presets.findPreset(accountId, input.presetId) : this.repository.findPreset(accountId, input.presetId)) : undefined
    if (input.presetId && !preset) throw presetNotFound()
    const packId = input.packId === undefined ? preset?.packId : input.packId ?? undefined
    if (packId && !await (this.presets ? this.presets.findPack(accountId, packId) : this.repository.findPack(accountId, packId))) throw packNotFound()
    if (preset && preset.packId !== packId) throw presetNotFound()
    const thread = await this.runtime.createThread(accountId, { purpose: 'free_chat' }, userId)
    const request: LaneRequest = { presetId: input.presetId ?? null, carry: { mode: 'none' } }
    const composed = await this.lanes.compose(accountId, undefined, request, locale)
    await this.repository.createConversation({ threadId: thread.id, accountId, userId, lane: composed.lane,
      ...(packId ? { packId } : {}), ...(input.projectId ? { projectId: input.projectId } : {}) })
    if (input.projectId) this.notifier.projects(accountId)
    if (input.model) await this.runtime.chooseThreadModel(accountId, thread.id, input.model)
    let message: ChatMessage | undefined
    if (input.message) message = await this.messages.send(accountId, userId, thread.id, { ...input.message, laneId: composed.lane.id }, locale, sourceClientId)
    await this.notifier.conversation(accountId, thread.id)
    return { item: await this.get(accountId, thread.id), ...(message ? { message } : {}) }
  }

  async get(accountId: string, threadId: string): Promise<FreeChatConversation> {
    const conversation = await this.repository.findConversation(accountId, threadId)
    if (!conversation) throw conversationNotFound()
    const [lanes, outputs, account] = await Promise.all([
      this.repository.listLanes(threadId), this.repository.listOutputs(threadId), this.repository.getSettings(accountId),
    ])
    return {
      ...conversationSummaryView(conversation),
      packId: conversation.packId ?? null,
      activeLaneId: conversation.activeLaneId,
      lanes: await this.lanes.views(accountId, lanes),
      outputs: outputs.map(outputSummaryView),
      autoCompaction: conversation.autoCompaction ?? null,
      accountAutoCompaction: account ?? DEFAULT_AUTO_COMPACTION,
    }
  }

  async update(accountId: string, threadId: string, input: { title?: string | undefined; pinned?: boolean | undefined; model?: string | null | undefined; read?: true | undefined; autoCompaction?: AutoCompaction | null | undefined; packId?: string | null | undefined; projectId?: string | null | undefined }): Promise<FreeChatConversation> {
    const conversation = await this.repository.findConversation(accountId, threadId)
    if (!conversation) throw conversationNotFound()
    if (input.projectId && !await this.repository.findProject(accountId, input.projectId)) throw projectNotFound()
    if (input.packId && !await (this.presets ? this.presets.findPack(accountId, input.packId) : this.repository.findPack(accountId, input.packId))) throw packNotFound()
    if (input.title !== undefined) await this.runtime.renameThread(accountId, threadId, input.title)
    if (input.model !== undefined) await this.runtime.chooseThreadModel(accountId, threadId, input.model)
    if (input.pinned && !conversation.pinnedAt && await this.repository.countPinned(accountId) >= FREE_CHAT_LIMITS.pinnedConversations) {
      throw limitReached('pinned', FREE_CHAT_LIMITS.pinnedConversations)
    }
    await this.repository.updateConversation(accountId, threadId, {
      ...(input.pinned !== undefined ? { pinnedAt: input.pinned ? (conversation.pinnedAt ?? new Date().toISOString()) : null } : {}),
      ...(input.read ? { lastReadAt: new Date().toISOString() } : {}),
      ...(input.autoCompaction !== undefined ? { autoCompaction: input.autoCompaction } : {}),
      ...(input.packId !== undefined ? { packId: input.packId } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    })
    await this.notifier.conversation(accountId, threadId)
    if (input.projectId !== undefined && input.projectId !== (conversation.projectId ?? null)) this.notifier.projects(accountId)
    return this.get(accountId, threadId)
  }

  async remove(accountId: string, threadId: string): Promise<void> {
    const conversation = await this.repository.findConversation(accountId, threadId)
    if (!conversation || !await this.repository.updateConversation(accountId, threadId, { deletedAt: new Date().toISOString(), pinnedAt: null })) throw conversationNotFound()
    this.notifier.removed(accountId, threadId)
    if (conversation.projectId) this.notifier.projects(accountId)
  }

  async restore(accountId: string, threadId: string): Promise<FreeChatConversation> {
    if (!await this.repository.updateConversation(accountId, threadId, { deletedAt: null })) throw conversationNotFound()
    await this.notifier.conversation(accountId, threadId)
    const restored = await this.get(accountId, threadId)
    if (restored.projectId) this.notifier.projects(accountId)
    return restored
  }

  async outline(accountId: string, threadId: string, laneId?: string): Promise<FreeChatOutline> {
    if (!await this.repository.findConversation(accountId, threadId)) throw conversationNotFound()
    const [outline, lanes] = await Promise.all([this.repository.outline(threadId, laneId, OUTLINE_LIMIT), this.repository.laneStats(threadId)])
    return { items: outline.items, lanes, truncated: outline.truncated }
  }

  async settings(accountId: string): Promise<{ autoCompaction: AutoCompaction }> {
    return { autoCompaction: await this.repository.getSettings(accountId) ?? DEFAULT_AUTO_COMPACTION }
  }

  async saveSettings(accountId: string, autoCompaction: AutoCompaction): Promise<{ autoCompaction: AutoCompaction }> {
    await this.repository.saveSettings(accountId, autoCompaction)
    return { autoCompaction }
  }

  /** Scheduler phase: conversations deleted past the undo window go for good. Safe on several replicas. */
  async purgeDeleted(now = Date.now(), limit = 100): Promise<number> {
    const ids = await this.repository.listDeletedConversations(new Date(now - CONVERSATION_PURGE_DELAY_MS).toISOString(), limit)
    await this.purger(ids)
    return ids.length
  }
}
