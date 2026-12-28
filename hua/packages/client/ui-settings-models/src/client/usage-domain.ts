/** Pure domain logic for filtering, aggregating, and formatting usage statistics. */

import type {
  UsageBreakdownQuery,
  UsageBreakdownRow,
  UsageCostTotal,
  UsageOutcomeCounts,
} from '@hua/usage/types'

/** Supported preset time ranges in the usage settings view. */
export const USAGE_TIME_RANGES = ['24h', '7d', '30d', 'all'] as const

/** Time range preset identifier. */
export type UsageTimeRange = (typeof USAGE_TIME_RANGES)[number]

/** Supported provider source filters in the usage settings view. */
export const USAGE_SOURCE_FILTERS = ['all', 'byok', 'cloud'] as const

/** Source filter value. */
export type UsageSourceFilter = (typeof USAGE_SOURCE_FILTERS)[number]

/** BYOK breakdown row guaranteed to carry a currency code. */
export type PricedByokUsageRow = UsageBreakdownRow & { readonly currency: string }

/** Recomputed metrics derived from filtered usage breakdown rows. */
export interface FilteredUsageMetrics {
  readonly totals: UsageOutcomeCounts
  readonly successRate: number | null
  readonly bySource: Readonly<Record<'byok' | 'cloud', UsageOutcomeCounts>>
  readonly byokCostTotals: readonly UsageCostTotal[]
  readonly byokCostRows: readonly PricedByokUsageRow[]
}

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

function emptyCounts(): UsageOutcomeCounts {
  return { calls: 0, succeeded: 0, failed: 0, cancelled: 0, unknown: 0 }
}

function addCounts(acc: UsageOutcomeCounts, row: UsageOutcomeCounts): UsageOutcomeCounts {
  return {
    calls: acc.calls + row.calls,
    succeeded: acc.succeeded + row.succeeded,
    failed: acc.failed + row.failed,
    cancelled: acc.cancelled + row.cancelled,
    unknown: acc.unknown + row.unknown,
  }
}

/**
 * The last 24 hours roll with the clock. Day presets include today and start at local midnight.
 * @param range - Selected preset range.
 * @param nowMs - Reference timestamp in milliseconds (defaults to current time).
 * @returns Host breakdown query bounds.
 */
export function resolveTimeRangeQuery(range: UsageTimeRange, nowMs: number = Date.now()): UsageBreakdownQuery {
  if (range === 'all') return {}
  const to = Math.max(0, Math.floor(nowMs))
  if (range === '24h') return { from: Math.max(0, to - DAY_MS), to }
  const start = new Date(to)
  start.setDate(start.getDate() - (range === '7d' ? 6 : 29))
  return { from: Math.max(0, start.setHours(0, 0, 0, 0)), to }
}

/**
 * Collect unique model keys present in the breakdown rows, sorted ascending.
 * @param rows - Raw breakdown rows returned by the Host.
 * @returns Sorted list of unique model keys.
 */
export function extractUsageModelKeys(rows: readonly UsageBreakdownRow[]): readonly string[] {
  const keys = new Set<string>()
  for (const row of rows) keys.add(row.modelKey)
  return [...keys].sort((a, b) => a.localeCompare(b))
}

/**
 * Filter breakdown rows by provider source and optional exact model key.
 * @param rows - Breakdown rows to filter.
 * @param source - Selected source filter (`all`, `byok`, or `cloud`).
 * @param modelKey - Selected model key (`''` or `'all'` disables model filtering).
 * @returns Filtered rows preserving original order.
 */
export function filterUsageRows(
  rows: readonly UsageBreakdownRow[],
  source: UsageSourceFilter,
  modelKey: string,
): readonly UsageBreakdownRow[] {
  const normalizedModel = modelKey.trim()
  const filterByModel = normalizedModel !== '' && normalizedModel !== 'all'
  return rows.filter(row => {
    if (source !== 'all' && row.source !== source) return false
    if (filterByModel && row.modelKey !== normalizedModel) return false
    return true
  })
}

/**
 * Compute KPI totals, source splits, and BYOK reference cost totals from filtered rows.
 * @param rows - Filtered breakdown rows.
 * @returns Derived totals and BYOK reference cost breakdown.
 */
export function summarizeFilteredRows(rows: readonly UsageBreakdownRow[]): FilteredUsageMetrics {
  let totals = emptyCounts()
  let byok = emptyCounts()
  let cloud = emptyCounts()
  const byokCostByCurrency = new Map<string, number>()
  const byokCostRows: PricedByokUsageRow[] = []

  for (const row of rows) {
    totals = addCounts(totals, row)
    if (row.source === 'byok') {
      byok = addCounts(byok, row)
      if (row.currency !== undefined) {
        byokCostRows.push({ ...row, currency: row.currency })
        const prev = byokCostByCurrency.get(row.currency) ?? 0
        byokCostByCurrency.set(row.currency, prev + row.costRef)
      }
    } else {
      cloud = addCounts(cloud, row)
    }
  }

  const byokCostTotals: UsageCostTotal[] = [...byokCostByCurrency.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, costRef]) => ({ currency, costRef }))

  return {
    totals,
    successRate: totals.calls === 0 ? null : totals.succeeded / totals.calls,
    bySource: { byok, cloud },
    byokCostTotals,
    byokCostRows,
  }
}

/**
 * Format a numeric reference cost together with its currency code.
 * @param amount - Monetary amount in the given currency.
 * @param currency - ISO or display currency code (e.g. `USD`, `CNY`).
 * @returns Formatted currency string.
 */
export function formatUsageCost(amount: number, currency: string): string {
  const safe = Number.isFinite(amount) ? amount : 0
  const abs = Math.abs(safe)
  const formatted = abs > 0 && abs < 0.01 ? safe.toFixed(4) : safe.toFixed(2)
  return `${currency} ${formatted}`
}

/**
 * Format a metric quantity cleanly without trailing fractional zeroes.
 * @param quantity - Aggregated usage quantity.
 * @returns Human-readable quantity text.
 */
export function formatUsageQuantity(quantity: number): string {
  if (!Number.isFinite(quantity)) return '0'
  if (Number.isInteger(quantity)) return quantity.toLocaleString('en-US')
  return Number(quantity.toFixed(2)).toLocaleString('en-US', { maximumFractionDigits: 2 })
}

/**
 * Format a call success rate ratio into a percentage string.
 * @param rate - Ratio in `[0, 1]` or `null` when there are no calls.
 * @returns Percentage string or em dash when unavailable.
 */
export function formatSuccessRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '—'
  const pct = rate * 100
  if (Number.isInteger(pct)) return `${pct}%`
  return `${pct.toFixed(1)}%`
}
