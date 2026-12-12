import { describe, expect, test } from 'bun:test'
import type { ChatMessage, ChatMessageListResponse, ChatMessageDeltaEvent, ChatMessageSnapshotEvent } from '@mina/contracts/modules/chat'

import {
  applyChatMessageDelta,
  applyChatStreamEvent,
  shareChatMessageList,
  createOptimisticChatMessage,
  mergeChatHistoryPage,
  upsertChatMessage,
} from './chat-message-cache'

const message = (patch: Partial<ChatMessage> & Pick<ChatMessage, 'id'>): ChatMessage => ({
  accountId: patch.accountId ?? 'account_1',
  createdAt: patch.createdAt ?? '2026-01-01T00:00:00.000Z',
  orderIndex: patch.orderIndex ?? 0,
  parts: patch.parts ?? [{ type: 'text', text: patch.id }],
  role: patch.role ?? 'user',
  status: patch.status ?? 'sent',
  threadId: patch.threadId ?? 'thread_1',
  updatedAt: patch.updatedAt ?? patch.createdAt ?? '2026-01-01T00:00:00.000Z',
  ...patch,
  ...(patch.clientMessageId ? { clientMessageId: patch.clientMessageId } : {}),
})

describe('chat message cache helpers', () => {
  test('sorts messages by durable orderIndex when upserting', () => {
    const current: ChatMessageListResponse = {
      items: [
        message({ createdAt: '2026-01-01T00:00:02.000Z', id: 'message_2', orderIndex: 2 }),
        message({ createdAt: '2026-01-01T00:00:01.000Z', id: 'message_1', orderIndex: 1 }),
      ],
      nextCursor: 'cursor_1',
    }

    const next = upsertChatMessage(
      current,
      message({ createdAt: '2026-01-01T00:00:03.000Z', id: 'message_0', orderIndex: 0 }),
    )

    expect(next.items.map((item) => item.id)).toEqual(['message_0', 'message_1', 'message_2'])
    expect(next.nextCursor).toBe('cursor_1')
  })

  test('replaces optimistic messages by clientMessageId', () => {
    const optimistic = createOptimisticChatMessage('thread_1', {
      clientMessageId: 'client_1',
      parts: [{ type: 'text', text: 'Draft' }],
    }, 4)

    const next = upsertChatMessage(
      { items: [optimistic] },
      message({
        clientMessageId: 'client_1',
        createdAt: '2026-01-01T00:00:03.000Z',
        id: 'message_final',
        orderIndex: 4,
        parts: [{ type: 'text', text: 'Draft' }],
      }),
    )

    expect(next.items).toHaveLength(1)
    expect(next.items[0]?.id).toBe('message_final')
  })

  test('moves the cursor to the loaded older page', () => {
    const current: ChatMessageListResponse = {
      items: [message({ createdAt: '2026-01-01T00:00:03.000Z', id: 'message_3' })],
      nextCursor: 'message_3',
    }
    const page: ChatMessageListResponse = {
      items: [message({ createdAt: '2026-01-01T00:00:01.000Z', id: 'message_1' })],
      nextCursor: 'message_1',
    }

    const merged = mergeChatHistoryPage(current, page)

    expect(merged.items.map((item) => item.id)).toEqual(['message_1', 'message_3'])
    expect(merged.nextCursor).toBe('message_1')
  })

  test('appends a contiguous delta, preserving unaffected message references and cursor', () => {
    const first = message({ id: 'user' })
    const current = { items: [first, assistant()], nextCursor: 'older' }
    const next = applyChatMessageDelta(current, delta())!
    expect(next.items[0]).toBe(first)
    expect(next.items[1]?.parts).toEqual([{ type: 'text', text: 'hello' }])
    expect(next.items[1]?.stream).toEqual({ runId: 'run', attempt: 1, sequence: 1, offset: 0, length: 5 })
    expect(next.nextCursor).toBe('older')
    const merged = mergeChatHistoryPage(next, { items: [message({ id: 'older', orderIndex: -1 })] })
    expect(applyChatMessageDelta(merged, delta())).toBe(merged)
  })

  test('gaps and inconsistent offsets request recovery without appending corrupt text', () => {
    const current = applyChatStreamEvent(assistant(), delta()).message!
    expect(applyChatStreamEvent(current, delta({ sequence: 3, offset: 10 })).recover).toBe(true)
    expect(applyChatStreamEvent(current, delta({ sequence: 2, offset: 4 })).recover).toBe(true)
    expect(applyChatStreamEvent(undefined, delta()).recover).toBe(true)
    const cache = { items: [message({ id: 'user' })] }
    expect(applyChatMessageDelta(cache, delta())).toBe(cache)
    expect(applyChatStreamEvent(current, delta())).toEqual({ recover: false })
  })

  test('snapshots repair gaps; later deltas continue at absolute UTF-16 offsets', () => {
    const snapshot: ChatMessageSnapshotEvent = { id: 'snapshot', type: 'chat.message.snapshot', protocol: 2,
      threadId: 'thread_1', messageId: 'assistant', createdAt: timestamp,
      stream: { runId: 'run', attempt: 1, sequence: 50, offset: 40000, length: 60000 }, text: '界'.repeat(20000) }
    const current = applyChatStreamEvent(assistant(), snapshot).message!
    const next = applyChatStreamEvent(current, delta({ sequence: 51, offset: 60000, delta: '新😀' })).message!
    expect(next.parts).toEqual([{ type: 'text', text: '界'.repeat(19997) + '新😀' }])
    expect(next.stream).toEqual({ runId: 'run', attempt: 1, offset: 40003, length: 60003, sequence: 51 })
    expect(applyChatStreamEvent(next, snapshot)).toEqual({ recover: false })
    expect(applyChatStreamEvent(current, { ...snapshot, text: 'incorrect' }).recover).toBe(true)
  })

  test('a retry resets the tail and fences late packets, terminal events and HTTP from an older attempt', () => {
    const old = applyChatStreamEvent(assistant(), delta()).message!
    old.runTimeline = { messageId: old.id, threadId: old.threadId, runId: 'run', updatedAt: timestamp, steps: [] }
    const current = applyChatStreamEvent(old, delta({ attempt: 2, delta: 'new' })).message!
    expect(current.parts).toEqual([{ type: 'text', text: 'new' }])
    expect(current.runTimeline).toBeUndefined()
    expect(applyChatStreamEvent(current, delta({ sequence: 2, offset: 5 }))).toEqual({ recover: false })
    const cache = { items: [current] }
    expect(upsertChatMessage(cache, { ...old, status: 'sent', updatedAt: '2099-01-01T00:00:00.000Z' })).toBe(cache)
    expect(shareChatMessageList(cache, { items: [old] }).items[0]).toBe(current)
    const queuedRetry = { ...old, stream: undefined, status: 'retrying' as const, generation: { runId: 'run', attempt: 3 } }
    expect(upsertChatMessage(cache, queuedRetry).items[0]?.generation?.attempt).toBe(3)
  })

  test('a completed result wins over a newer-timestamp preview, and stale HTTP cannot revive streaming', () => {
    const preview = applyChatStreamEvent(assistant(), delta()).message!
    preview.updatedAt = '2099-01-01T00:00:00.000Z'
    const terminal = { ...assistant(), status: 'sent' as const, parts: [{ type: 'document' as const, protocol: 'markdown' as const, text: '完'.repeat(60000) }] }
    const completed = upsertChatMessage({ items: [preview] }, terminal)
    expect(completed.items[0]?.parts).toEqual(terminal.parts)
    expect(shareChatMessageList(completed, { items: [preview] }).items[0]).toBe(completed.items[0])
    expect(applyChatStreamEvent(completed.items[0], delta({ sequence: 2, offset: 5 }))).toEqual({ recover: false })
  })

  test('history refresh preserves loaded older pages and stream state while sharing identical messages', () => {
    const old = message({ id: 'old', orderIndex: -1 })
    const preview = applyChatStreamEvent(assistant(), delta()).message!
    const current = { items: [old, preview], nextCursor: 'older' }
    const next = shareChatMessageList(current, { items: [assistant()], nextCursor: 'newer' })
    expect(next.items).toEqual(current.items)
    expect(next.items[0]).toBe(old)
    expect(next.items[1]).toBe(preview)
    expect(next.nextCursor).toBe('older')
    expect(upsertChatMessage({ items: [old] }, structuredClone(old)).items[0]).toBe(old)
  })
})

const timestamp = '2026-01-01T00:00:01.000Z'
const assistant = (): ChatMessage => message({ id: 'assistant', role: 'assistant', status: 'streaming',
  orderIndex: 1, parts: [{ type: 'text', text: '' }], generation: { runId: 'run', attempt: 1 } })
const delta = (patch: Partial<ChatMessageDeltaEvent> = {}): ChatMessageDeltaEvent => ({
  type: 'chat.message.delta', protocol: 2, id: 'delta', threadId: 'thread_1', messageId: 'assistant',
  createdAt: timestamp, runId: 'run', attempt: 1, sequence: 1, offset: 0, delta: 'hello', ...patch,
})
