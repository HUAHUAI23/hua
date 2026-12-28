/** Usage statistics settings section for Hua Settings. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, SegmentedControl, Select } from '@hua/ui-kit/client'
import { IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { UsageBreakdown, UsageBreakdownQuery } from '@hua/usage/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'
import {
  USAGE_SOURCE_FILTERS,
  USAGE_TIME_RANGES,
  extractUsageModelKeys,
  filterUsageRows,
  formatSuccessRate,
  formatUsageCost,
  formatUsageQuantity,
  resolveTimeRangeQuery,
  summarizeFilteredRows,
  type UsageSourceFilter,
  type UsageTimeRange,
} from './usage-domain.ts'

/** Host remote operations consumed by {@link UsageSettingsSection}. */
export interface UsageSettingsActions {
  readonly getBreakdown: (query: UsageBreakdownQuery) => Promise<UsageBreakdown>
}

/** Props injected into {@link UsageSettingsSection} by the settings slot. */
export interface UsageSettingsSectionProps {
  readonly actions: UsageSettingsActions
  readonly t: (key: ModelsSettingsLocaleKey) => string
  readonly initialRange?: UsageTimeRange
  readonly now?: () => number
}

type LoadPhase = 'loading' | 'ready' | 'error'

function rangeLabelKey(range: UsageTimeRange): ModelsSettingsLocaleKey {
  switch (range) {
    case '24h': return 'usageRange24h'
    case '7d': return 'usageRange7d'
    case '30d': return 'usageRange30d'
    case 'all': return 'usageRangeAll'
  }
}

function sourceFilterLabelKey(source: UsageSourceFilter): ModelsSettingsLocaleKey {
  switch (source) {
    case 'all': return 'usageSourceAll'
    case 'byok': return 'sourceByok'
    case 'cloud': return 'sourceCloud'
  }
}

function formatMetricLabel(metric: string, t: (key: ModelsSettingsLocaleKey) => string): string {
  switch (metric) {
    case 'token': return t('usageMetricToken')
    case 'image': return t('usageMetricImage')
    case 'duration_second': return t('usageMetricDurationSecond')
    case 'call': return t('usageMetricCall')
    default: return metric
  }
}

/** Render call volume, outcome splits, and BYOK reference cost details. */
export function UsageSettingsSection({
  actions,
  t,
  initialRange = '7d',
  now = Date.now,
}: UsageSettingsSectionProps) {
  const [phase, setPhase] = useState<LoadPhase>('loading')
  const [range, setRange] = useState<UsageTimeRange>(initialRange)
  const [sourceFilter, setSourceFilter] = useState<UsageSourceFilter>('all')
  const [modelFilter, setModelFilter] = useState<string>('all')
  const [result, setResult] = useState<{ breakdown: UsageBreakdown; query: UsageBreakdownQuery }>()
  const breakdown = result?.breakdown
  const requestSeq = useRef(0)

  const loadUsage = useCallback(async (selectedRange: UsageTimeRange) => {
    const seq = ++requestSeq.current
    setPhase('loading')
    try {
      const query = resolveTimeRangeQuery(selectedRange, now())
      const next = await actions.getBreakdown(query)
      if (seq !== requestSeq.current) return
      setResult({ breakdown: next, query })
      setPhase('ready')
    } catch {
      if (seq !== requestSeq.current) return
      setPhase('error')
    }
  }, [actions, now])

  useEffect(() => {
    void loadUsage(range)
    return () => { requestSeq.current += 1 }
  }, [loadUsage, range])

  const allRows = breakdown?.rows ?? []
  const availableModels = useMemo(() => extractUsageModelKeys(allRows), [allRows])
  const effectiveModelFilter = modelFilter !== 'all' && availableModels.includes(modelFilter)
    ? modelFilter
    : 'all'

  const filteredRows = useMemo(
    () => filterUsageRows(allRows, sourceFilter, effectiveModelFilter),
    [allRows, sourceFilter, effectiveModelFilter],
  )

  const metrics = useMemo(() => summarizeFilteredRows(filteredRows), [filteredRows])

  const daily = useMemo(() => (breakdown?.daily ?? []).filter(row =>
    (sourceFilter === 'all' || row.source === sourceFilter)
    && (effectiveModelFilter === 'all' || row.modelKey === effectiveModelFilter)),
  [breakdown, sourceFilter, effectiveModelFilter])
  const images = daily.reduce((sum, row) => sum + row.images, 0)
  const videos = daily.reduce((sum, row) => sum + row.videos, 0)
  const reload = useCallback(() => { void loadUsage(range) }, [loadUsage, range])

  return (
    <section className={styles.root} aria-labelledby="hua-settings-usage-title">
      <header className={styles.usageHeader}>
        <h1 id="hua-settings-usage-title" className={styles.title}>{t('usageTitle')}</h1>
        <SegmentedControl aria-label={t('usageRangeLabel')} value={range} onChange={setRange}
          options={USAGE_TIME_RANGES.map(value => ({ value, label: t(rangeLabelKey(value)) }))} />
      </header>
      <div className={styles.usageFilters}>
        <Select aria-label={t('usageSourceFilterLabel')} value={sourceFilter} onChange={setSourceFilter}
          options={USAGE_SOURCE_FILTERS.map(value => ({ value, label: t(sourceFilterLabelKey(value)) }))} />
        <Select aria-label={t('usageModelFilterLabel')} value={effectiveModelFilter} onChange={setModelFilter}
          options={[{ value: 'all', label: t('usageModelAll') }, ...availableModels.map(value => ({ value, label: value }))]} />
        <Button title={t('refresh')} aria-label={t('refresh')} disabled={phase === 'loading'} onClick={reload}>
          <IconRefreshOutlineRegular size={16} />
        </Button>
      </div>
      {phase === 'loading' && <p role="status">{t('usageLoadingTitle')}</p>}
      {phase === 'error' && <div className={styles.errorBox} role="alert">
        <h2 className={styles.stateTitle}>{t('usageLoadErrorTitle')}</h2>
        <p className={styles.stateDescription}>{t('usageLoadErrorDescription')}</p>
        <Button onClick={reload}>{t('retry')}</Button>
      </div>}
      {phase === 'ready' && result ? (
        <>
          <ul className={styles.kpiGrid} aria-label={t('usageTitle')}>
            <li>{t('usageKpiTotalCalls')}<strong>{formatUsageQuantity(metrics.totals.calls)}</strong></li>
            <li>{t('usageKpiSuccessRate')}<strong>{formatSuccessRate(metrics.successRate)}</strong></li>
            <li>{t('usageOutputs')}<strong>{formatUsageQuantity(images)} / {formatUsageQuantity(videos)}</strong></li>
            <li>{t('usageKpiByokCost')}
              {metrics.byokCostTotals.length ? metrics.byokCostTotals.map(cost =>
                <strong key={cost.currency}>{formatUsageCost(cost.costRef, cost.currency)}</strong>) : <strong>—</strong>}
            </li>
          </ul>
          <section className={styles.section}>
            <div className={styles.sectionHeader}>
              <h2 className={styles.sectionTitle}>{t('usageDaily')}</h2>
              <span className={styles.sectionSubtitle}>{t('usageByokCostNotice')}</span>
            </div>
            <DailyChart rows={daily} query={result.query} label={t('usageDaily')}
              empty={t(allRows.length ? 'usageFilteredEmptyTitle' : 'usageEmptyTitle')} />
          </section>
          <section className={styles.section} aria-labelledby="hua-usage-breakdown-heading">
            <div className={styles.sectionHeader}>
              <h2 id="hua-usage-breakdown-heading" className={styles.sectionTitle}>{t('usageSectionBreakdownTitle')}</h2>
            </div>

            <div className={styles.usageTableWrap}>
              <table className={styles.usageTable}>
                <thead>
                  <tr>
                    <th scope="col">{t('usageColModel')}</th>
                    <th scope="col">{t('usageColSource')}</th>
                    <th scope="col">{t('usageColMetric')}</th>
                    <th scope="col" className={styles.usageNumCell}>{t('usageColCalls')}</th>
                    <th scope="col" className={styles.usageNumCell}>{t('usageColSucceeded')}</th>
                    <th scope="col" className={styles.usageNumCell}>{t('usageColFailed')}</th>
                    <th scope="col" className={styles.usageNumCell}>{t('usageColQuantity')}</th>
                    <th scope="col" className={styles.usageNumCell}>{t('usageColCostRef')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map(row => {
                    const otherCount = row.cancelled + row.unknown
                    return (
                      <tr
                        key={`${row.modelKey}:${row.source}:${row.metric}:${row.currency ?? ''}`}
                        data-source={row.source}
                      >
                        <td className={styles.monoValue} title={row.modelKey}>{row.modelKey}</td>
                        <td>{row.source === 'byok' ? t('sourceByok') : t('sourceCloud')}</td>
                        <td>{formatMetricLabel(row.metric, t)}</td>
                        <td className={styles.usageNumCell}>{row.calls.toLocaleString('en-US')}</td>
                        <td className={`${styles.usageNumCell} ${styles.usageSucceededText}`}>
                          {row.succeeded.toLocaleString('en-US')}
                        </td>
                        <td className={`${styles.usageNumCell} ${row.failed > 0 ? styles.usageFailedText : styles.usageMutedText}`}>
                          {row.failed.toLocaleString('en-US')}
                          {otherCount > 0 ? (
                            <span className={styles.usageSubCount}>(+{otherCount})</span>
                          ) : null}
                        </td>
                        <td className={styles.usageNumCell}>{formatUsageQuantity(row.quantity)}</td>
                        <td className={styles.usageNumCell}>
                          {row.currency !== undefined
                            ? formatUsageCost(row.costRef, row.currency)
                            : <span className={styles.usageMutedText}>—</span>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}
    </section>
  )
}

function dayKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

function DailyChart({ rows, query, label, empty }: {
  rows: NonNullable<UsageBreakdown['daily']>
  query: UsageBreakdownQuery
  label: string
  empty: string
}) {
  const totals = new Map<string, number>()
  for (const row of rows) totals.set(row.day, (totals.get(row.day) ?? 0) + row.calls)
  const first = rows.at(0)
  const last = rows.at(-1)
  if (!first || !last) return <div role="status" className={styles.emptyChart}>{empty}</div>
  const date = new Date(query.from ?? first.day + 'T00:00:00')
  const end = query.to === undefined ? last.day : dayKey(new Date(query.to - 1))
  const days: string[] = []
  date.setHours(12, 0, 0, 0)
  for (; dayKey(date) <= end; date.setDate(date.getDate() + 1)) days.push(dayKey(date))
  const peak = Math.max(1, ...totals.values())
  return <div className={styles.chart} role="list" aria-label={label}>
    {days.map((day, index) => {
      const calls = totals.get(day) ?? 0
      const caption = day + ' · ' + String(calls)
      const show = index % Math.ceil(days.length / 8) === 0 || index === days.length - 1
      return <div key={day} role="listitem" title={caption} aria-label={caption}>
        <span>{days.length <= 12 ? calls : ''}</span>
        <i style={{ height: 98 * calls / peak }} />
        <span>{show ? day.slice(5).replace('-', '/') : ''}</span>
      </div>
    })}
  </div>
}
