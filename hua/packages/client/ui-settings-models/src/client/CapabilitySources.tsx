/** Per use, whether work goes to the platform AI or to the person's own connections. */

import { useEffect, useSyncExternalStore } from 'react'
import type { ModelBilling } from './model-billing.tsx'
import type { ConnectionKind, ConnectionSettingsView } from '@hua/connections/types'
import { purposeHintLocaleKey, purposeLocaleKey } from './connection-form-domain.ts'
import type { CapabilitySource, CapabilitySourceMap } from './connection-health-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import { ServiceRow, type ServiceNavigation } from './GenerationServices.tsx'
import styles from './settings-models.module.css'

type Translate = (key: ModelsSettingsLocaleKey) => string

/** Props for {@link CapabilitySources}. */
export interface CapabilitySourcesProps {
  /** Uses that have a choice to make. */
  readonly nav?: ServiceNavigation | undefined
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

const noBilling = () => undefined
const noSubscription = () => noBilling

/** One row per use with a two-way choice. Sources are never switched automatically. */
export function CapabilitySources({ nav, billing, kinds, sources, connections, cloud, savingKind, onSelect, t }: CapabilitySourcesProps) {
  const status = useSyncExternalStore(billing?.subscribe ?? noSubscription, billing?.get ?? noBilling)?.cloud
  const choices = status?.disabled ? kinds.filter(kind => sources[kind] === 'cloud') : kinds
  useEffect(() => {
    if (!choices.length && nav?.active === '/cloud') nav.open(undefined)
  }, [choices.length, nav])
  if (!choices.length) return null
  const controls = (
    <section aria-label={nav ? t('serviceCloud') : t('sectionSourcesTitle')} className={styles.section}>
      {!nav && <div className={styles.sectionHeader}>
        <h2 className={styles.sectionTitle} id="hua-sources-heading">{t('sectionSourcesTitle')}</h2>
        <p className={styles.listIntro}>{t('sectionSourcesSubtitle')}</p>
      </div>}
      {billing && status && !status.disabled && <div className={styles.chatBilling}>
        <span>{t('sourceCloud')} · {status.summary}</span>
        <button type="button" onClick={billing.openAccount}>{t('accountSettings')}</button>
      </div>}
      <ul className={styles.rows}>
        {choices.map(kind => (
          <SourceRow
            showCloud={!status?.disabled}
            cloudAvailable={cloud.has(kind) && !status?.blocked}
            blocked={status?.blocked}
            key={kind}
            kind={kind}
            onSelect={onSelect}
            own={connections.filter(item => item.kind === kind && item.source === 'byok' && item.enabled)}
            saving={savingKind !== null}
            source={sources[kind]}
            t={t}
          />
        ))}
      </ul>
    </section>
  )
  if (!nav) return controls
  return <ServiceRow id="/cloud" nav={nav} t={t} name={t('serviceCloud')} summary={t('serviceQuota')} warning={status?.blocked}>
    {controls}
  </ServiceRow>
}

function SourceRow({ kind, source, own, showCloud, cloudAvailable, blocked, saving, t, onSelect }: {
  readonly blocked: string | undefined
  readonly kind: ConnectionKind
  readonly source: CapabilitySource
  readonly own: readonly ConnectionSettingsView[]
  readonly showCloud: boolean
  readonly cloudAvailable: boolean
  readonly saving: boolean
  readonly t: Translate
  readonly onSelect: CapabilitySourcesProps['onSelect']
}) {
  const name = t(purposeLocaleKey(kind))
  const reason = kind === 'audio' ? t('cloudNotSupported') : blocked ?? t('cloudCatalogUnavailable')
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
  const option = (value: CapabilitySource, label: ModelsSettingsLocaleKey, unavailable: string | undefined) => (
    <button
      aria-pressed={source === value}
      className={styles.sourceOption}
      disabled={saving || (source !== value && unavailable !== undefined)}
      onClick={() => { if (source !== value) onSelect(kind, value) }}
      title={source !== value && unavailable ? unavailable : undefined}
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
          {showCloud && option('cloud', 'sourceCloud', cloudAvailable ? undefined : reason)}
          {option('byok', 'sourceByok', own.length > 0 ? undefined : t('sourceOwnUnavailable'))}
        </div>
      </div>
      {!cloudAvailable && (kind === 'audio' || !blocked) && <p className={styles.rowDetail} data-tone="muted">{reason}</p>}
      {used ? <p className={styles.rowDetail} data-tone="muted">{used}</p> : null}
      {failure ? <p className={styles.rowDetail} data-tone="error" role="alert">{t(failure)}</p> : null}
    </li>
  )
}
