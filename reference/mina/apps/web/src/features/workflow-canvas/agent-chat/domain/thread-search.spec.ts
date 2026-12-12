import { describe, expect, test } from 'bun:test'
import type { ChatThread } from '@mina/contracts/modules/chat'

import { filterThreadsByQuery, threadLabel } from './thread-search'

const UNTITLED = 'New conversation'

const thread = (id: string, title?: string): ChatThread => ({
  accountId: 'account_1',
  createdAt: '2026-01-01T00:00:00.000Z',
  id,
  status: 'active',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...(title ? { title } : {}),
})

describe('threadLabel', () => {
  test('uses the title when present and the placeholder otherwise', () => {
    expect(threadLabel(thread('a', 'Hero banner'), UNTITLED)).toBe('Hero banner')
    expect(threadLabel(thread('b'), UNTITLED)).toBe(UNTITLED)
  })
})

describe('filterThreadsByQuery', () => {
  const threads = [thread('a', 'Hero banner'), thread('b', 'Storyboard draft'), thread('c')]

  test('returns the full list for an empty query', () => {
    expect(filterThreadsByQuery(threads, '   ', UNTITLED)).toHaveLength(3)
  })

  test('matches titles case-insensitively', () => {
    expect(filterThreadsByQuery(threads, 'hero', UNTITLED).map((item) => item.id)).toEqual(['a'])
  })

  test('matches untitled threads against the placeholder label', () => {
    expect(filterThreadsByQuery(threads, 'conversation', UNTITLED).map((item) => item.id)).toEqual(['c'])
  })

  test('returns an empty array when nothing matches', () => {
    expect(filterThreadsByQuery(threads, 'zzz', UNTITLED)).toEqual([])
  })
})
