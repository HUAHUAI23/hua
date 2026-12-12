import { CHAT_STREAM_DELTA_CHARS, chatStreamTail, type ChatGeneration, type ChatMessageDeltaEvent,
  type ChatMessageSnapshotEvent, type ChatStreamCursor } from '@mina/contracts/modules/chat'
import { createChatEventId } from './chat-event-bus'

/** One active attempt: bounded published tail and pending delta; no per-token database writes. */
export class LiveChatStream {
  #tail = ''
  #pending = ''
  #length = 0
  #sequence = 0
  #closed = false
  #timer: ReturnType<typeof setTimeout> | undefined
  #updatedAt = new Date().toISOString()

  constructor(readonly owner: { accountId: string; threadId: string; messageId: string } & ChatGeneration,
    private readonly publish: (event: ChatMessageDeltaEvent | ChatMessageSnapshotEvent) => void,
    private readonly intervalMs = 50) {}

  get updatedAt(): string { return this.#updatedAt }
  get text(): string { return this.#tail }
  get cursor(): ChatStreamCursor {
    return { runId: this.owner.runId, attempt: this.owner.attempt, sequence: this.#sequence,
      offset: this.#length - this.#tail.length, length: this.#length }
  }

  snapshot(): ChatMessageSnapshotEvent {
    return { ...this.#base(), type: 'chat.message.snapshot', stream: this.cursor, text: this.#tail }
  }

  start(): void { this.publish(this.snapshot()) }

  append(delta: string, cumulativeText: string): void {
    if (this.#closed) return
    if (cumulativeText.length !== this.#length + this.#pending.length + delta.length) {
      // A responder changed phases/replaced its draft. Explicit replacement, never a false append.
      this.#pending = ''; clearTimeout(this.#timer); this.#timer = undefined
      this.#tail = chatStreamTail(cumulativeText); this.#length = cumulativeText.length
      this.#sequence++; this.#updatedAt = new Date().toISOString()
      this.publish(this.snapshot())
      return
    }
    for (let at = 0; at < delta.length;) {
      const take = Math.min(CHAT_STREAM_DELTA_CHARS - this.#pending.length, delta.length - at)
      this.#pending += delta.slice(at, at + take); at += take
      if (this.#pending.length >= CHAT_STREAM_DELTA_CHARS) this.flush()
    }
    if (this.#sequence === 0) this.flush()
    else if (this.#pending && !this.#timer) this.#timer = setTimeout(() => this.flush(), this.intervalMs)
  }

  flush(): void {
    clearTimeout(this.#timer); this.#timer = undefined
    if (!this.#pending || this.#closed) return
    const delta = this.#pending; this.#pending = ''
    const offset = this.#length
    this.#length += delta.length; this.#tail = chatStreamTail(this.#tail + delta)
    this.#sequence++; this.#updatedAt = new Date().toISOString()
    this.publish({ ...this.#base(), type: 'chat.message.delta', runId: this.owner.runId,
      attempt: this.owner.attempt, sequence: this.#sequence, offset, delta })
  }

  close(): void { this.#closed = true; clearTimeout(this.#timer); this.#timer = undefined; this.#pending = '' }
  #base() { return { protocol: 2 as const, id: createChatEventId(), createdAt: this.#updatedAt,
    messageId: this.owner.messageId, threadId: this.owner.threadId } }
}
