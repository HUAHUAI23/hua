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

const FIXED_NOW = 1_700_000_000_000

const sampleBreakdown: UsageBreakdown = {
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
      from: FIXED_NOW - 7 * 24 * 60 * 60 * 1000,
      to: FIXED_NOW,
    })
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
    fireEvent.click(screen.getByRole('button', { name: en.usageEmptySwitchAll }))

    expect(await screen.findByText(en.usageSectionBreakdownTitle)).toBeTruthy()
    expect(getBreakdown).toHaveBeenLastCalledWith({})
  })

  it('displays KPI totals, BYOK reference cost breakdown, and filters by time range, source, and model', async () => {
    const getBreakdown = vi.fn(async () => sampleBreakdown)

    render(<UsageSettingsSection actions={{ getBreakdown }} t={translateEn} now={() => FIXED_NOW} />)

    expect(await screen.findByText(en.usageSectionBreakdownTitle)).toBeTruthy()

    const kpiList = screen.getByRole('list', { name: en.usageTitle })
    expect(within(kpiList).getByText('14')).toBeTruthy()
    expect(within(kpiList).getByText('12')).toBeTruthy()
    expect(within(kpiList).getByText('CNY 3.50')).toBeTruthy()
    expect(within(kpiList).getByText('USD 0.20')).toBeTruthy()

    // Switch time range to 24h
    fireEvent.click(screen.getByRole('tab', { name: en.usageRange24h }))
    await waitFor(() => {
      expect(getBreakdown).toHaveBeenLastCalledWith({
        from: FIXED_NOW - 24 * 60 * 60 * 1000,
        to: FIXED_NOW,
      })
    })

    // Filter by Cloud source
    fireEvent.click(screen.getByRole('radio', { name: en.sourceCloud }))
    const table = screen.getByRole('table')
    const bodyRows = within(table).getAllByRole('row').slice(1)
    expect(bodyRows).toHaveLength(1)
    expect(within(bodyRows[0]!).getByText('image/openai/gpt-image-1')).toBeTruthy()
    expect(screen.getByText(en.usageByokEmptyDescription)).toBeTruthy()

    // Filter to a model that has no cloud rows -> filtered empty state -> reset
    fireEvent.change(screen.getByLabelText(en.usageModelFilterLabel), {
      target: { value: 'openai/gpt-4o' },
    })
    expect(screen.getByText(en.usageFilteredEmptyTitle)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.usageResetFilters }))
    expect(within(screen.getByRole('table')).getAllByRole('row').slice(1)).toHaveLength(4)
  })

  it('renders localized Chinese copy cleanly', async () => {
    const getBreakdown = vi.fn(async () => sampleBreakdown)
    render(<UsageSettingsSection actions={{ getBreakdown }} t={translateZh} now={() => FIXED_NOW} />)

    expect(await screen.findByText(zh.usageTitle)).toBeTruthy()
    expect(screen.getByText(zh.usageSectionByokTitle)).toBeTruthy()
    expect(screen.getByText(zh.usageSectionBreakdownTitle)).toBeTruthy()
  })
})
