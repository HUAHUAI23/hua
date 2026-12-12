import { describe, expect, test } from 'bun:test'
import type { ChatThread } from '@mina/contracts/modules/chat'

import { upsertChatThread } from './chat-thread-cache'

const thread = (patch: Partial<ChatThread> & Pick<ChatThread, 'id'>): ChatThread => ({
  accountId: patch.accountId ?? 'account_1',
  createdAt: patch.createdAt ?? '2026-01-01T00:00:00.000Z',
  id: patch.id,
  status: patch.status ?? 'active',
  updatedAt: patch.updatedAt ?? '2026-01-01T00:00:00.000Z',
  ...(patch.title ? { title: patch.title } : {}),
  ...(patch.lastMessageAt ? { lastMessageAt: patch.lastMessageAt } : {}),
  ...(patch.workflowId ? { workflowId: patch.workflowId } : {}),
})

describe('upsertChatThread', () => {
  test('prepends a brand-new thread as the most recent entry', () => {
    const existing = thread({ id: 'thread_old', updatedAt: '2026-01-01T00:00:00.000Z' })
    const created = thread({ id: 'thread_new', updatedAt: '2026-02-01T00:00:00.000Z' })
    const next = upsertChatThread({ pageParams: [undefined], pages: [{ items: [existing] }] }, created)
    expect(next.pages[0]?.items.map((item) => item.id)).toEqual(['thread_new', 'thread_old'])
  })

  test('replaces an existing thread in place and re-sorts by recency', () => {
    const a = thread({ id: 'a', updatedAt: '2026-01-01T00:00:00.000Z' })
    const b = thread({ id: 'b', updatedAt: '2026-01-02T00:00:00.000Z' })
    const renamedA = thread({ id: 'a', title: 'Renamed', updatedAt: '2026-03-01T00:00:00.000Z' })
    const next = upsertChatThread({ pageParams: [undefined], pages: [{ items: [b, a] }] }, renamedA)
    expect(next.pages[0]?.items.map((item) => item.id)).toEqual(['b', 'a'])
    expect(next.pages[0]?.items[1]?.title).toBe('Renamed')
  })

  test('does not reorder existing rows before the server refreshes cursor pages', () => {
    const chatty = thread({ id: 'chatty', lastMessageAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' })
    const updatedChatty = thread({ id: 'chatty', lastMessageAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-05-02T00:00:00.000Z' })
    const fresh = thread({ id: 'fresh', updatedAt: '2026-04-01T00:00:00.000Z' })
    const next = upsertChatThread({ pageParams: [undefined], pages: [{ items: [fresh, chatty] }] }, updatedChatty)
    expect(next.pages[0]?.items.map((item) => item.id)).toEqual(['fresh', 'chatty'])
    expect(next.pages[0]?.items[1]?.updatedAt).toBe('2026-05-02T00:00:00.000Z')
  })

  test('updates a thread from later pages in place and keeps cursor boundaries intact', () => {
    const a = thread({ id: 'a', updatedAt: '2026-01-03T00:00:00.000Z' })
    const b = thread({ id: 'b', updatedAt: '2026-01-02T00:00:00.000Z' })
    const c = thread({ id: 'c', updatedAt: '2026-01-01T00:00:00.000Z' })
    const updatedC = thread({ id: 'c', updatedAt: '2026-01-04T00:00:00.000Z' })
    const next = upsertChatThread({
      pageParams: [undefined, 'cursor_b'],
      pages: [
        { items: [a], nextCursor: 'cursor_a' },
        { items: [b, c] },
      ],
    }, updatedC)
    expect(next.pageParams).toEqual([undefined, 'cursor_b'])
    expect(next.pages[0]?.nextCursor).toBe('cursor_a')
    expect(next.pages[0]?.items.map((item) => item.id)).toEqual(['a'])
    expect(next.pages[1]?.items.map((item) => item.id)).toEqual(['b', 'c'])
    expect(next.pages[1]?.items[1]?.updatedAt).toBe('2026-01-04T00:00:00.000Z')
  })

  test('skips missing live updates until the invalidated server page refetches', () => {
    const existing = thread({ id: 'existing', updatedAt: '2026-01-01T00:00:00.000Z' })
    const unseen = thread({ id: 'unseen', updatedAt: '2026-02-01T00:00:00.000Z' })
    const next = upsertChatThread(
      { pageParams: [undefined], pages: [{ items: [existing], nextCursor: 'cursor_existing' }] },
      unseen,
      { insertIfMissing: false },
    )
    expect(next.pages[0]?.items.map((item) => item.id)).toEqual(['existing'])
    expect(next.pages[0]?.nextCursor).toBe('cursor_existing')
  })

  test('treats an undefined cache as an empty list', () => {
    const created = thread({ id: 'only' })
    expect(upsertChatThread(undefined, created).pages[0]?.items).toEqual([created])
  })
})
