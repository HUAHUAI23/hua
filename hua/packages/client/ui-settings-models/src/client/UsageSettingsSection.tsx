/** Usage statistics settings section for Hua Settings. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
  const [breakdown, setBreakdown] = useState<UsageBreakdown | null>(null)
  const requestSeq = useRef(0)

  const loadUsage = useCallback(async (selectedRange: UsageTimeRange) => {
    const seq = ++requestSeq.current
    setPhase('loading')
    try {
      const query = resolveTimeRangeQuery(selectedRange, now())
      const next = await actions.getBreakdown(query)
      if (seq !== requestSeq.current) return
      setBreakdown(next)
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

  const hasAnyRecords = allRows.length > 0
  const hasFilteredRecords = filteredRows.length > 0

  return (
    <section className={styles.root} aria-labelledby="hua-settings-usage-title">
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h1 id="hua-settings-usage-title" className={styles.title}>{t('usageTitle')}</h1>
          <p className={styles.subtitle}>{t('usageSubtitle')}</p>
        </div>
        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={phase === 'loading'}
            onClick={() => { void loadUsage(range) }}
          >
            {t('refresh')}
          </button>
        </div>
      </header>

      <div className={styles.usageControls}>
        <div className={styles.filterGroup} role="tablist" aria-label={t('usageRangeLabel')}>
          {USAGE_TIME_RANGES.map(item => (
            <button
              key={item}
              type="button"
              role="tab"
              aria-selected={range === item}
              className={styles.filterTab}
              disabled={phase === 'loading'}
              onClick={() => { setRange(item) }}
            >
              {t(rangeLabelKey(item))}
            </button>
          ))}
        </div>

        <div className={styles.usageFilterRow}>
          <div className={styles.filterGroup} role="radiogroup" aria-label={t('usageSourceFilterLabel')}>
            {USAGE_SOURCE_FILTERS.map(item => (
              <button
                key={item}
                type="button"
                role="radio"
                aria-checked={sourceFilter === item}
                aria-selected={sourceFilter === item}
                className={styles.filterTab}
                disabled={phase === 'loading'}
                onClick={() => { setSourceFilter(item) }}
              >
                {t(sourceFilterLabelKey(item))}
              </button>
            ))}
          </div>

          <select
            className={styles.usageModelSelect}
            aria-label={t('usageModelFilterLabel')}
            value={effectiveModelFilter}
            disabled={phase === 'loading' || availableModels.length === 0}
            onChange={event => { setModelFilter(event.target.value) }}
          >
            <option value="all">{t('usageModelAll')}</option>
            {availableModels.map(key => (
              <option key={key} value={key}>{key}</option>
            ))}
          </select>
        </div>
      </div>

      {phase === 'loading' ? (
        <div className={styles.stateBox} role="status" aria-live="polite">
          <h2 className={styles.stateTitle}>{t('usageLoadingTitle')}</h2>
          <p className={styles.stateDescription}>{t('usageLoadingDescription')}</p>
        </div>
      ) : null}

      {phase === 'error' ? (
        <div className={styles.errorBox} role="alert">
          <h2 className={styles.stateTitle}>{t('usageLoadErrorTitle')}</h2>
          <p className={styles.stateDescription}>{t('usageLoadErrorDescription')}</p>
          <button type="button" className={styles.primaryButton} onClick={() => { void loadUsage(range) }}>
            {t('retry')}
          </button>
        </div>
      ) : null}

      {phase === 'ready' && !hasAnyRecords ? (
        <div className={styles.stateBox}>
          <h2 className={styles.stateTitle}>{t('usageEmptyTitle')}</h2>
          <p className={styles.stateDescription}>{t('usageEmptyDescription')}</p>
          {range !== 'all' ? (
            <button type="button" className={styles.secondaryButton} onClick={() => { setRange('all') }}>
              {t('usageEmptySwitchAll')}
            </button>
          ) : null}
        </div>
      ) : null}

      {phase === 'ready' && hasAnyRecords && !hasFilteredRecords ? (
        <div className={styles.stateBox}>
          <h2 className={styles.stateTitle}>{t('usageFilteredEmptyTitle')}</h2>
          <p className={styles.stateDescription}>{t('usageFilteredEmptyDescription')}</p>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => {
              setSourceFilter('all')
              setModelFilter('all')
            }}
          >
            {t('usageResetFilters')}
          </button>
        </div>
      ) : null}

      {phase === 'ready' && hasFilteredRecords ? (
        <>
          <ul className={styles.kpiGrid} aria-label={t('usageTitle')}>
            <li className={styles.kpiCard} data-kpi="calls">
              <p className={styles.kpiLabel}>{t('usageKpiTotalCalls')}</p>
              <p className={styles.kpiValue}>{metrics.totals.calls.toLocaleString('en-US')}</p>
              <p className={styles.kpiSubtext}>
                {t('sourceByok')} {metrics.bySource.byok.calls} · {t('sourceCloud')} {metrics.bySource.cloud.calls}
              </p>
            </li>

            <li className={styles.kpiCard} data-kpi="succeeded">
              <p className={styles.kpiLabel}>{t('usageKpiSucceeded')}</p>
              <p className={`${styles.kpiValue} ${styles.kpiValueSuccess}`}>
                {metrics.totals.succeeded.toLocaleString('en-US')}
              </p>
              <p className={styles.kpiSubtext}>
                {t('usageKpiSuccessRate')}: {formatSuccessRate(metrics.successRate)}
              </p>
            </li>

            <li className={styles.kpiCard} data-kpi="failed">
              <p className={styles.kpiLabel}>{t('usageKpiFailed')}</p>
              <p className={`${styles.kpiValue} ${metrics.totals.failed > 0 ? styles.kpiValueError : ''}`}>
                {metrics.totals.failed.toLocaleString('en-US')}
              </p>
              <p className={styles.kpiSubtext}>
                {t('usageKpiCancelled')} {metrics.totals.cancelled} · {t('usageKpiUnknown')} {metrics.totals.unknown}
              </p>
            </li>

            <li className={styles.kpiCard} data-kpi="byok-cost">
              <p className={styles.kpiLabel}>{t('usageKpiByokCost')}</p>
              {metrics.byokCostTotals.length > 0 ? (
                <div className={styles.kpiCostList}>
                  {metrics.byokCostTotals.map(entry => (
                    <span key={entry.currency} className={styles.kpiCostItem}>
                      {formatUsageCost(entry.costRef, entry.currency)}
                    </span>
                  ))}
                </div>
              ) : (
                <p className={styles.kpiValue}>—</p>
              )}
              <p className={styles.kpiSubtext}>
                {metrics.byokCostTotals.length > 0 ? t('sourceByok') : t('usageKpiNoCost')}
              </p>
            </li>
          </ul>

          <section className={styles.section} aria-labelledby="hua-usage-byok-heading">
            <div className={styles.sectionHeader}>
              <h2 id="hua-usage-byok-heading" className={styles.sectionTitle}>{t('usageSectionByokTitle')}</h2>
              <p className={styles.sectionSubtitle}>{t('usageSectionByokSubtitle')}</p>
            </div>

            <div className={styles.noticeBanner}>{t('usageByokCostNotice')}</div>

            {metrics.byokCostRows.length > 0 ? (
              <ul className={styles.byokCostGrid}>
                {metrics.byokCostRows.map(row => (
                  <li
                    key={`${row.modelKey}:${row.metric}:${row.currency}`}
                    className={styles.byokCostCard}
                  >
                    <div className={styles.byokCostCardTop}>
                      <span className={styles.brandBadge}>{formatMetricLabel(row.metric, t)}</span>
                      <span className={styles.byokCostAmount}>
                        {formatUsageCost(row.costRef, row.currency)}
                      </span>
                    </div>
                    <p className={styles.monoValue} title={row.modelKey}>{row.modelKey}</p>
                    <p className={styles.kpiSubtext}>
                      {t('usageColCalls')} {row.calls} · {t('usageColSucceeded')} {row.succeeded} · {t('usageColFailed')} {row.failed} · {t('usageColQuantity')} {formatUsageQuantity(row.quantity)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <div className={styles.stateBox}>
                <p className={styles.stateDescription}>{t('usageByokEmptyDescription')}</p>
              </div>
            )}
          </section>

          <section className={styles.section} aria-labelledby="hua-usage-breakdown-heading">
            <div className={styles.sectionHeader}>
              <h2 id="hua-usage-breakdown-heading" className={styles.sectionTitle}>{t('usageSectionBreakdownTitle')}</h2>
              <p className={styles.sectionSubtitle}>{t('usageSectionBreakdownSubtitle')}</p>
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
                        <td>
                          <span className={row.source === 'byok' ? styles.enabledBadge : styles.badge}>
                            {row.source === 'byok' ? t('sourceByok') : t('sourceCloud')}
                          </span>
                        </td>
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
