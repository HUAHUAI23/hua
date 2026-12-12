import { describe, expect, test } from 'bun:test'
import type { ChatMessage, ChatMessageDeltaEvent } from '@mina/contracts/modules/chat'
import { ChatStreamConsumer } from './chat-stream-consumer'

const at = '2026-01-01T00:00:00.000Z'
const message = (patch: Partial<ChatMessage> = {}): ChatMessage => ({ id: 'message', threadId: 'thread', accountId: 'account',
  role: 'assistant', status: 'streaming', orderIndex: 1, parts: [{ type: 'text', text: '' }],
  createdAt: at, updatedAt: at, generation: { runId: 'run', attempt: 1 }, ...patch })
const delta = (sequence: number, patch: Partial<ChatMessageDeltaEvent> = {}): ChatMessageDeltaEvent => ({
  id: `event-${sequence}`, threadId: 'thread', messageId: 'message', type: 'chat.message.delta', protocol: 2,
  createdAt: at, runId: 'run', attempt: 1, sequence, offset: sequence - 1, delta: 'a', ...patch,
})
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 100 && !condition(); i++) await pause(5)
  expect(condition()).toBe(true)
}
const setup = (recover: (id: string, signal: AbortSignal) => Promise<ChatMessage>) => {
  const cache = new Map([['message', message()]])
  const writes: ChatMessage[][] = []
  let overflows = 0
  const stream = new ChatStreamConsumer({ read: id => cache.get(id),
    write: messages => { writes.push(messages); for (const item of messages) cache.set(item.id, item) },
    recover, overflow: () => { overflows++ }, intervalMs: 10, retryMs: 10 })
  return { stream, cache, writes, overflows: () => overflows }
}

describe('chat stream consumption and bounded recovery', () => {
  test('coalesces 1000 contiguous packets into one cache write and accepts final output immediately', () => {
    const { stream, cache, writes } = setup(async () => { throw new Error('Unexpected recovery') })
    try {
      for (let sequence = 1; sequence <= 1000; sequence++) stream.receive(delta(sequence))
      expect(writes).toHaveLength(0)
      stream.flush()
      expect(writes).toHaveLength(1)
      expect(cache.get('message')?.parts).toEqual([{ type: 'text', text: 'a'.repeat(1000) }])
      stream.receive(delta(1001))
      expect(stream.settle(message({ status: 'sent', parts: [{ type: 'text', text: 'final' }] }))).toBe(true)
      stream.flush()
      expect(writes).toHaveLength(2)
      expect(cache.get('message')?.status).toBe('sent')
      stream.receive(delta(1002)); stream.flush()
      expect(writes).toHaveLength(2)
    } finally { stream.close() }
  })

  test('a burst of gaps has only one in-flight recovery and does not roll back a newer preview', async () => {
    const pending = deferred<ChatMessage>()
    let calls = 0
    const { stream, cache } = setup(async () => { calls++; return pending.promise })
    try {
      stream.receive(delta(3))
      stream.receive({ type: 'chat.message.snapshot', protocol: 2, id: 'snapshot', threadId: 'thread', messageId: 'message', createdAt: at,
        text: 'aaa', stream: { runId: 'run', attempt: 1, sequence: 3, offset: 0, length: 3 } })
      for (let sequence = 4; sequence <= 100; sequence++) stream.receive(delta(sequence))
      stream.flush()
      pending.resolve(message({ parts: [{ type: 'text', text: 'aa' }],
        stream: { runId: 'run', attempt: 1, sequence: 2, offset: 0, length: 2 } }))
      await pause(35)
      expect(calls).toBe(1)
      expect(cache.get('message')?.stream?.sequence).toBe(100)
    } finally { stream.close() }
  })

  test('HTTP repair is retried until it covers the wanted sequence, then subsequent deltas append', async () => {
    let calls = 0
    const { stream, cache } = setup(async () => {
      const sequence = ++calls === 1 ? 2 : 5
      return message({ parts: [{ type: 'text', text: 'a'.repeat(sequence) }],
        stream: { runId: 'run', attempt: 1, sequence, offset: 0, length: sequence } })
    })
    try {
      stream.receive(delta(5))
      await until(() => cache.get('message')?.stream?.sequence === 5)
      stream.receive(delta(6)); stream.flush()
      expect(calls).toBe(2)
      expect(cache.get('message')?.parts).toEqual([{ type: 'text', text: 'aaaaaa' }])
    } finally { stream.close() }
  })

  test('retry fencing rejects old terminal messages and stale HTTP completion', async () => {
    const pending = deferred<ChatMessage>()
    const { stream, cache } = setup(() => pending.promise)
    try {
      stream.receive(delta(3))
      stream.receive(delta(1, { attempt: 2, delta: 'new' })); stream.flush()
      expect(stream.settle(message({ status: 'failed', updatedAt: '2099-01-01T00:00:00.000Z' }))).toBe(false)
      pending.resolve(message({ status: 'sent', parts: [{ type: 'text', text: 'old final' }] }))
      await pause(30)
      expect(cache.get('message')?.generation?.attempt).toBe(2)
      expect(cache.get('message')?.parts).toEqual([{ type: 'text', text: 'new' }])
    } finally { stream.close() }
  })

  test('closing aborts recovery and discards late replies and buffered writes', async () => {
    const pending = deferred<ChatMessage>()
    let signal: AbortSignal | undefined
    const { stream, cache, writes } = setup((_id, abort) => { signal = abort; return pending.promise })
    stream.receive(delta(3)); stream.receive(delta(1)); stream.close()
    expect(signal?.aborted).toBe(true)
    pending.resolve(message({ status: 'sent' })); await pause(25)
    expect(writes).toHaveLength(0)
    expect(cache.get('message')?.stream).toBeUndefined()
    expect(stream.settle(message({ status: 'sent' }))).toBe(false)
  })

  test('more than eight distinct missing messages closes the connection instead of accumulating work', async () => {
    const pending = deferred<ChatMessage>()
    let calls = 0
    const { stream, overflows, writes } = setup(async () => { calls++; return pending.promise })
    for (let i = 0; i < 100; i++) stream.receive(delta(3, { messageId: `missing-${i}` }))
    expect(overflows()).toBe(1)
    expect(calls).toBe(1)
    pending.resolve(message()); await pause(20)
    expect(writes).toHaveLength(0)
  })

  test('an authoritative HTTP record for another run stops obsolete recovery loops', async () => {
    let calls = 0
    const { stream, cache } = setup(async () => { calls++; return message({ generation: { runId: 'replacement', attempt: 1 }, status: 'sent' }) })
    try {
      stream.receive(delta(3)); await pause(35)
      expect(calls).toBe(1)
      // Equal-time foreign generations cannot overwrite a known generation merely by arriving late.
      expect(cache.get('message')?.generation?.runId).toBe('run')
    } finally { stream.close() }
  })
})
