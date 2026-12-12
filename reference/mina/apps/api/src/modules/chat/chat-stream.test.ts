import { describe, expect, test } from 'bun:test'
import { ChatEventSchema, type ChatEvent, type ChatMessageDeltaEvent, type ChatMessageSnapshotEvent } from '@mina/contracts/modules/chat'
import { LiveChatStream } from './live-chat-stream'
import { InMemoryChatEventBus } from './chat-event-bus'

const owner = { accountId: 'account', threadId: 'thread', messageId: 'message', runId: 'run', attempt: 1 }
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const setup = (intervalMs = 50) => {
  const events: Array<ChatMessageDeltaEvent | ChatMessageSnapshotEvent> = []
  const stream = new LiveChatStream(owner, event => events.push(event), intervalMs)
  return { stream, events }
}

describe('bounded live chat protocol', () => {
  test('flushes the last partial packet on a timer without another model token', async () => {
    const { stream, events } = setup(10)
    try {
      stream.start(); stream.append('first', 'first'); stream.append('last', 'firstlast')
      expect(events).toHaveLength(2)
      await pause(30)
      expect(events).toHaveLength(3)
      expect(events[2]).toMatchObject({ type: 'chat.message.delta', sequence: 2, offset: 5, delta: 'last' })
      for (const event of events) expect(ChatEventSchema.safeParse(event).success).toBe(true)
    } finally { stream.close() }
  })

  test('large chunks remain bounded and all deltas reconstruct a long document exactly', () => {
    const { stream, events } = setup()
    try {
      const text = '中😀'.repeat(40000)
      stream.start(); stream.append(text, text); stream.flush()
      const deltas = events.filter(event => event.type === 'chat.message.delta')
      expect(deltas.map(event => event.delta).join('')).toBe(text)
      let length = 0
      for (const event of deltas) {
        expect(event.offset).toBe(length); expect(event.delta.length).toBeLessThanOrEqual(8192)
        length += event.delta.length
      }
      const snapshot = stream.snapshot()
      expect(snapshot.text.length).toBeLessThanOrEqual(20000)
      expect(snapshot.text).toBe(text.slice(snapshot.stream.offset))
      expect(snapshot.stream.length).toBe(text.length)
      expect(snapshot.text.charCodeAt(0) >= 0xdc00 && snapshot.text.charCodeAt(0) <= 0xdfff).toBe(false)
      expect(ChatEventSchema.safeParse(snapshot).success).toBe(true)
    } finally { stream.close() }
  })

  test('replacement phases produce a snapshot and discard pending data from the old phase', () => {
    const { stream, events } = setup()
    try {
      stream.append('old', 'old'); stream.append('pending', 'oldpending')
      stream.append('new', 'new'); stream.append(' end', 'new end'); stream.flush()
      expect(events[1]).toMatchObject({ type: 'chat.message.snapshot', text: 'new', stream: { sequence: 2, length: 3 } })
      expect(events[2]).toMatchObject({ type: 'chat.message.delta', sequence: 3, offset: 3, delta: ' end' })
      expect(stream.text).toBe('new end')
    } finally { stream.close() }
  })

  test('close discards scheduled previews and prevents late writes', async () => {
    const { stream, events } = setup(5)
    stream.append('a', 'a'); stream.append('b', 'ab'); stream.close()
    stream.append('c', 'abc'); stream.flush(); await pause(20)
    expect(events).toHaveLength(1)
  })

  test('serialized delta bytes grow with output size instead of repeatedly sending the prefix', () => {
    const measure = (chunks: number) => {
      const { stream, events } = setup()
      let text = ''
      for (let i = 0; i < chunks; i++) { const delta = '汉'.repeat(100); text += delta; stream.append(delta, text); stream.flush() }
      stream.close()
      return events.reduce((bytes, event) => bytes + Buffer.byteLength(JSON.stringify(event)), 0)
    }
    const small = measure(100), large = measure(1000)
    expect(large / small).toBeGreaterThan(9)
    expect(large / small).toBeLessThan(11)
  })

  test('a throwing subscriber cannot interrupt healthy peers or model generation', () => {
    const bus = new InMemoryChatEventBus(), healthy: ChatEvent[] = []
    let failingCalls = 0
    const bad = bus.subscribe('thread', () => { failingCalls++; throw new Error('Synthetic broken peer') })
    const good = bus.subscribe('thread', event => healthy.push(event))
    const stream = new LiveChatStream(owner, event => bus.publish(event))
    try {
      stream.start(); stream.append('text', 'text'); stream.flush()
      expect(failingCalls).toBe(1)
      expect(healthy).toHaveLength(2)
    } finally { stream.close(); bad(); good() }
  })
})
