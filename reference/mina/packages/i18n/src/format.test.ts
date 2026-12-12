import { expect, test } from 'bun:test'
import { formatDate, formatDateTime, formatNumber } from './format'

test('formatter options stay isolated from defaults and from other locale options', () => {
  expect(formatNumber(0.875, 'en', { style: 'percent', maximumFractionDigits: 1 })).toBe('87.5%')
  expect(formatNumber(1200, 'en', { notation: 'compact' })).toBe('1.2K')
  expect(formatNumber(1200, 'en')).toBe('1,200')
  expect(formatNumber(0.875, 'zh-Hans', { style: 'percent', maximumFractionDigits: 1 })).toBe('87.5%')
  const date = '2026-10-10T23:30:00.000Z'
  expect(formatDate(date, 'en', { timeZone: 'UTC', month: 'short', day: 'numeric' })).toBe('Oct 10')
  expect(formatDate(date, 'en', { timeZone: 'Asia/Shanghai', month: 'short', day: 'numeric' })).toBe('Oct 11')
  expect(formatDate(date, 'zh-Hans', { timeZone: 'UTC', month: 'short', day: 'numeric' })).toBe('10月10日')
  expect(formatDate(date, 'en')).toContain('2026')
  expect(formatDateTime(date, 'en')).toMatch(/2026/)
})
