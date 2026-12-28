import type { UsageBreakdownRow } from '@hua/usage/types'
import { describe, expect, it } from 'vitest'
import {
  extractUsageModelKeys,
  filterUsageRows,
  formatSuccessRate,
  formatUsageCost,
  formatUsageQuantity,
  resolveTimeRangeQuery,
  summarizeFilteredRows,
} from '../src/client/usage-domain.ts'

const sampleRows: readonly UsageBreakdownRow[] = [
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
]

describe('usage-domain', () => {
  it('resolves time range presets into half-open [from, to) queries', () => {
    const now = new Date(2026, 2, 10, 15, 45).getTime()
    expect(resolveTimeRangeQuery('all', now)).toEqual({})
    expect(resolveTimeRangeQuery('24h', now)).toEqual({
      from: now - 24 * 60 * 60 * 1000,
      to: now,
    })
    expect(resolveTimeRangeQuery('7d', now)).toEqual({
      from: new Date(2026, 2, 4).getTime(),
      to: now,
    })
    expect(resolveTimeRangeQuery('30d', now)).toEqual({
      from: new Date(2026, 1, 9).getTime(),
      to: now,
    })
  })

  it('extracts sorted unique model keys', () => {
    expect(extractUsageModelKeys(sampleRows)).toEqual([
      'image/openai/gpt-image-1',
      'openai/gpt-4o',
      'video/volcengine/seedance-1-pro',
    ])
  })

  it('filters rows by source and model key', () => {
    expect(filterUsageRows(sampleRows, 'all', 'all')).toHaveLength(4)
    expect(filterUsageRows(sampleRows, 'cloud', 'all')).toHaveLength(1)
    expect(filterUsageRows(sampleRows, 'byok', 'image/openai/gpt-image-1')).toEqual([sampleRows[0]])
    expect(filterUsageRows(sampleRows, 'cloud', 'openai/gpt-4o')).toEqual([])
  })

  it('summarizes totals, source counts, success rate, and BYOK reference costs without mixing currencies', () => {
    const metrics = summarizeFilteredRows(sampleRows)
    expect(metrics.totals).toEqual({
      calls: 14,
      succeeded: 12,
      failed: 1,
      cancelled: 1,
      unknown: 0,
    })
    expect(metrics.bySource.byok).toEqual({
      calls: 11,
      succeeded: 9,
      failed: 1,
      cancelled: 1,
      unknown: 0,
    })
    expect(metrics.bySource.cloud).toEqual({
      calls: 3,
      succeeded: 3,
      failed: 0,
      cancelled: 0,
      unknown: 0,
    })
    expect(metrics.byokCostTotals).toEqual([
      { currency: 'CNY', costRef: 3.5 },
      { currency: 'USD', costRef: 0.2 },
    ])
    expect(metrics.byokCostRows).toHaveLength(2)
    expect(metrics.successRate).toBeCloseTo(12 / 14)

    const empty = summarizeFilteredRows([])
    expect(empty.totals.calls).toBe(0)
    expect(empty.successRate).toBeNull()
    expect(empty.byokCostTotals).toEqual([])
  })

  it('formats costs, quantities, and success rates cleanly', () => {
    expect(formatUsageCost(0.2, 'USD')).toBe('USD 0.20')
    expect(formatUsageCost(0.0025, 'USD')).toBe('USD 0.0025')
    expect(formatUsageCost(0, 'CNY')).toBe('CNY 0.00')
    expect(formatUsageQuantity(12450)).toBe('12,450')
    expect(formatUsageQuantity(1.25)).toBe('1.25')
    expect(formatSuccessRate(null)).toBe('—')
    expect(formatSuccessRate(1)).toBe('100%')
    expect(formatSuccessRate(0.875)).toBe('87.5%')
  })
})
