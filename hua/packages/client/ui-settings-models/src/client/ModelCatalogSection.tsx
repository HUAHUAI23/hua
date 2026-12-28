/** Read-only list of the models that can be used, filtered by use and name. */

import { useState } from 'react'
import type { ModelInfo } from '@hua/generation/types'
import {
  CONNECTION_KINDS, filterCatalogEntries, kindLocaleKey, type CapabilityFilter, type CatalogModelEntry,
} from './connection-form-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

type Translate = (key: ModelsSettingsLocaleKey) => string

function billingLabelKey(metric: NonNullable<ModelInfo['pricing']['billingMetric']>): ModelsSettingsLocaleKey {
  switch (metric) {
    case 'image': return 'billingMetricImage'
    case 'duration_second': return 'billingMetricDurationSecond'
    case 'token': return 'billingMetricToken'
  }
}

function capabilityTags(capabilities: ModelInfo['capabilities'] | undefined, t: Translate): readonly string[] {
  if (!capabilities) return []
  const tags: string[] = []
  if (capabilities.supportsFirstFrame) tags.push(t('capabilityFirstFrame'))
  if (capabilities.supportsLastFrame) tags.push(t('capabilityLastFrame'))
  if (capabilities.supportsReferenceImages) tags.push(t('capabilityReferenceImages'))
  if (capabilities.supportsReferenceVideos) tags.push(t('capabilityReferenceVideos'))
  if (capabilities.supportsReferenceAudio) tags.push(t('capabilityReferenceAudio'))
  if (capabilities.supportsLastFrameOutput) tags.push(t('capabilityLastFrameOutput'))
  return tags
}

/** The model list with its own use tabs and search field. */
export function ModelCatalogSection({ entries, t }: { readonly entries: readonly CatalogModelEntry[]; readonly t: Translate }) {
  const [filter, setFilter] = useState<CapabilityFilter>('all')
  const [search, setSearch] = useState('')
  const tabs: readonly CapabilityFilter[] = ['all', ...CONNECTION_KINDS.filter(kind => entries.some(entry => entry.kind === kind))]
  const visible = filterCatalogEntries(entries, filter, search)

  if (entries.length === 0) return <p className={styles.sectionSubtitle}>{t('catalogEmpty')}</p>

  return (
    <div className={styles.section}>
      <div className={styles.toolbar}>
        <div aria-label={t('fieldKind')} className={styles.filterGroup} role="tablist">
          {tabs.map(tab => (
            <button
              aria-selected={filter === tab}
              className={styles.filterTab}
              key={tab}
              onClick={() => { setFilter(tab) }}
              role="tab"
              type="button"
            >
              <span>{t(tab === 'all' ? 'filterAll' : kindLocaleKey(tab))}</span>
              <span className={styles.filterCount}>
                {tab === 'all' ? entries.length : entries.filter(entry => entry.kind === tab).length}
              </span>
            </button>
          ))}
        </div>
        <div className={styles.searchWrap}>
          <input
            aria-label={t('searchModelsPlaceholder')}
            className={styles.searchInput}
            onChange={event => { setSearch(event.target.value) }}
            placeholder={t('searchModelsPlaceholder')}
            type="search"
            value={search}
          />
          {search ? (
            <button aria-label={t('clearSearch')} className={styles.searchClear} onClick={() => { setSearch('') }} type="button">×</button>
          ) : null}
        </div>
      </div>
      {visible.length === 0 ? <p className={styles.sectionSubtitle} role="status">{t('catalogNoMatch')}</p> : (
        <ul className={styles.rows}>
          {visible.map(entry => <CatalogRow entry={entry} key={`${entry.kind}:${entry.id}`} t={t} />)}
        </ul>
      )}
    </div>
  )
}

function CatalogRow({ entry, t }: { readonly entry: CatalogModelEntry; readonly t: Translate }) {
  let billing: string | undefined
  if (entry.pricing?.currency === 'UNPRICED') billing = t('priceSourceUnknown')
  else if (entry.pricing) {
    const metric = entry.pricing.billingMetric
    billing = [entry.pricing.currency, metric ? t(billingLabelKey(metric)) : undefined].filter(Boolean).join(' · ')
  }
  const meta = [t(kindLocaleKey(entry.kind)), ...capabilityTags(entry.capabilities, t), billing].filter(Boolean).join(' · ')

  return (
    <li className={styles.row}>
      <div className={styles.rowIdentity}>
        <h3 className={styles.purposeName}>{entry.displayName}</h3>
        <p className={styles.rowMeta}>{meta}</p>
        {entry.description ? <p className={styles.rowMeta}>{entry.description}</p> : null}
      </div>
      <span className={styles.rowStatus} data-tone={entry.enabledByokConnections > 0 ? 'success' : 'muted'}>
        {t(entry.enabledByokConnections > 0 ? 'modelConnectionsCovered' : 'modelConnectionsUncovered')}
      </span>
    </li>
  )
}
