/** Model catalog and BYOK connection settings section for Hua Settings. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConnectionKind, ConnectionSettingsView } from '@hua/connections/types'
import type { ModelInfo } from '@hua/generation/types'
import { ConnectionFormModal } from './ConnectionFormModal.tsx'
import { DeleteConnectionDialog } from './DeleteConnectionDialog.tsx'
import {
  buildCatalogEntries,
  filterCatalogEntries,
  filterConnections,
  isMaskedBaseUrl,
  kindLocaleKey,
  type CapabilityFilter,
  type CatalogModelEntry,
  type ConnectionUpsertPayload,
} from './connection-form-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

/** Host remote operations consumed by {@link ModelsSettingsSection}. */
export interface ModelsSettingsActions {
  readonly listModels: () => Promise<readonly ModelInfo[]>
  readonly listConnections: () => Promise<readonly ConnectionSettingsView[]>
  readonly upsertConnection: (input: ConnectionUpsertPayload) => Promise<ConnectionSettingsView>
  readonly removeConnection: (id: string) => Promise<void>
}

/** Props injected into {@link ModelsSettingsSection} by the settings slot. */
export interface ModelsSettingsSectionProps {
  readonly actions: ModelsSettingsActions
  readonly t: (key: ModelsSettingsLocaleKey) => string
}

type LoadPhase = 'loading' | 'ready' | 'error'

interface FormModalState {
  readonly connection?: ConnectionSettingsView
  readonly enabledOverride?: boolean
  readonly requireBaseUrlNotice?: boolean
}

function billingLabelKey(metric: NonNullable<ModelInfo['pricing']['billingMetric']>): ModelsSettingsLocaleKey {
  switch (metric) {
    case 'image': return 'billingMetricImage'
    case 'duration_second': return 'billingMetricDurationSecond'
    case 'token': return 'billingMetricToken'
  }
}

function capabilityTags(
  capabilities: ModelInfo['capabilities'] | undefined,
  t: (key: ModelsSettingsLocaleKey) => string,
): readonly string[] {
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

function filterTabLabelKey(filter: CapabilityFilter): ModelsSettingsLocaleKey {
  switch (filter) {
    case 'all': return 'filterAll'
    case 'llm': return 'filterLlm'
    case 'image': return 'filterImage'
    case 'video': return 'filterVideo'
    case 'audio': return 'filterAudio'
  }
}

/** Render the registered model catalog and BYOK connection management UI. */
export function ModelsSettingsSection({ actions, t }: ModelsSettingsSectionProps) {
  const [phase, setPhase] = useState<LoadPhase>('loading')
  const [models, setModels] = useState<readonly ModelInfo[]>([])
  const [connections, setConnections] = useState<readonly ConnectionSettingsView[]>([])
  const [filter, setFilter] = useState<CapabilityFilter>('all')
  const [search, setSearch] = useState('')
  const [formModal, setFormModal] = useState<FormModalState | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ConnectionSettingsView | null>(null)
  const [busyConnectionId, setBusyConnectionId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<ModelsSettingsLocaleKey | null>(null)
  const requestSeq = useRef(0)
  // Remember unmasked Base URLs entered during this session so quick enable/disable works without re-typing.
  const sessionBaseUrls = useRef(new Map<string, string>())

  const loadData = useCallback(async () => {
    const seq = ++requestSeq.current
    setPhase('loading')
    setActionError(null)
    try {
      const [nextModels, nextConnections] = await Promise.all([
        actions.listModels(),
        actions.listConnections(),
      ])
      if (seq !== requestSeq.current) return
      setModels(nextModels)
      setConnections(nextConnections)
      setPhase('ready')
    } catch {
      if (seq !== requestSeq.current) return
      setPhase('error')
    }
  }, [actions])

  useEffect(() => {
    void loadData()
    return () => { requestSeq.current += 1 }
  }, [loadData])

  const catalogEntries = useMemo(
    () => buildCatalogEntries(models, connections),
    [models, connections],
  )

  const hasAudio = useMemo(
    () => catalogEntries.some(entry => entry.kind === 'audio') || connections.some(item => item.kind === 'audio'),
    [catalogEntries, connections],
  )

  const filterTabs: readonly CapabilityFilter[] = hasAudio
    ? ['all', 'llm', 'image', 'video', 'audio']
    : ['all', 'llm', 'image', 'video']

  const visibleConnections = useMemo(
    () => filterConnections(connections, filter),
    [connections, filter],
  )

  const visibleCatalog = useMemo(
    () => filterCatalogEntries(catalogEntries, filter, search),
    [catalogEntries, filter, search],
  )

  const handleSaveConnection = useCallback(async (payload: ConnectionUpsertPayload): Promise<void> => {
    const saved = await actions.upsertConnection(payload)
    sessionBaseUrls.current.set(saved.id, payload.baseUrl)
    setConnections(prev => {
      const exists = prev.some(item => item.id === saved.id)
      return exists ? prev.map(item => (item.id === saved.id ? saved : item)) : [...prev, saved]
    })
    setActionError(null)
  }, [actions])

  const handleToggleEnabled = async (connection: ConnectionSettingsView): Promise<void> => {
    if (busyConnectionId !== null) return
    const nextEnabled = !connection.enabled
    const resolvedBaseUrl = sessionBaseUrls.current.get(connection.id)
      ?? (isMaskedBaseUrl(connection.baseUrl) ? undefined : connection.baseUrl)

    if (!resolvedBaseUrl) {
      setFormModal({
        connection,
        enabledOverride: nextEnabled,
        requireBaseUrlNotice: true,
      })
      return
    }

    setBusyConnectionId(connection.id)
    setActionError(null)
    try {
      const saved = await actions.upsertConnection({
        id: connection.id,
        kind: connection.kind,
        source: 'byok',
        upstream: connection.upstream,
        format: connection.format,
        baseUrl: resolvedBaseUrl,
        models: connection.models,
        weight: connection.weight,
        enabled: nextEnabled,
      })
      setConnections(prev => prev.map(item => (item.id === saved.id ? saved : item)))
    } catch {
      setActionError('errorToggleGeneric')
    } finally {
      setBusyConnectionId(null)
    }
  }

  const handleDeleteConnection = useCallback(async (id: string): Promise<void> => {
    await actions.removeConnection(id)
    sessionBaseUrls.current.delete(id)
    setConnections(prev => prev.filter(item => item.id !== id))
    setActionError(null)
  }, [actions])

  const closeFormModal = useCallback(() => { setFormModal(null) }, [])
  const closeDeleteDialog = useCallback(() => { setDeleteTarget(null) }, [])

  const defaultKind: ConnectionKind = filter === 'all' ? 'image' : filter

  return (
    <section className={styles.root} aria-labelledby="hua-settings-models-title">
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h1 id="hua-settings-models-title" className={styles.title}>{t('title')}</h1>
          <p className={styles.subtitle}>{t('subtitle')}</p>
        </div>
        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={phase === 'loading'}
            onClick={() => { void loadData() }}
          >
            {t('refresh')}
          </button>
          <button
            type="button"
            className={styles.primaryButton}
            disabled={phase === 'loading'}
            onClick={() => { setFormModal({}) }}
          >
            {t('addConnection')}
          </button>
        </div>
      </header>

      {phase === 'loading' ? (
        <div className={styles.stateBox} role="status" aria-live="polite">
          <h2 className={styles.stateTitle}>{t('loadingTitle')}</h2>
          <p className={styles.stateDescription}>{t('loadingDescription')}</p>
        </div>
      ) : null}

      {phase === 'error' ? (
        <div className={styles.errorBox} role="alert">
          <h2 className={styles.stateTitle}>{t('loadErrorTitle')}</h2>
          <p className={styles.stateDescription}>{t('loadErrorDescription')}</p>
          <button type="button" className={styles.primaryButton} onClick={() => { void loadData() }}>
            {t('retry')}
          </button>
        </div>
      ) : null}

      {phase === 'ready' ? (
        <>
          <div className={styles.toolbar}>
            <div className={styles.filterGroup} role="tablist" aria-label={t('fieldKind')}>
              {filterTabs.map(tab => {
                const count = tab === 'all'
                  ? catalogEntries.length
                  : catalogEntries.filter(entry => entry.kind === tab).length
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={filter === tab}
                    className={styles.filterTab}
                    onClick={() => { setFilter(tab) }}
                  >
                    <span>{t(filterTabLabelKey(tab))}</span>
                    <span className={styles.filterCount}>{count}</span>
                  </button>
                )
              })}
            </div>

            <div className={styles.searchWrap}>
              <input
                type="search"
                className={styles.searchInput}
                value={search}
                aria-label={t('searchModelsPlaceholder')}
                placeholder={t('searchModelsPlaceholder')}
                onChange={event => { setSearch(event.target.value) }}
              />
              {search ? (
                <button
                  type="button"
                  className={styles.searchClear}
                  aria-label={t('clearSearch')}
                  onClick={() => { setSearch('') }}
                >
                  ×
                </button>
              ) : null}
            </div>
          </div>

          {actionError ? (
            <div className={styles.inlineBanner} role="alert">
              <span>{t(actionError)}</span>
            </div>
          ) : null}

          <section className={styles.section} aria-labelledby="hua-connections-heading">
            <div className={styles.sectionHeader}>
              <h2 id="hua-connections-heading" className={styles.sectionTitle}>{t('sectionConnectionsTitle')}</h2>
              <p className={styles.sectionSubtitle}>{t('sectionConnectionsSubtitle')}</p>
            </div>

            {connections.length === 0 ? (
              <div className={styles.stateBox}>
                <h3 className={styles.stateTitle}>{t('connectionsEmptyTitle')}</h3>
                <p className={styles.stateDescription}>{t('connectionsEmptyDescription')}</p>
                <button type="button" className={styles.primaryButton} onClick={() => { setFormModal({}) }}>
                  {t('addConnection')}
                </button>
              </div>
            ) : visibleConnections.length === 0 ? (
              <div className={styles.stateBox}>
                <h3 className={styles.stateTitle}>{t('connectionsFilteredEmptyTitle')}</h3>
                <p className={styles.stateDescription}>{t('connectionsFilteredEmptyDescription')}</p>
              </div>
            ) : (
              <ul className={styles.connectionList}>
                {visibleConnections.map(connection => {
                  const busy = busyConnectionId === connection.id
                  const keyStatus = connection.credentialConfigured
                    ? (connection.maskedSecret ?? t('credentialConfigured'))
                    : t('credentialMissing')
                  return (
                    <li
                      key={connection.id}
                      className={styles.connectionCard}
                      data-enabled={connection.enabled ? 'true' : 'false'}
                    >
                      <div className={styles.cardHeader}>
                        <div className={styles.cardIdentity}>
                          <h3 className={styles.cardTitle}>{connection.upstream}</h3>
                          <span className={styles.brandBadge}>{t(kindLocaleKey(connection.kind))}</span>
                          <span className={styles.badge}>
                            {connection.source === 'byok' ? t('sourceByok') : t('sourceCloud')}
                          </span>
                          <span className={connection.enabled ? styles.enabledBadge : styles.badge}>
                            {connection.enabled ? t('statusEnabled') : t('statusDisabled')}
                          </span>
                        </div>

                        <div className={styles.cardActions}>
                          <button
                            type="button"
                            className={styles.smallButton}
                            disabled={busy}
                            onClick={() => { void handleToggleEnabled(connection) }}
                          >
                            {connection.enabled ? t('actionDisable') : t('actionEnable')}
                          </button>
                          <button
                            type="button"
                            className={styles.smallButton}
                            disabled={busy}
                            onClick={() => { setFormModal({ connection }) }}
                          >
                            {t('actionEdit')}
                          </button>
                          <button
                            type="button"
                            className={styles.dangerGhostButton}
                            disabled={busy}
                            onClick={() => { setDeleteTarget(connection) }}
                          >
                            {t('actionDelete')}
                          </button>
                        </div>
                      </div>

                      <dl className={styles.metaGrid}>
                        <div className={styles.metaItem}>
                          <dt className={styles.metaLabel}>{t('connectionFormatLabel')}</dt>
                          <dd className={styles.monoValue}>{connection.format}</dd>
                        </div>
                        <div className={styles.metaItem}>
                          <dt className={styles.metaLabel}>{t('connectionBaseUrlLabel')}</dt>
                          <dd className={styles.monoValue}>{connection.baseUrl}</dd>
                        </div>
                        <div className={styles.metaItem}>
                          <dt className={styles.metaLabel}>{t('connectionKeyLabel')}</dt>
                          <dd className={styles.monoValue}>{keyStatus}</dd>
                        </div>
                        <div className={styles.metaItem}>
                          <dt className={styles.metaLabel}>{t('connectionWeightLabel')}</dt>
                          <dd className={styles.metaValue}>{connection.weight}</dd>
                        </div>
                      </dl>

                      <div className={styles.field}>
                        <span className={styles.metaLabel}>{t('connectionModelsLabel')}</span>
                        <div className={styles.chipList}>
                          {connection.models.map(modelId => (
                            <span key={modelId} className={styles.modelChip}>{modelId}</span>
                          ))}
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className={styles.section} aria-labelledby="hua-catalog-heading">
            <div className={styles.sectionHeader}>
              <h2 id="hua-catalog-heading" className={styles.sectionTitle}>{t('sectionCatalogTitle')}</h2>
              <p className={styles.sectionSubtitle}>{t('sectionCatalogSubtitle')}</p>
            </div>

            {catalogEntries.length === 0 ? (
              <div className={styles.stateBox}>
                <h3 className={styles.stateTitle}>{t('catalogEmptyTitle')}</h3>
                <p className={styles.stateDescription}>{t('catalogEmptyDescription')}</p>
              </div>
            ) : visibleCatalog.length === 0 ? (
              <div className={styles.stateBox}>
                <h3 className={styles.stateTitle}>{t('catalogFilteredEmptyTitle')}</h3>
                <p className={styles.stateDescription}>{t('catalogFilteredEmptyDescription')}</p>
              </div>
            ) : (
              <ul className={styles.catalogGrid}>
                {visibleCatalog.map(entry => (
                  <CatalogCard key={`${entry.kind}:${entry.id}`} entry={entry} t={t} />
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}

      {formModal ? (() => {
        const remembered = formModal.connection === undefined
          ? undefined
          : sessionBaseUrls.current.get(formModal.connection.id)
        return (
          <ConnectionFormModal
            {...(formModal.connection === undefined ? {} : { connection: formModal.connection })}
            defaultKind={defaultKind}
            {...(remembered === undefined ? {} : { rememberedBaseUrl: remembered })}
            {...(formModal.enabledOverride === undefined ? {} : { enabledOverride: formModal.enabledOverride })}
            {...(formModal.requireBaseUrlNotice === undefined ? {} : { requireBaseUrlNotice: formModal.requireBaseUrlNotice })}
            catalogModels={models}
            t={t}
            onSubmit={handleSaveConnection}
            onClose={closeFormModal}
          />
        )
      })() : null}

      {deleteTarget ? (
        <DeleteConnectionDialog
          connection={deleteTarget}
          t={t}
          onConfirm={handleDeleteConnection}
          onClose={closeDeleteDialog}
        />
      ) : null}
    </section>
  )
}

function CatalogCard({
  entry,
  t,
}: {
  readonly entry: CatalogModelEntry
  readonly t: (key: ModelsSettingsLocaleKey) => string
}) {
  const tags = capabilityTags(entry.capabilities, t)
  const billingText = entry.pricing
    ? [
      entry.pricing.currency,
      entry.pricing.billingMetric ? t(billingLabelKey(entry.pricing.billingMetric)) : undefined,
    ].filter(Boolean).join(' · ')
    : undefined

  return (
    <li className={styles.catalogCard}>
      <div className={styles.catalogCardTop}>
        <span className={styles.brandBadge}>{t(kindLocaleKey(entry.kind))}</span>
        <span className={entry.enabledByokConnections > 0 ? styles.enabledBadge : styles.badge}>
          {entry.enabledByokConnections > 0 ? t('modelConnectionsCovered') : t('modelConnectionsUncovered')}
        </span>
      </div>

      <div>
        <h3 className={styles.cardTitle}>{entry.displayName}</h3>
        <p className={styles.catalogModelKey}>{entry.id}</p>
      </div>

      <div>
        {entry.description ? <p className={styles.catalogDescription}>{entry.description}</p> : null}
        {tags.length > 0 ? (
          <div className={styles.chipList}>
            {tags.map(tag => <span key={tag} className={styles.badge}>{tag}</span>)}
          </div>
        ) : null}
      </div>

      <div className={styles.catalogFooter}>
        <span>
          {t('modelFormatsLabel')}: {entry.apiFormats.join(', ') || '—'}
        </span>
        {billingText ? <span>{t('modelBillingLabel')}: {billingText}</span> : null}
      </div>
    </li>
  )
}
