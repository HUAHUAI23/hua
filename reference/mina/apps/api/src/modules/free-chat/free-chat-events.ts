import type { FreeChatAccountEvent } from '@mina/contracts/modules/free-chat'

import { appLogger } from '../../lib/logger/logger'

/** Account-scoped live events of the free chat workspace; one socket per browser tab. */
export interface FreeChatEventEnvelope { accountId: string; event: FreeChatAccountEvent }

type Listener = (envelope: FreeChatEventEnvelope) => void

export interface FreeChatEventBus {
  publish(envelope: FreeChatEventEnvelope): void
  subscribe(accountId: string, listener: Listener): () => void
}

export class InMemoryFreeChatEventBus implements FreeChatEventBus {
  readonly #listeners = new Map<string, Set<Listener>>()

  publish(envelope: FreeChatEventEnvelope): void {
    const listeners = this.#listeners.get(envelope.accountId)
    if (!listeners) return
    for (const listener of listeners) {
      try { listener(envelope) } catch {
        listeners.delete(listener)
        appLogger.warn({ eventType: envelope.event.type }, 'Removed failing free chat event subscriber')
      }
    }
  }

  subscribe(accountId: string, listener: Listener): () => void {
    const listeners = this.#listeners.get(accountId) ?? new Set<Listener>()
    listeners.add(listener)
    this.#listeners.set(accountId, listeners)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) this.#listeners.delete(accountId)
    }
  }
}

export const freeChatEventId = (): string => `free_chat_event_${crypto.randomUUID()}`
