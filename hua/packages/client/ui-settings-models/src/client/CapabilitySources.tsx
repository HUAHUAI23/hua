/** Per use, whether work goes to the platform AI or to the person's own connections. */

import { useSyncExternalStore } from 'react'
import type { ModelBilling } from './model-billing.tsx'
import type { ConnectionKind, ConnectionSettingsView } from '@hua/connections/types'
import { purposeHintLocaleKey, purposeLocaleKey } from './connection-form-domain.ts'
import type { CapabilitySource, CapabilitySourceMap } from './connection-health-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

type Translate = (key: ModelsSettingsLocaleKey) => string

/** Props for {@link CapabilitySources}. */
export interface CapabilitySourcesProps {
  /** Uses that have a choice to make. */
  readonly billing?: ModelBilling | undefined
  readonly kinds: readonly ConnectionKind[]
  readonly sources: CapabilitySourceMap
  readonly connections: readonly ConnectionSettingsView[]
  /** Uses the platform AI can serve now. */
  readonly cloud: ReadonlySet<ConnectionKind>
  readonly savingKind: ConnectionKind | null
  readonly onSelect: (kind: ConnectionKind, source: CapabilitySource) => void
  readonly t: Translate
}

/** One row per use with a two-way choice. Sources are never switched automatically. */
export function CapabilitySources({ billing, kinds, sources, connections, cloud, savingKind, onSelect, t }: CapabilitySourcesProps) {
  return (
    <section aria-labelledby="hua-sources-heading" className={styles.section}>
      <div className={styles.sectionHeader}>
        <h2 className={styles.sectionTitle} id="hua-sources-heading">{t('sectionSourcesTitle')}</h2>
        <p className={styles.listIntro}>{t('sectionSourcesSubtitle')}</p>
      </div>
      {billing && <CloudSummary billing={billing} t={t} />}
      <ul className={styles.rows}>
        {kinds.map(kind => (
          <SourceRow
            cloudAvailable={cloud.has(kind)}
            key={kind}
            kind={kind}
            onSelect={onSelect}
            own={connections.filter(item => item.kind === kind && item.source === 'byok' && item.enabled)}
            saving={savingKind === kind}
            source={sources[kind]}
            t={t}
          />
        ))}
      </ul>
    </section>
  )
}

function CloudSummary({ billing, t }: { billing: ModelBilling; t: Translate }) {
  const { cloud } = useSyncExternalStore(billing.subscribe, billing.get)
  return <div className={styles.chatBilling}>
    <span>{t('sourceCloud')} · {cloud.summary}</span>
    <button type="button" onClick={billing.openAccount}>{t('accountSettings')}</button>
  </div>
}

function SourceRow({ kind, source, own, cloudAvailable, saving, t, onSelect }: {
  readonly kind: ConnectionKind
  readonly source: CapabilitySource
  readonly own: readonly ConnectionSettingsView[]
  readonly cloudAvailable: boolean
  readonly saving: boolean
  readonly t: Translate
  readonly onSelect: CapabilitySourcesProps['onSelect']
}) {
  const name = t(purposeLocaleKey(kind))
  // The explanation of a choice that cannot serve requests; the Host reports an error and keeps the choice.
  const failure: ModelsSettingsLocaleKey | undefined = source === 'byok'
    ? own.length === 0 && cloudAvailable ? 'sourceOwnEmpty' : undefined
    : cloudAvailable ? undefined : 'sourcePlatformUnavailable'
  const [first] = own
  const used = source === 'byok' && first
    ? own.length === 1
      ? t('sourceOwnSingle').replace('{name}', () => first.upstream)
      : t('sourceOwnSeveral').replace('{count}', () => String(own.length))
    : undefined
  const option = (value: CapabilitySource, label: ModelsSettingsLocaleKey, unavailable: ModelsSettingsLocaleKey | undefined) => (
    <button
      aria-pressed={source === value}
      className={styles.sourceOption}
      disabled={saving || (source !== value && unavailable !== undefined)}
      onClick={() => { if (source !== value) onSelect(kind, value) }}
      title={source !== value && unavailable ? t(unavailable) : undefined}
      type="button"
    >
      {t(label)}
    </button>
  )

  return (
    <li className={styles.row} data-capability={kind} data-source={source}>
      <div className={styles.rowIdentity}>
        <h3 className={styles.purposeName}>{name}</h3>
        <p className={styles.rowMeta}>{t(purposeHintLocaleKey(kind))}</p>
      </div>
      <div className={styles.rowActions}>
        <span className={styles.rowStatus} data-tone="muted">
          {saving ? t('sourceSaving') : source === 'byok' && !own.length ? t('sourceOwnUnavailable')
            : t(source === 'byok' ? 'billingOwn' : 'billingPlatform')}
        </span>
        <div aria-label={name} className={styles.sourceSegment} role="group">
          {option('cloud', 'sourceCloud', cloudAvailable ? undefined : 'sourcePlatformUnavailable')}
          {option('byok', 'sourceByok', own.length > 0 ? undefined : 'sourceOwnUnavailable')}
        </div>
      </div>
      {!cloudAvailable && source === 'byok' && <p className={styles.rowDetail} data-tone="muted">{t('cloudNotSupported')}</p>}
      {used ? <p className={styles.rowDetail} data-tone="muted">{used}</p> : null}
      {failure ? <p className={styles.rowDetail} data-tone="error" role="alert">{t(failure)}</p> : null}
    </li>
  )
}
