import type { ChatEvent } from '@mina/contracts/modules/chat'
import { appLogger } from '../../lib/logger/logger'

type ChatEventListener = (event: ChatEvent) => void

export interface ChatEventPublisher {
  publish(event: ChatEvent): void
}

export interface ChatEventSubscriber {
  subscribe(threadId: string, listener: ChatEventListener): () => void
}

export interface ChatEventBus extends ChatEventPublisher, ChatEventSubscriber {}

export class InMemoryChatEventBus implements ChatEventBus {
  readonly #listeners = new Map<string, Set<ChatEventListener>>()

  // The relay missed an interval. Refresh each local subscriber once, without
  // sending the recovery signal back through Redis.
  resynchronize(namespace:string):void {
    for(const threadId of this.#listeners.keys()){
      this.publish({type:'chat.signal',id:createChatEventId(),threadId,createdAt:new Date().toISOString(),namespace,kind:'session'})
    }
  }

  publish(event: ChatEvent): void {
    const listeners = this.#listeners.get(event.threadId)
    if (!listeners) {
      return
    }
    for (const listener of listeners) {
      try {
        listener(event)
      } catch {
        // A broken connection must not fail generation or another subscriber.
        listeners.delete(listener)
        appLogger.warn({ eventType: event.type }, 'Removed failing chat event subscriber')
      }
    }
    if (listeners.size === 0) this.#listeners.delete(event.threadId)
  }

  subscribe(threadId: string, listener: ChatEventListener): () => void {
    const listeners = this.#listeners.get(threadId) ?? new Set<ChatEventListener>()
    listeners.add(listener)
    this.#listeners.set(threadId, listeners)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) {
        this.#listeners.delete(threadId)
      }
    }
  }
}

export const createChatEventId = (): string => `chat_event_${crypto.randomUUID()}`
