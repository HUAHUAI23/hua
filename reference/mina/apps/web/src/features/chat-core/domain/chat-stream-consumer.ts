import type { ChatMessage, ChatMessageDeltaEvent, ChatMessageSnapshotEvent } from '@mina/contracts/modules/chat'
import { applyChatStreamEvent, upsertChatMessage } from './chat-message-cache'

type Event = ChatMessageDeltaEvent | ChatMessageSnapshotEvent
type Wanted = { runId: string; attempt: number; sequence: number }

/** Batches only active message previews and recovers gaps with one HTTP read at a time. */
export class ChatStreamConsumer {
  readonly #pending = new Map<string, ChatMessage>()
  readonly #wanted = new Map<string, Wanted>()
  readonly #abort = new AbortController()
  #timer: ReturnType<typeof setTimeout> | undefined
  #retry: ReturnType<typeof setTimeout> | undefined
  #recovering = false
  #stopped = false

  constructor(private readonly io: {
    read(id: string): ChatMessage | undefined
    write(messages: ChatMessage[]): void
    recover(id: string, signal: AbortSignal): Promise<ChatMessage>
    overflow(): void
    intervalMs?: number
    retryMs?: number
  }) {}

  receive(event: Event): void {
    if (this.#stopped) return
    const current = this.#current(event.messageId)
    const result = applyChatStreamEvent(current, event)
    if (result.message) {
      this.#pending.set(event.messageId, result.message)
      this.#timer ??= setTimeout(() => this.flush(), this.io.intervalMs ?? 50)
    }
    if (result.recover) {
      const target = event.type === 'chat.message.snapshot' ? event.stream : event
      const prior = this.#wanted.get(event.messageId)
      if (!prior || target.runId !== prior.runId || target.attempt > prior.attempt
        || (target.attempt === prior.attempt && target.sequence > prior.sequence)) {
        this.#wanted.set(event.messageId, { runId: target.runId, attempt: target.attempt, sequence: target.sequence })
      }
      void this.#recover()
    }
    if (this.#pending.size > 8 || this.#wanted.size > 8) { this.close(); this.io.overflow() }
  }

  /** A durable update always supersedes pending previews of its attempt. */
  settle(message: ChatMessage): boolean {
    if (this.#stopped) return false
    const current = this.#current(message.id)
    const merged = upsertChatMessage(current ? { items: [current] } : undefined, message).items[0]!
    if (merged === current) return false
    this.#pending.delete(message.id)
    this.io.write([merged])
    if (this.#satisfied(message.id)) this.#wanted.delete(message.id)
    return true
  }

  flush(): void {
    clearTimeout(this.#timer); this.#timer = undefined
    if (this.#stopped || !this.#pending.size) return
    const messages = [...this.#pending.values()]; this.#pending.clear()
    this.io.write(messages)
  }

  close(): void {
    this.#stopped = true; this.#abort.abort()
    clearTimeout(this.#timer); clearTimeout(this.#retry)
    this.#pending.clear(); this.#wanted.clear()
  }

  #current(id: string): ChatMessage | undefined { return this.#pending.get(id) ?? this.io.read(id) }
  #satisfied(id: string): boolean {
    const wanted = this.#wanted.get(id)
    if (!wanted) return true
    const current = this.#current(id)
    if (!current?.generation) return false
    if (current.generation.runId !== wanted.runId) return false
    if (current.generation.attempt > wanted.attempt) return true
    if (current.generation.attempt < wanted.attempt) return false
    return !['streaming', 'retrying'].includes(current.status) || (current.stream?.sequence ?? -1) >= wanted.sequence
  }

  async #recover(): Promise<void> {
    if (this.#stopped || this.#recovering || this.#retry) return
    const id = this.#wanted.keys().next().value
    if (!id) return
    if (this.#satisfied(id)) { this.#wanted.delete(id); void this.#recover(); return }
    this.#recovering = true
    const request = new AbortController()
    const cancel = () => request.abort()
    this.#abort.signal.addEventListener('abort', cancel, { once: true })
    const timeout = setTimeout(cancel, 30_000)
    const requested = this.#wanted.get(id)
    try {
      const message = await this.io.recover(id, request.signal)
      if (!this.#stopped) {
        this.settle(message)
        if (this.#wanted.get(id) === requested && message.generation?.runId !== requested?.runId) this.#wanted.delete(id)
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'status' in error && [401, 403, 404].includes(Number(error.status))) this.#wanted.delete(id)
    } finally {
      clearTimeout(timeout); this.#abort.signal.removeEventListener('abort', cancel)
      this.#recovering = false
      const wanted = this.#wanted.get(id)
      if (wanted) { this.#wanted.delete(id); this.#wanted.set(id, wanted) }
      if (!this.#stopped && this.#wanted.size) this.#retry = setTimeout(() => {
        this.#retry = undefined; void this.#recover()
      }, this.io.retryMs ?? 1000)
    }
  }
}
