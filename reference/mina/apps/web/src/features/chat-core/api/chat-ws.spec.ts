import { describe, expect, test } from 'bun:test'

import { parseChatEvent } from './chat-event'

describe('chat websocket helpers', () => {
  test('parses valid chat events', () => {
    const event = parseChatEvent(JSON.stringify({
      createdAt: '2026-01-01T00:00:00.000Z',
      id: 'chat_event_1',
      threadId: 'thread_1',
      type: 'chat.connected',
      protocol: 2,
    }))

    expect(event?.type).toBe('chat.connected')
  })

  test('parses message delta events', () => {
    const event = parseChatEvent(JSON.stringify({
      createdAt: '2026-01-01T00:00:00.000Z',
      delta: 'Partial',
      id: 'chat_event_2',
      messageId: 'chat_message_1',
      sequence: 1,
      protocol: 2,
      runId: 'run_1',
      attempt: 1,
      offset: 0,
      threadId: 'thread_1',
      type: 'chat.message.delta',
    }))

    expect(event?.type).toBe('chat.message.delta')
    if (event?.type !== 'chat.message.delta') {
      throw new Error('Expected a chat message delta event.')
    }
    expect(event.delta).toBe('Partial')
    expect(event.messageId).toBe('chat_message_1')
    expect(event.sequence).toBe(1)
    expect(event.protocol).toBe(2)
    expect(event.offset).toBe(0)
    expect('text' in event).toBe(false)
  })

  test('parses run step events', () => {
    const event = parseChatEvent(JSON.stringify({
      createdAt: '2026-01-01T00:00:00.000Z',
      id: 'chat_event_3',
      kind: 'llm',
      messageId: 'chat_message_2',
      preview: '{"draft":',
      runId: 'run_1',
      sequence: 4,
      status: 'delta',
      stepId: 'item.1.generate',
      threadId: 'thread_1',
      type: 'chat.run.step',
    }))

    expect(event?.type).toBe('chat.run.step')
    if (event?.type !== 'chat.run.step') {
      throw new Error('Expected a run step event.')
    }
    expect(event.stepId).toBe('item.1.generate')
    expect(event.kind).toBe('llm')
    expect(event.preview).toBe('{"draft":')
    expect(event.runId).toBe('run_1')
    expect(event.sequence).toBe(4)
    expect(event.status).toBe('delta')
  })

  test('ignores malformed payloads', () => {
    expect(parseChatEvent('{')).toBeUndefined()
    expect(parseChatEvent(JSON.stringify({ type: 'chat.connected' }))).toBeUndefined()
  })

  test('requires protocol 2 and bounds delta packets and snapshots', () => {
    const base = { id: 'event', threadId: 'thread', messageId: 'message', createdAt: new Date().toISOString(), protocol: 2 }
    const delta = { ...base, type: 'chat.message.delta', runId: 'run', attempt: 1, offset: 0, sequence: 1, delta: 'a' }
    expect(parseChatEvent(JSON.stringify(delta))?.type).toBe('chat.message.delta')
    expect(parseChatEvent(JSON.stringify({ ...delta, protocol: 1 }))).toBeUndefined()
    expect(parseChatEvent(JSON.stringify({ ...delta, delta: 'a'.repeat(8193) }))).toBeUndefined()
    const snapshot = { ...base, type: 'chat.message.snapshot', stream: { runId: 'run', attempt: 1, offset: 100, length: 101, sequence: 1 }, text: 'a' }
    expect(parseChatEvent(JSON.stringify(snapshot))?.type).toBe('chat.message.snapshot')
    expect(parseChatEvent(JSON.stringify({ ...snapshot, text: 'a'.repeat(20001) }))).toBeUndefined()
  })
})
