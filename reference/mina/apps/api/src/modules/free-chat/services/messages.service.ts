import type { ChatMessage, ChatMessagePart, CreateChatMessagePartInput } from '@mina/contracts/modules/chat'
import { estimateTokens, FREE_CHAT_LIMITS } from '@mina/contracts/modules/free-chat'
import type { MinaLocale } from '@mina/i18n'

import type { AccountOutputRecord, FreeChatRepository, LaneRecord, OutputRecord } from '../free-chat.repository'
import {
  contextTooLarge, conversationNotFound, editNotLatest, laneNotFound, lanePreparing, limitReached, outputUnavailable,
} from '../free-chat-errors'
import type { ContextWindowResolver } from '../context/assemble'
import { fitsFreeChatInput, CONTEXT_OVERHEAD_TOKENS } from '../context/budget'
import type { FreeChatCaches } from '../context/caches'
import { isCompressionMessage } from '../context/turns'
import type { FreeChatNotifier } from './notifier'
import type { FreeChatOutputsService } from './outputs.service'
import type { FreeChatRuntime } from './ports'

export type OutgoingPart = CreateChatMessagePartInput | { type: 'output_ref'; outputId: string }
export interface OutgoingMessage { clientMessageId?: string | undefined; parts: OutgoingPart[] }

/** A referenced output: this conversation's own, or another conversation's to take in on send. */
type ResolvedReference = { local: OutputRecord } | { foreign: AccountOutputRecord }

/**
 * Sending, regenerating, editing and switching versions (docs/design/free-chat/01 §6). Output
 * references are resolved here and pinned to the revision sent; one from another conversation is
 * taken in as a copy first. The chat runtime does the rest.
 */
export class FreeChatMessagesService {
  constructor(
    private readonly repository: FreeChatRepository,
    private readonly runtime: FreeChatRuntime,
    private readonly caches: FreeChatCaches,
    private readonly windows: ContextWindowResolver,
    private readonly notifier: FreeChatNotifier,
    private readonly outputs: FreeChatOutputsService,
  ) {}

  async send(accountId: string, userId: string, threadId: string, input: OutgoingMessage & { laneId: string }, locale: MinaLocale, sourceClientId?: string): Promise<ChatMessage> {
    const conversation = await this.repository.findConversation(accountId, threadId)
    if (!conversation) throw conversationNotFound()
    const lane = await this.repository.findLane(threadId, input.laneId)
    if (!lane) throw laneNotFound()
    if (lane.status === 'preparing') throw lanePreparing()
    const { plain, resolved, extraTokens } = await this.resolveParts(accountId, threadId, input.parts)
    await this.assertInputFits(accountId, conversation.model, lane, plain, extraTokens)
    const references = await this.pin(accountId, userId, threadId, resolved)
    if (conversation.activeLaneId !== lane.id) {
      await this.repository.updateConversation(accountId, threadId, { activeLaneId: lane.id })
      this.notifier.activated(accountId, threadId, lane.id)
    }
    const message = await this.runtime.createMessage(accountId, userId, threadId, {
      parts: plain, ...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {}),
    }, {
      locale, ...(sourceClientId ? { sourceClientId } : {}),
      placement: { chainKey: 'conversation.free', laneId: lane.id, extraTokens, appendParts: references },
    })
    await this.repository.touchLane(threadId, lane.id, message.createdAt)
    if (lane.status === 'failed') await this.repository.setLaneStatus(threadId, lane.id, 'ready')
    return message
  }

  async regenerate(accountId: string, userId: string, threadId: string, messageId: string, model: string | undefined, locale: MinaLocale) {
    const { assistant } = await this.latestTurn(accountId, threadId, messageId, 'assistant')
    return this.runtime.requeueAssistantVersion(accountId, userId, threadId, { assistantMessageId: assistant, locale, ...(model ? { model } : {}) })
  }

  async edit(accountId: string, userId: string, threadId: string, messageId: string, parts: OutgoingPart[], locale: MinaLocale) {
    const { assistant, conversation, lane } = await this.latestTurn(accountId, threadId, messageId, 'user')
    const { plain, resolved, extraTokens } = await this.resolveParts(accountId, threadId, parts)
    await this.assertInputFits(accountId, conversation.model, lane, plain, extraTokens)
    const references = await this.pin(accountId, userId, threadId, resolved)
    return this.runtime.requeueAssistantVersion(accountId, userId, threadId, {
      assistantMessageId: assistant, locale, editUser: { messageId, parts: plain, appendParts: references, extraTokens },
    })
  }

  async selectVersion(accountId: string, threadId: string, messageId: string, version: number) {
    if (!await this.repository.findConversation(accountId, threadId)) throw conversationNotFound()
    return this.runtime.selectMessageVersion(accountId, threadId, messageId, version)
  }

  async versions(accountId: string, threadId: string, messageId: string) {
    if (!await this.repository.findConversation(accountId, threadId)) throw conversationNotFound()
    return (await this.runtime.listMessageVersions(accountId, threadId, messageId)).map(({ parts: _parts, ...version }) => version)
  }

  /**
   * Regenerate and in-place edit apply to a lane's latest turn only; anything earlier continues in
   * a new lane, so later turns never rest on an answer that changed under them.
   */
  private async latestTurn(accountId: string, threadId: string, messageId: string, role: 'user' | 'assistant') {
    const conversation = await this.repository.findConversation(accountId, threadId)
    if (!conversation) throw conversationNotFound()
    const meta = await this.repository.findMessageMeta(threadId, messageId)
    if (!meta?.laneId || meta.role !== role || isCompressionMessage(meta)) throw editNotLatest()
    const lane = await this.repository.findLane(threadId, meta.laneId)
    if (!lane) throw laneNotFound()
    if (lane.status === 'preparing') throw lanePreparing()
    const recent = await this.repository.listMessageMetas({ threadId, limit: 2, lanes: [{ laneId: meta.laneId }] })
    const [latestAssistant, latestUser] = recent
    if (latestAssistant?.role !== 'assistant' || latestUser?.role !== 'user' || latestAssistant.orderIndex !== latestUser.orderIndex + 1) throw editNotLatest()
    if ((role === 'assistant' ? latestAssistant.id : latestUser.id) !== messageId) throw editNotLatest()
    return { assistant: latestAssistant.id, user: latestUser.id, conversation, lane }
  }

  private async assertInputFits(accountId: string, model: string | undefined, lane: LaneRecord, plain: CreateChatMessagePartInput[], extraTokens: number) {
    const window = await this.windows.windowTokens(model, { accountId })
    const revision = lane.systemPreset ?? (lane.presetId && lane.presetRevision ? await this.caches.presetRevision(lane.presetId, lane.presetRevision) : undefined)
    if (!fitsFreeChatInput(estimateTokens(revision?.systemPrompt ?? '') + extraTokens + estimateTokens(plainText(plain)) + CONTEXT_OVERHEAD_TOKENS, window)) throw contextTooLarge()
  }

  /** Every referenced output, read and measured; nothing is written yet. */
  private async resolveParts(accountId: string, threadId: string, parts: readonly OutgoingPart[]) {
    const plain = parts.filter((part): part is CreateChatMessagePartInput => part.type !== 'output_ref')
    const ids = [...new Set(parts.flatMap(part => part.type === 'output_ref' ? [part.outputId] : []))]
    if (ids.length > FREE_CHAT_LIMITS.refsPerMessage) throw limitReached('references', FREE_CHAT_LIMITS.refsPerMessage)
    const resolved: ResolvedReference[] = []
    let extraTokens = 0
    for (const id of ids) {
      const local = await this.repository.findOutput(threadId, id)
      if (local) {
        resolved.push({ local })
        extraTokens += estimateTokens(await this.caches.outputRevision(local.id, local.revision) ?? local.content) + 16
        continue
      }
      const foreign = await this.repository.findAccountOutput(accountId, id)
      if (!foreign) throw outputUnavailable()
      resolved.push({ foreign })
      extraTokens += estimateTokens(foreign.content) + 16
    }
    return { plain, resolved, extraTokens }
  }

  /** The reference parts as sent: each pinned to its revision, another conversation's taken in first. */
  private async pin(accountId: string, userId: string, threadId: string, resolved: readonly ResolvedReference[]): Promise<ChatMessagePart[]> {
    const references = new Map<string, ChatMessagePart>()
    for (const item of resolved) {
      const output = 'local' in item ? item.local : await this.outputs.takeIn(accountId, userId, threadId, item.foreign)
      references.set(output.id, { type: 'output_ref', outputId: output.id, revision: output.revision, name: output.name })
    }
    return [...references.values()]
  }
}

const plainText = (parts: readonly CreateChatMessagePartInput[]): string =>
  parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
