// @vitest-environment jsdom
import type { UsageBreakdown, UsageBreakdownQuery } from '@hua/usage/types'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  UsageSettingsSection,
  en,
  zh,
  type ModelsSettingsLocaleKey,
  type UsageSettingsActions,
} from '../src/client/index.ts'

afterEach(() => { cleanup() })

const FIXED_NOW = new Date(2023, 10, 14, 15, 30).getTime()

const sampleBreakdown: UsageBreakdown = {
  daily: [
    { day: '2023-11-14', source: 'cloud', modelKey: 'image/openai/gpt-image-1', calls: 3, images: 3, videos: 0 },
    { day: '2023-11-14', source: 'byok', modelKey: 'video/volcengine/seedance-1-pro', calls: 2, images: 0, videos: 1 },
    { day: '2023-11-14', source: 'byok', modelKey: 'openai/gpt-4o', calls: 4, images: 0, videos: 0 },
    { day: '2023-11-14', source: 'byok', modelKey: 'image/openai/gpt-image-1', calls: 5, images: 4, videos: 0 },
  ],
  totals: { calls: 14, succeeded: 12, failed: 1, cancelled: 1, unknown: 0 },
  bySource: [
    { source: 'byok', calls: 11, succeeded: 9, failed: 1, cancelled: 1, unknown: 0 },
    { source: 'cloud', calls: 3, succeeded: 3, failed: 0, cancelled: 0, unknown: 0 },
  ],
  byokCostRef: [
    { currency: 'CNY', costRef: 3.5 },
    { currency: 'USD', costRef: 0.2 },
  ],
  rows: [
    {
      modelKey: 'image/openai/gpt-image-1',
      source: 'byok',
      metric: 'image',
      currency: 'USD',
      calls: 5,
      succeeded: 4,
      failed: 1,
      cancelled: 0,
      unknown: 0,
      quantity: 5,
      costRef: 0.2,
    },
    {
      modelKey: 'openai/gpt-4o',
      source: 'byok',
      metric: 'token',
      calls: 4,
      succeeded: 4,
      failed: 0,
      cancelled: 0,
      unknown: 0,
      quantity: 12450,
      costRef: 0,
    },
    {
      modelKey: 'image/openai/gpt-image-1',
      source: 'cloud',
      metric: 'image',
      currency: 'USD',
      calls: 3,
      succeeded: 3,
      failed: 0,
      cancelled: 0,
      unknown: 0,
      quantity: 3,
      costRef: 0.15,
    },
    {
      modelKey: 'video/volcengine/seedance-1-pro',
      source: 'byok',
      metric: 'duration_second',
      currency: 'CNY',
      calls: 2,
      succeeded: 1,
      failed: 0,
      cancelled: 1,
      unknown: 0,
      quantity: 10,
      costRef: 3.5,
    },
  ],
}

const emptyBreakdown: UsageBreakdown = {
  totals: { calls: 0, succeeded: 0, failed: 0, cancelled: 0, unknown: 0 },
  bySource: [],
  byokCostRef: [],
  rows: [],
}

const translateEn = (key: ModelsSettingsLocaleKey): string => en[key]
const translateZh = (key: ModelsSettingsLocaleKey): string => zh[key]

describe('UsageSettingsSection', () => {
  it('renders loading state while awaiting Host breakdown response', () => {
    const pending = new Promise<UsageBreakdown>(() => {})
    const actions: UsageSettingsActions = { getBreakdown: vi.fn(() => pending) }

    render(<UsageSettingsSection actions={actions} t={translateEn} now={() => FIXED_NOW} />)

    expect(screen.getByRole('status')).toBeTruthy()
    expect(screen.getByText(en.usageLoadingTitle)).toBeTruthy()
    expect(actions.getBreakdown).toHaveBeenCalledWith({
      from: new Date(2023, 10, 8).getTime(),
      to: FIXED_NOW,
    })
  })

  it.each([
    { range: '7d', days: 7, first: '2023-11-08' },
    { range: '30d', days: 30, first: '2023-10-16' },
  ] as const)('uses the same $range dates for bars, total and model calls', async ({ range, days, first }) => {
    const midnight = new Date(first + 'T00:00:00').getTime()
    const getBreakdown = vi.fn(async ({ from = 0, to = Infinity }: UsageBreakdownQuery) => {
      const calls = [midnight - 1, midnight, FIXED_NOW - 1].filter(time => time >= from && time < to).length
      const row = { ...sampleBreakdown.rows[1]!, calls, succeeded: calls }
      const daily = [first, '2023-11-14'].map(day => ({
        day, modelKey: row.modelKey, source: row.source, calls: 1, images: 0, videos: 0,
      }))
      return { ...emptyBreakdown, rows: [row], daily, totals: { ...emptyBreakdown.totals, calls, succeeded: calls } }
    })
    render(<UsageSettingsSection actions={{ getBreakdown }} initialRange={range} t={translateEn} now={() => FIXED_NOW} />)

    const chart = await screen.findByRole('list', { name: en.usageDaily })
    expect(getBreakdown).toHaveBeenCalledWith({ from: midnight, to: FIXED_NOW })
    const bars = within(chart).getAllByRole('listitem')
    expect(bars).toHaveLength(days)
    expect(bars[0]?.title).toBe(first + ' · 1')
    expect(bars.at(-1)?.title).toBe('2023-11-14 · 1')
    expect(within(screen.getByRole('list', { name: en.usageTitle })).getByText('2')).toBeTruthy()
    expect(within(screen.getByRole('table')).getAllByRole('cell')[3]?.textContent).toBe('2')
  })

  it('renders error state and recovers on retry', async () => {
    const getBreakdown = vi.fn<(q: UsageBreakdownQuery) => Promise<UsageBreakdown>>()
      .mockRejectedValueOnce(new Error('host offline'))
      .mockResolvedValueOnce(sampleBreakdown)

    render(<UsageSettingsSection actions={{ getBreakdown }} t={translateEn} now={() => FIXED_NOW} />)

    expect(await screen.findByText(en.usageLoadErrorTitle)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.retry }))

    expect(await screen.findByText(en.usageSectionBreakdownTitle)).toBeTruthy()
    expect(getBreakdown).toHaveBeenCalledTimes(2)
  })

  it('renders empty state and allows switching to all time', async () => {
    const getBreakdown = vi.fn<(q: UsageBreakdownQuery) => Promise<UsageBreakdown>>()
      .mockResolvedValueOnce(emptyBreakdown)
      .mockResolvedValueOnce(sampleBreakdown)

    render(<UsageSettingsSection actions={{ getBreakdown }} t={translateEn} now={() => FIXED_NOW} />)

    expect(await screen.findByText(en.usageEmptyTitle)).toBeTruthy()
    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.getByText(en.usageDaily)).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: en.usageRangeAll }))

    expect(await screen.findByText(en.usageSectionBreakdownTitle)).toBeTruthy()
    expect(getBreakdown).toHaveBeenLastCalledWith({})
  })

  it('displays KPI totals, BYOK reference cost breakdown, and filters by time range, source, and model', async () => {
    const getBreakdown = vi.fn(async () => sampleBreakdown)

    render(<UsageSettingsSection actions={{ getBreakdown }} t={translateEn} now={() => FIXED_NOW} />)

    expect(await screen.findByText(en.usageSectionBreakdownTitle)).toBeTruthy()

    const kpiList = screen.getByRole('list', { name: en.usageTitle })
    expect(within(kpiList).getByText('14')).toBeTruthy()
    expect(within(kpiList).getByText('85.7%')).toBeTruthy()
    expect(within(kpiList).getByText('7 / 1')).toBeTruthy()
    expect(screen.getByTitle('2023-11-14 · 14')).toBeTruthy()
    expect(within(kpiList).getByText('CNY 3.50')).toBeTruthy()
    expect(within(kpiList).getByText('USD 0.20')).toBeTruthy()

    // Switch time range to 24h
    fireEvent.click(screen.getByRole('radio', { name: en.usageRange24h }))
    await waitFor(() => {
      expect(getBreakdown).toHaveBeenLastCalledWith({
        from: FIXED_NOW - 24 * 60 * 60 * 1000,
        to: FIXED_NOW,
      })
    })

    // Filter by Cloud source
    fireEvent.click(await screen.findByRole('button', { name: /Provider source/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: en.sourceCloud }))
    const table = screen.getByRole('table')
    const bodyRows = within(table).getAllByRole('row').slice(1)
    expect(bodyRows).toHaveLength(1)
    expect(within(bodyRows[0]!).getByText('image/openai/gpt-image-1')).toBeTruthy()
    expect(screen.getByText('3 / 0')).toBeTruthy()
    expect(screen.getByTitle('2023-11-14 · 3')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Model filter/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'openai/gpt-4o' }))
    expect(screen.getByText(en.usageFilteredEmptyTitle)).toBeTruthy()
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(1)
  })

  it('renders localized Chinese copy cleanly', async () => {
    const getBreakdown = vi.fn(async () => sampleBreakdown)
    render(<UsageSettingsSection actions={{ getBreakdown }} t={translateZh} now={() => FIXED_NOW} />)

    expect(await screen.findByText(zh.usageTitle)).toBeTruthy()
    expect(await screen.findByText(zh.usageDaily)).toBeTruthy()
    expect(screen.getByText(zh.usageSectionBreakdownTitle)).toBeTruthy()
  })
})
