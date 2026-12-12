import { chatStreamTail, type ChatMessageDeltaEvent, type ChatMessageSnapshotEvent } from '@mina/contracts/modules/chat'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import { createChatEventId } from './chat-event-bus'

export type LiveStreamOwner = { accountId: string; threadId: string; messageId: string }
type StreamEvent = ChatMessageDeltaEvent | ChatMessageSnapshotEvent

/**
 * The in-flight text of assistant replies, readable by every replica. The replica running a
 * reply records each published delta before publishing it, so a reader that has seen sequence
 * N can always read at least N. A replica serving its own run reads memory instead.
 */
export interface ChatLiveStreamStore {
  /** Fire and forget; `replace` is the stream's current tail and cursor, used when appending cannot continue. */
  record(owner: LiveStreamOwner, event: StreamEvent, replace: () => ChatMessageSnapshotEvent): void
  read(messageId: string): Promise<(ChatMessageSnapshotEvent & { accountId: string }) | undefined>
  readThread(threadId: string): Promise<(ChatMessageSnapshotEvent & { accountId: string }) | undefined>
  clear(owner: LiveStreamOwner): void
}

const TTL_SECONDS = 120
// Appending keeps each write as small as its delta; past this the key is rewritten to its tail.
const MAX_APPENDED_CHARS = 40_000

/**
 * Atomic per message: refuses stale attempts and out-of-order sequences, and refuses an append
 * that does not continue the stored text (expired key, Redis restart) so the writer re-seeds it.
 * KEYS: text, meta, thread index. ARGV: mode, chunk, accountId, threadId, messageId, runId,
 * attempt, sequence, length, base, updatedAt, ttl.
 */
const RECORD_SCRIPT = `
local cur = redis.call('HMGET', KEYS[2], 'runId', 'attempt', 'sequence')
local attempt, sequence = tonumber(ARGV[7]), tonumber(ARGV[8])
if cur[1] == ARGV[6] and cur[2] then
  local storedAttempt, storedSequence = tonumber(cur[2]), tonumber(cur[3])
  if storedAttempt > attempt or (storedAttempt == attempt and storedSequence >= sequence) then return 1 end
end
if ARGV[1] == 'replace' then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[12])
  redis.call('HSET', KEYS[2], 'base', ARGV[10])
else
  if cur[1] ~= ARGV[6] or tonumber(cur[2]) ~= attempt or tonumber(cur[3]) ~= sequence - 1 or redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
  redis.call('APPEND', KEYS[1], ARGV[2])
  redis.call('EXPIRE', KEYS[1], ARGV[12])
end
redis.call('HSET', KEYS[2], 'accountId', ARGV[3], 'threadId', ARGV[4], 'messageId', ARGV[5], 'runId', ARGV[6],
  'attempt', ARGV[7], 'sequence', ARGV[8], 'length', ARGV[9], 'updatedAt', ARGV[11])
redis.call('EXPIRE', KEYS[2], ARGV[12])
redis.call('SET', KEYS[3], ARGV[5], 'EX', ARGV[12])
return 1
`

export class RedisChatLiveStreamStore implements ChatLiveStreamStore {
  readonly #appended = new Map<string, number>()
  readonly #reseed = new Set<string>()

  constructor(private readonly bridge: Pick<RealtimeBridge, 'command'>, private readonly prefix = 'mina') {}

  record(owner: LiveStreamOwner, event: StreamEvent, replace: () => ChatMessageSnapshotEvent): void {
    const appended = (this.#appended.get(owner.messageId) ?? 0) + (event.type === 'chat.message.delta' ? event.delta.length : 0)
    const reseed = event.type === 'chat.message.snapshot' || this.#reseed.delete(owner.messageId) || appended > MAX_APPENDED_CHARS
    const snapshot = reseed ? (event.type === 'chat.message.snapshot' ? event : replace()) : undefined
    const cursor = snapshot?.stream ?? (event.type === 'chat.message.delta'
      ? { runId: event.runId, attempt: event.attempt, sequence: event.sequence, length: event.offset + event.delta.length } : undefined)
    if (!cursor) return
    this.#appended.set(owner.messageId, snapshot ? 0 : appended)
    const keys = this.#keys(owner.messageId, owner.threadId)
    void this.bridge.command('EVAL', [RECORD_SCRIPT, '3', keys.text, keys.meta, keys.thread,
      snapshot ? 'replace' : 'append', snapshot ? snapshot.text : (event as ChatMessageDeltaEvent).delta,
      owner.accountId, owner.threadId, owner.messageId, cursor.runId, String(cursor.attempt), String(cursor.sequence),
      String(cursor.length), String(snapshot ? snapshot.stream.offset : 0), event.createdAt, String(TTL_SECONDS)])
      .then(result => { if (Number(result) === 0) this.#reseed.add(owner.messageId) })
      .catch(() => { this.#reseed.add(owner.messageId) })
  }

  async read(messageId: string) {
    const keys = this.#keys(messageId, '')
    const [text, meta] = await Promise.all([
      this.bridge.command('GET', [keys.text]) as Promise<string | null>,
      this.bridge.command('HGETALL', [keys.meta]) as Promise<Record<string, string> | null>,
    ])
    if (typeof text !== 'string' || !meta?.runId) return undefined
    const length = Number(meta.length), base = Number(meta.base ?? 0)
    // A stored text that does not span its cursor cannot seed a client; let the owner re-seed it.
    if (!Number.isSafeInteger(length) || length - base !== text.length) return undefined
    const tail = chatStreamTail(text)
    return {
      accountId: meta.accountId ?? '', protocol: 2 as const, id: createChatEventId(), createdAt: meta.updatedAt ?? new Date().toISOString(),
      messageId, threadId: meta.threadId ?? '', type: 'chat.message.snapshot' as const, text: tail,
      stream: { runId: meta.runId, attempt: Number(meta.attempt), sequence: Number(meta.sequence), offset: length - tail.length, length },
    }
  }

  async readThread(threadId: string) {
    const messageId = await this.bridge.command('GET', [this.#keys('', threadId).thread]) as string | null
    return messageId ? this.read(messageId) : undefined
  }

  clear(owner: LiveStreamOwner): void {
    this.#appended.delete(owner.messageId)
    this.#reseed.delete(owner.messageId)
    const keys = this.#keys(owner.messageId, owner.threadId)
    void this.bridge.command('DEL', [keys.text, keys.meta]).catch(() => undefined)
  }

  #keys(messageId: string, threadId: string) {
    return {
      text: `${this.prefix}:live:${messageId}:text`,
      meta: `${this.prefix}:live:${messageId}:meta`,
      thread: `${this.prefix}:live-thread:${threadId}`,
    }
  }
}

/** Test double sharing in-flight text between in-process "replicas". */
export class InMemoryChatLiveStreamStore implements ChatLiveStreamStore {
  readonly #byMessage = new Map<string, ChatMessageSnapshotEvent & { accountId: string }>()
  readonly #byThread = new Map<string, string>()
  record(owner: LiveStreamOwner, _event: StreamEvent, replace: () => ChatMessageSnapshotEvent): void {
    this.#byMessage.set(owner.messageId, { ...replace(), accountId: owner.accountId })
    this.#byThread.set(owner.threadId, owner.messageId)
  }
  async read(messageId: string) { return this.#byMessage.get(messageId) }
  async readThread(threadId: string) { const id = this.#byThread.get(threadId); return id ? this.#byMessage.get(id) : undefined }
  clear(owner: LiveStreamOwner): void { this.#byMessage.delete(owner.messageId) }
}
