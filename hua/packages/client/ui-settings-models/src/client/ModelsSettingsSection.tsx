/** Assistant and generation models: saved connections first, then per-use sources, then prices and models. */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type {
  ChatProbeInput,
  ChatProbeResult,
  RelayProbeInput, RelayProbeResult,
  ConnectionHealthUpdate,
  ConnectionKind,
  ConnectionSettingsView,
  ConnectionTestResult,
  ConnectionVendorView,
} from '@hua/connections/types'
import type { ModelInfo } from '@hua/generation/types'
import { IconChevronRightOutlineRegular, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from '@hua/ui-kit/client'
import type { ModelBilling } from './model-billing.tsx'
import { CliCredentials } from './CliCredentials.tsx'
import { CapabilitySources } from './CapabilitySources.tsx'
import { ConnectionDialog, type ConnectionDialogProps } from './ConnectionDialog.tsx'
import { ServiceList } from './GenerationServices.tsx'
import { ConnectionList } from './ConnectionList.tsx'
import { DeleteConnectionDialog } from './DeleteConnectionDialog.tsx'
import { ModelCatalogSection } from './ModelCatalogSection.tsx'
import { ModelPricesSection, type ModelPriceActions } from './ModelPricesSection.tsx'
import type { ConnectionTests } from './connection-tests.ts'
import { createPriceFocus, type PriceFocus } from './price-focus.ts'
import type { VendorFocus } from './vendor-plugins-domain.ts'
import {
  buildCatalogEntries,
  credentialErrorKey,
  toggleConnectionPayload,
  type ConnectionUpsertPayload,
} from './connection-form-domain.ts'
import {
  DEFAULT_CAPABILITY_SOURCES,
  applyHealthUpdate,
  toConnectionTestState,
  type CapabilitySource,
  type CapabilitySourceMap,
  type ConnectionTestState,
} from './connection-health-domain.ts'
import { cloudKinds, connectionShares, isLastInUse, pluginUnavailable } from './connection-list-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import { ModelShares } from './ModelShares.tsx'
import styles from './settings-models.module.css'

/** Host remote operations consumed by {@link ModelsSettingsSection}. */
export interface ModelsSettingsActions extends ModelPriceActions {
  readonly review?: import('./MediaReview.tsx').ReviewActions
  readonly listModels: () => Promise<readonly ModelInfo[]>
  readonly listConnections: () => Promise<readonly ConnectionSettingsView[]>
  readonly probeChat: (input: ChatProbeInput) => Promise<ChatProbeResult>
  readonly assist?: (docsUrl: string) => boolean
  readonly probeRelay?: (input: RelayProbeInput) => Promise<RelayProbeResult>
  readonly customChatModels: ConnectionDialogProps['customChatModels']
  readonly listVendors: () => Promise<readonly ConnectionVendorView[]>
  readonly upsertConnection: (input: ConnectionUpsertPayload) => Promise<ConnectionSettingsView>
  readonly setModelShare: (id: string, model: string, percent: number) => Promise<void>
  readonly removeConnection: (id: string) => Promise<void>
  readonly testConnection: (id: string) => Promise<ConnectionTestResult>
  readonly getCapabilitySource: (kind: ConnectionKind) => Promise<CapabilitySource>
  readonly setCapabilitySource: (kind: ConnectionKind, source: CapabilitySource) => Promise<void>
  readonly followHealth: (signal: AbortSignal) => AsyncIterable<ConnectionHealthUpdate>
}

/** Props injected into {@link ModelsSettingsSection} by the settings slot. */
export interface ModelsSettingsSectionProps {
  readonly close?: () => void
  readonly page: 'assistant' | 'generation'
  readonly billing?: ModelBilling | undefined
  readonly actions: ModelsSettingsActions
  readonly t: (key: ModelsSettingsLocaleKey) => string
  readonly modelFocus: PriceFocus<ModelRequest>
  readonly priceFocus: PriceFocus
  /** 插件页指向的厂商，只由生成服务页处理。 */
  readonly vendorFocus?: PriceFocus<VendorFocus>
  readonly tests: ConnectionTests
}

const PAGE_KINDS: Record<ModelsSettingsSectionProps['page'], readonly ConnectionKind[]> = {
  assistant: ['llm'],
  generation: ['image', 'video', 'audio'],
}

type LoadPhase = 'loading' | 'ready' | { error: ModelsSettingsLocaleKey }

interface ModelRequest {
  missing: string
  provider: string | undefined
}

/** Settings shortcuts shown with the current session's model choices. */
export function ModelManagement({ t, missing, provider, locked, dismiss, open }: ModelRequest & {
  t: ModelsSettingsSectionProps['t']
  locked: boolean
  dismiss: () => void
  open: (request: ModelRequest) => void
}) {
  const manage = (id: string) => {
    dismiss()
    open({ missing: id, provider })
  }
  return <>
    {missing && <button type="button" role="menuitem" disabled={locked} className={styles.sourceMenu}
      onClick={() => { manage(missing) }}>{t('addThisModel')}</button>}
    <button type="button" role="menuitem" disabled={locked} className={styles.sourceMenu}
      onClick={() => { manage('') }}>{t('manageChatModels')}</button>
  </>
}

interface FormModalState {
  readonly initialModel?: string
  /** 新增连接时预选的厂商。 */
  readonly initialVendor?: string
  /** Connection to edit; absent when adding one. */
  readonly connection?: ConnectionSettingsView
}

const NO_VENDOR_FOCUS = createPriceFocus<VendorFocus>()

/** Render saved connections, the per-use source choice, and the collapsed price and model lists. */
export function ModelsSettingsSection({ page, close, actions, priceFocus, modelFocus, vendorFocus = NO_VENDOR_FOCUS, tests, t, billing }: ModelsSettingsSectionProps) {
  const assistant = page === 'assistant'
  const kinds = PAGE_KINDS[page]
  const [phase, setPhase] = useState<LoadPhase>('loading')
  const [models, setModels] = useState<readonly ModelInfo[]>([])
  const [connections, setConnections] = useState<readonly ConnectionSettingsView[]>([])
  const [reviewRevision, setReviewRevision] = useState(0)
  const [vendorRevision, setVendorRevision] = useState(0)
  const [vendors, setVendors] = useState<readonly ConnectionVendorView[]>([])
  const [sources, setSources] = useState<CapabilitySourceMap>(DEFAULT_CAPABILITY_SOURCES)
  const [savingSourceKind, setSavingSourceKind] = useState<ConnectionKind | null>(null)
  const [formModal, setFormModal] = useState<FormModalState | null>(null)
  const [detail, openDetail] = useState<string>()
  const [deleteGroup, setDeleteGroup] = useState<ConnectionSettingsView[]>([])
  const deleteTarget = deleteGroup[0]
  const [busyConnectionId, setBusyConnectionId] = useState<string | null>(null)
  const [toggleFailed, setToggleFailed] = useState(false)
  const [sourceFailed, setSourceFailed] = useState(false)
  const [pricesOpen, setPricesOpen] = useState(false)
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [missingPrices, setMissingPrices] = useState(0)
  const requestSeq = useRef(0)
  const testStates = useSyncExternalStore(tests.subscribe, tests.getSnapshot)
  const priceRequest = useSyncExternalStore(priceFocus.subscribe, priceFocus.getSnapshot)

  const requestedPrice = assistant ? priceRequest : undefined

  const loadData = useCallback(async (refresh = false) => {
    const seq = ++requestSeq.current
    const revision = billing?.get().vendorRevision ?? 0
    if (!refresh) setPhase('loading')
    try {
      const [nextModels, nextConnections, nextVendors, sourceEntries] = await Promise.all([
        assistant ? [] : actions.listModels(),
        actions.listConnections(),
        actions.listVendors(),
        Promise.all(kinds.map(async kind => [kind, await actions.getCapabilitySource(kind)] as const)),
      ])
      if (seq !== requestSeq.current) return
      const nextSources: Record<ConnectionKind, CapabilitySource> = { ...DEFAULT_CAPABILITY_SOURCES }
      for (const [kind, source] of sourceEntries) {
        nextSources[kind] = source
      }
      setModels(nextModels)
      setConnections(nextConnections.filter(item => kinds.includes(item.kind)))
      setVendors(nextVendors)
      setVendorRevision(revision)
      setSources(nextSources)
      setPhase('ready')
    } catch (error) {
      if (seq !== requestSeq.current) return
      setPhase({ error: credentialErrorKey(error) ?? 'loadError' })
    }
  }, [actions, assistant, billing, kinds])

  useEffect(() => {
    let revision = billing?.get().vendorRevision
    const stop = assistant ? undefined : billing?.subscribe(() => {
      setReviewRevision(billing.get().reviewRevision ?? 0)
      const next = billing.get().vendorRevision
      if (next === revision) return
      revision = next
      void loadData(true)
    })
    void loadData()
    return () => { stop?.(); requestSeq.current += 1 }
  }, [assistant, billing, loadData])

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const update of actions.followHealth(controller.signal)) {
          if (controller.signal.aborted) break
          setConnections(prev => applyHealthUpdate(prev, update))
        }
      } catch (error) {
        // Subscription ended on unmount or host disconnect; keep the last known health state.
        void error
      }
    })()
    return () => {
      controller.abort()
    }
  }, [actions])

  // A link to a missing price keeps the price list open after the request is consumed.
  useEffect(() => {
    if (requestedPrice !== undefined) setPricesOpen(true)
  }, [requestedPrice])

  const saved = useMemo(() => connections.filter(item => item.source === 'byok'), [connections])
  const modelRequest = useSyncExternalStore(modelFocus.subscribe, modelFocus.getSnapshot)
  useEffect(() => {
    if (!assistant || !modelRequest || phase !== 'ready') return
    const connection = saved.find(item => `hua-${item.id}` === modelRequest.provider)
      ?? (saved.length === 1 ? saved[0] : undefined)
    setFormModal({ initialModel: modelRequest.missing, ...(connection && { connection }) })
    modelFocus.consume()
  }, [assistant, modelFocus, modelRequest, phase, saved])
  const vendorRequest = useSyncExternalStore(vendorFocus.subscribe, vendorFocus.getSnapshot)
  const [focusedConnection, setFocusedConnection] = useState<string>()
  useEffect(() => {
    if (assistant || !vendorRequest || phase !== 'ready') return
    const match = saved.find(item => item.id === vendorRequest.connectionId)
    if (match) {
      setFocusedConnection(match.id)
      openDetail(match.serviceId ?? match.id)
    }
    // 厂商不在可新增的列表时停在本页，避免弹窗落到默认厂商。
    else if (vendors.some(item => item.id === vendorRequest.vendorId)) setFormModal(current => current ?? { initialVendor: vendorRequest.vendorId })
    vendorFocus.consume()
  }, [assistant, phase, saved, vendorFocus, vendorRequest, vendors])
  const cloud = useMemo(() => cloudKinds(connections), [connections])
  const usable = useMemo(() => connections.filter(item => !pluginUnavailable(item, vendors)), [connections, vendors])
  const shares = useMemo(() => connectionShares(usable, sources), [usable, sources])
  const catalogEntries = useMemo(
    () => buildCatalogEntries(models, connections, vendors),
    [models, connections, vendors],
  )
  const choiceKinds = kinds.filter(kind => {
    if (kind === 'audio' && !cloud.has(kind) && !saved.some(item => item.kind === kind)) return false
    return billing !== undefined || cloud.has(kind) || sources[kind] === 'cloud'
  })
  // Chat prices can also belong to models supplied by the profile.
  const active = detail === '/cloud' ? (choiceKinds.length ? detail : undefined)
    : saved.some(item => (item.serviceId ?? item.id) === detail) ? detail : undefined
  const nav = useMemo(() => ({ active, open: openDetail }), [active])
  const showLists = assistant || saved.length > 0

  const saveConnection = useCallback(async (payload: ConnectionUpsertPayload, toggle = false): Promise<ConnectionSettingsView> => {
    const next = await actions.upsertConnection(payload)
    const peers = connections.filter(item => next.serviceId && item.id !== next.id && item.serviceId === next.serviceId)
    if (!toggle) {
      tests.clear(next.id)
      for (const peer of peers) tests.clear(peer.id)
    }
    if (peers.length > 0 || payload.companion) {
      await loadData(true)
    } else {
      setConnections(prev => {
        const exists = prev.some(item => item.id === next.id)
        return exists ? prev.map(item => (item.id === next.id ? next : item)) : [...prev, next]
      })
    }
    return next
  }, [actions, connections, loadData, tests])

  const saveShare = useCallback(async (id: string, model: string, percent: number) => {
    await actions.setModelShare(id, model, percent)
    await loadData(true)
  }, [actions, loadData])

  const handleToggle = useCallback((connection: ConnectionSettingsView): void => {
    setBusyConnectionId(connection.id)
    setToggleFailed(false)
    void saveConnection(toggleConnectionPayload(connection, !connection.enabled), true)
      .catch(() => { setToggleFailed(true) })
      .finally(() => { setBusyConnectionId(null) })
  }, [saveConnection])

  const toggleService = useCallback((items: ConnectionSettingsView[]) => {
    const [first, peer] = items
    if (!first || busyConnectionId) return
    const enabled = !items.some(item => item.enabled)
    const payload = toggleConnectionPayload(first, enabled)
    setBusyConnectionId(first.id)
    setToggleFailed(false)
    void saveConnection(peer && (peer.kind === 'image' || peer.kind === 'video') ? {
      ...payload, companion: {
        kind: peer.kind, models: peer.models, format: peer.format, weight: peer.weight, enabled,
        ...(peer.endpoints && { endpoints: peer.endpoints }),
        ...(peer.modelAliases && { modelAliases: peer.modelAliases }),
      },
    } : payload, true).catch(() => { setToggleFailed(true) }).finally(() => { setBusyConnectionId(null) })
  }, [busyConnectionId, saveConnection])

  const deleteOne = useCallback((item: ConnectionSettingsView) => { setDeleteGroup([item]) }, [])
  const handleDeleteConnection = useCallback(async () => {
    try {
      for (const item of deleteGroup) {
        await actions.removeConnection(item.id)
        tests.clear(item.id)
        setConnections(prev => prev.filter(row => row.id !== item.id))
      }
    } finally {
      if (deleteGroup.some(item => item.serviceId)) await loadData(true)
    }
  }, [actions, deleteGroup, loadData, tests])

  const handleSelectSource = useCallback(async (kind: ConnectionKind, nextSource: CapabilitySource): Promise<void> => {
    setSavingSourceKind(kind)
    setSourceFailed(false)
    try {
      await actions.setCapabilitySource(kind, nextSource)
      setSources(prev => ({ ...prev, [kind]: nextSource }))
    } catch {
      setSourceFailed(true)
    } finally {
      setSavingSourceKind(prev => (prev === kind ? null : prev))
    }
  }, [actions])

  const handleTestConnection = useCallback((id: string): Promise<ConnectionTestState> => tests.run(id, () => {
    const revision = billing?.get().vendorRevision ?? 0
    return actions.testConnection(id).then(
      result => {
        const state = toConnectionTestState(result)
        return result.outcome === 'unsupported' ? { ...state, vendorRevision: revision } : state
      },
      (): ConnectionTestState => ({ status: 'error', messageKey: 'errorTestGeneric' }),
    )
  }), [actions, billing, tests])

  const selectSource = useCallback((kind: ConnectionKind, source: CapabilitySource): void => {
    void handleSelectSource(kind, source)
  }, [handleSelectSource])
  const handleUseOwn = useCallback((kind: ConnectionKind): void => { void handleSelectSource(kind, 'byok') }, [handleSelectSource])
  const runTest = useCallback((id: string): void => { void handleTestConnection(id) }, [handleTestConnection])
  const manage = useCallback((connection: ConnectionSettingsView): void => { setFormModal({ connection }) }, [])
  const retry = useCallback((): void => { void loadData() }, [loadData])
  const openNew = useCallback((): void => { setFormModal({}) }, [])
  const closeFormModal = useCallback(() => { setFormModal(null) }, [])
  const closeDeleteDialog = useCallback(() => { setDeleteGroup([]) }, [])

  const assist = useCallback((docsUrl: string) => {
    if (!actions.assist?.(docsUrl)) return false
    closeFormModal()
    close?.()
    return true
  }, [actions, close, closeFormModal])

  const listProps = {
    busyId: busyConnectionId, connections: saved, focusId: focusedConnection, review: actions.review,
    reviewRevision, onDelete: deleteOne, onManage: manage, onTest: runTest, onToggle: handleToggle,
    shares, t, tests: testStates, vendorRevision, vendors,
  }
  const sourceOptions = choiceKinds.length > 0 && (
    <CapabilitySources
      nav={assistant ? undefined : nav}
      billing={billing}
      cloud={cloud}
      connections={usable}
      kinds={choiceKinds}
      onSelect={selectSource}
      savingKind={savingSourceKind}
      sources={sources}
      t={t}
    />
  )

  return (
    <section className={styles.root} aria-labelledby="hua-settings-models-title">
      {(!active || phase !== 'ready') && <header className={assistant ? styles.titleGroup : styles.pageHeader}>
        <h1 className={styles.title} id="hua-settings-models-title">{t(assistant ? 'title' : 'generationNav')}</h1>
        {assistant ? <p className={styles.listIntro}>{t('assistantDescription')}</p>
          : <Button disabled={phase !== 'ready'} onClick={openNew} variant="primary">{t('addService')}</Button>}
      </header>}

      {phase === 'loading' ? <p className={styles.sectionSubtitle} role="status">{t('loading')}</p> : null}

      {typeof phase === 'object' ? (
        <div className={styles.inlineBanner} role="alert">
          <span>{t(phase.error)}</span>
          <Button onClick={retry}>{t('retry')}</Button>
        </div>
      ) : null}

      {phase === 'ready' ? (
        <>
          {toggleFailed ? <div className={styles.inlineBanner} role="alert">{t('errorToggleGeneric')}</div> : null}
          {sourceFailed ? <div className={styles.inlineBanner} role="alert">{t('errorSourceUpdateGeneric')}</div> : null}
          {assistant ? <>
            <section aria-labelledby="hua-connections-heading" className={styles.section}>
              <div className={styles.pageHeader}>
                <h2 className={styles.sectionTitle} id="hua-connections-heading">
                  {t('sectionConnectionsTitle')}{' '}
                  <span className={styles.count}>{saved.filter(item => item.enabled).length}</span>
                </h2>
                <Button onClick={openNew} variant="primary">
                  <IconPlusOutlineRegular aria-hidden="true" size={16} />
                  {t('addConnection')}
                </Button>
              </div>
              {saved.length === 0 ? <p className={styles.emptyLine}>{t('assistantEmpty')}</p> : <>
                <p className={styles.listIntro}>{t('sectionConnectionsSubtitle')}</p>
                <ConnectionList {...listProps} />
              </>}
            </section>
            {sourceOptions}
          </> : <ServiceList {...listProps} nav={nav} onStop={toggleService} onRemove={setDeleteGroup}>{sourceOptions}</ServiceList>}

          {!assistant && !active && <ModelShares connections={saved} models={catalogEntries} vendors={vendors} t={t}
            save={saveShare} />}
          {!active && <CliCredentials t={t} />}

          {showLists && !active ? (
            <div>
              {assistant && (
                <Fold
                  hint={missingPrices > 0 ? t('priceMissingCount').replace('{count}', () => String(missingPrices)) : undefined}
                  id="hua-prices"
                  onToggle={setPricesOpen}
                  open={pricesOpen || requestedPrice !== undefined}
                  title={t('priceSectionTitle')}
                >
                  <ModelPricesSection
                    actions={actions}
                    focus={priceFocus}
                    onMissingChange={setMissingPrices}
                    revision={JSON.stringify([sources.llm, connections
                      .map(item => [item.id, item.enabled, item.upstream, item.models, item.includeCatalog, item.chatModelNames])])}
                    t={t}
                  />
                </Fold>
              )}
              {catalogEntries.length > 0 && <Fold id="hua-catalog" onToggle={setCatalogOpen} open={catalogOpen} title={t('sectionCatalogTitle')}>
                <ModelCatalogSection entries={catalogEntries} t={t} />
              </Fold>}
            </div>
          ) : null}
        </>
      ) : null}

      {formModal ? (
        <ConnectionDialog
          language={actions.review?.language() ?? 'en'}
          initialModel={formModal.initialModel}
          initialVendor={formModal.initialVendor}
          probeChat={actions.probeChat}
          probeRelay={actions.probeRelay}
          assist={assist}
          customChatModels={actions.customChatModels}
          connection={formModal.connection}
          connections={connections}
          defaultKind={assistant ? 'llm' : 'image'}
          onClose={closeFormModal}
          onSave={saveConnection}
          onTest={handleTestConnection}
          onUseOwn={handleUseOwn}
          sources={sources}
          t={t}
          vendors={vendors}
        />
      ) : null}

      {deleteTarget ? (
        <DeleteConnectionDialog
          connection={deleteTarget}
          service={deleteGroup.length > 1}
          locked={deleteGroup.some(item => !pluginUnavailable(item, vendors) && isLastInUse(item, usable, sources))}
          onClose={closeDeleteDialog}
          onConfirm={handleDeleteConnection}
          t={t}
        />
      ) : null}
    </section>
  )
}

/** A secondary list, closed until asked for. Its content stays mounted so it can report and receive focus. */
function Fold({ id, title, hint, open, onToggle, children }: {
  readonly id: string
  readonly title: string
  readonly hint?: string | undefined
  readonly open: boolean
  readonly onToggle: (open: boolean) => void
  readonly children: ReactNode
}) {
  return (
    <section aria-labelledby={`${id}-heading`} className={styles.fold}>
      <h2 className={styles.foldHeading}>
        <button
          aria-controls={`${id}-body`}
          aria-expanded={open}
          className={styles.disclosure}
          onClick={() => { onToggle(!open) }}
          type="button"
        >
          <IconChevronRightOutlineRegular aria-hidden="true" className={styles.disclosureChevron} size={14} />
          <span id={`${id}-heading`}>{title}</span>
          {hint ? <span className={styles.foldHint}>{hint}</span> : null}
        </button>
      </h2>
      <div className={styles.foldBody} hidden={!open} id={`${id}-body`}>{children}</div>
    </section>
  )
}
