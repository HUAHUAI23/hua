import type { FreeChatAccountEvent, FreeChatLane } from '@mina/contracts/modules/free-chat'

import type { FreeChatEventBus } from '../free-chat-events'
import { freeChatEventId } from '../free-chat-events'
import type { FreeChatRepository } from '../free-chat.repository'
import { conversationSummaryView } from './views'

type Payload<T extends FreeChatAccountEvent['type']> = Omit<Extract<FreeChatAccountEvent, { type: T }>, 'id' | 'createdAt' | 'type'>

/** Publishes the account-level events open pages follow (docs/design/free-chat/02 §6). */
export class FreeChatNotifier {
  constructor(private readonly bus: FreeChatEventBus, private readonly repository: FreeChatRepository) {}

  async conversation(accountId: string, threadId: string): Promise<void> {
    const record = await this.repository.findConversation(accountId, threadId)
    if (record) this.emit(accountId, 'free_chat.conversation.upserted', { conversation: conversationSummaryView(record) })
  }

  removed(accountId: string, conversationId: string): void {
    this.emit(accountId, 'free_chat.conversation.removed', { conversationId })
  }

  lane(accountId: string, conversationId: string, lane: FreeChatLane): void {
    this.emit(accountId, 'free_chat.lane.upserted', { conversationId, lane })
  }

  activated(accountId: string, conversationId: string, laneId: string): void {
    this.emit(accountId, 'free_chat.lane.activated', { conversationId, laneId })
  }

  /** A project was added, renamed or removed, or a conversation moved between projects. */
  projects(accountId: string): void {
    this.emit(accountId, 'free_chat.projects.changed', {})
  }

  outputs(accountId: string, conversationId: string): void {
    this.emit(accountId, 'free_chat.outputs.changed', { conversationId })
  }

  private emit<T extends FreeChatAccountEvent['type']>(accountId: string, type: T, payload: Payload<T>): void {
    this.bus.publish({ accountId, event: { ...payload, type, id: freeChatEventId(), createdAt: new Date().toISOString() } as FreeChatAccountEvent })
  }
}
