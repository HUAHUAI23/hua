import { expect, test } from 'bun:test'
import type { ChatMessage } from '@mina/contracts/modules/chat'

import { bindMessages } from '../../../../lib/i18n-messages'
import { formatAgentMessageNavigatorTime, messageRoleLabel, sortAgentNavigatorMessages } from './AgentMessageNavigator'

const message = (patch: Partial<ChatMessage> & Pick<ChatMessage, 'createdAt' | 'id'>): ChatMessage => ({
  accountId: 'account_1',
  orderIndex: 0,
  parts: [{ text: patch.id, type: 'text' }],
  role: 'user',
  status: 'sent',
  threadId: 'thread_1',
  updatedAt: patch.createdAt,
  ...patch,
})

const partTypesFor = (
  value: string,
  date: Date,
  options: Intl.DateTimeFormatOptions,
): Set<Intl.DateTimeFormatPartTypes> => {
  const formattedParts = new Intl.DateTimeFormat(undefined, options).formatToParts(date)
  return new Set(formattedParts
    .filter((part) => part.type !== 'literal' && value.includes(part.value))
    .map((part) => part.type))
}

test('message navigator time only shows clock time within one day', () => {
  const formatted = formatAgentMessageNavigatorTime(
    '2026-06-16T09:05:00.000Z',
    new Date('2026-06-16T12:00:00.000Z'),
  )
  const parts = partTypesFor(formatted, new Date('2026-06-16T09:05:00.000Z'), {
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })

  expect(parts.has('hour')).toBe(true)
  expect(parts.has('minute')).toBe(true)
  expect(parts.has('day')).toBe(false)
  expect(parts.has('month')).toBe(false)
  expect(parts.has('year')).toBe(false)
})

test('message navigator time includes date after one day in the same year', () => {
  const formatted = formatAgentMessageNavigatorTime(
    '2026-06-14T09:05:00.000Z',
    new Date('2026-06-16T12:00:00.000Z'),
  )
  const parts = partTypesFor(formatted, new Date('2026-06-14T09:05:00.000Z'), {
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })

  expect(parts.has('hour')).toBe(true)
  expect(parts.has('minute')).toBe(true)
  expect(parts.has('day')).toBe(true)
  expect(parts.has('month')).toBe(true)
  expect(parts.has('year')).toBe(false)
})

test('message navigator time includes year for older messages outside the current year', () => {
  const formatted = formatAgentMessageNavigatorTime(
    '2025-06-16T09:05:00.000Z',
    new Date('2026-06-16T12:00:00.000Z'),
  )
  const parts = partTypesFor(formatted, new Date('2025-06-16T09:05:00.000Z'), {
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })

  expect(parts.has('hour')).toBe(true)
  expect(parts.has('minute')).toBe(true)
  expect(parts.has('day')).toBe(true)
  expect(parts.has('month')).toBe(true)
  expect(parts.has('year')).toBe(true)
})

test('message navigator time returns empty text for invalid dates', () => {
  expect(formatAgentMessageNavigatorTime('invalid-date')).toBe('')
})

test('message navigator sorts messages from newest to oldest and skips system messages', () => {
  const sorted = sortAgentNavigatorMessages([
    message({ createdAt: '2026-06-16T09:00:00.000Z', id: 'older' }),
    message({ createdAt: '2026-06-16T11:00:00.000Z', id: 'newest' }),
    message({ createdAt: '2026-06-16T10:00:00.000Z', id: 'middle' }),
    message({ createdAt: '2026-06-16T12:00:00.000Z', id: 'system', role: 'system' }),
  ])

  expect(sorted.map((item) => item.id)).toEqual(['newest', 'middle', 'older'])
})

test('message navigator preserves input order when message timestamps match', () => {
  const sorted = sortAgentNavigatorMessages([
    message({ createdAt: '2026-06-16T09:00:00.000Z', id: 'first' }),
    message({ createdAt: '2026-06-16T09:00:00.000Z', id: 'second' }),
  ])

  expect(sorted.map((item) => item.id)).toEqual(['first', 'second'])
})

test('message navigator role labels come from the active locale catalog', () => {
  const messages = bindMessages('zh-Hans')

  expect(messageRoleLabel('assistant', messages)).toBe('AI')
  expect(messageRoleLabel('user', messages)).toBe('你')
  expect(messageRoleLabel('system', messages)).toBe('系统')
})
