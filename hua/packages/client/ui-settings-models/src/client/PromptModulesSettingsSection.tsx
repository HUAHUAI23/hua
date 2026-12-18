/** Chain prompt module settings section for Hua Settings. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  PromptChainKey,
  PromptLocale,
  PromptModuleInput,
  PromptModuleState,
} from '@hua/prompt-packs/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import {
  PROMPT_CHAIN_KEYS,
  PROMPT_LOCALES,
  PROMPT_PROTOCOL_LAYERS,
  chainLabelKey,
  createPromptModuleEditorItems,
  draftValidationErrorKey,
  formatRevisionText,
  isDraftDirty,
  isRevisionConflictError,
  localeLabelKey,
  mapPromptPackErrorKey,
  mergeServerPromptModules,
  validatePromptModuleDraft,
  type PromptModuleEditorItem,
} from './prompt-modules-domain.ts'
import styles from './settings-models.module.css'

/** Host remote operations consumed by {@link PromptModulesSettingsSection}. */
export interface PromptModulesSettingsActions {
  readonly list: (chain: PromptChainKey, locale: PromptLocale) => Promise<readonly PromptModuleState[]>
  readonly save: (
    chain: PromptChainKey,
    locale: PromptLocale,
    moduleKey: string,
    input: PromptModuleInput,
    expectedRev: number | null,
  ) => Promise<PromptModuleState>
  readonly reset: (
    chain: PromptChainKey,
    locale: PromptLocale,
    moduleKey: string,
    expectedRev: number | null,
  ) => Promise<PromptModuleState>
  readonly watch?: (
    chain: PromptChainKey,
    locale: PromptLocale,
    signal: AbortSignal,
  ) => AsyncIterable<readonly PromptModuleState[]>
}

/** Props injected into {@link PromptModulesSettingsSection} by the settings slot. */
export interface PromptModulesSettingsSectionProps {
  readonly actions: PromptModulesSettingsActions
  readonly t: (key: ModelsSettingsLocaleKey) => string
  readonly initialChain?: PromptChainKey
  readonly initialLocale?: PromptLocale
}

type LoadPhase = 'loading' | 'ready' | 'error'

function ProtocolLayerCard({
  layer,
  t,
}: {
  readonly layer: typeof PROMPT_PROTOCOL_LAYERS[number]
  readonly t: (key: ModelsSettingsLocaleKey) => string
}) {
  return (
    <div
      className={styles.protocolCard}
      data-testid={`prompt-protocol-${layer.id}`}
      aria-readonly="true"
    >
      <div className={styles.protocolCardHeader}>
        <h3 className={styles.protocolCardTitle}>{t(layer.titleKey)}</h3>
        <span className={styles.badge}>{t('promptsProtocolLockedBadge')}</span>
      </div>
      <p className={styles.protocolCardDescription}>{t(layer.descriptionKey)}</p>
    </div>
  )
}

/**
 * Render per-chain and per-locale editable prompt modules with revision tracking,
 * enable/disable toggles, reset-to-default, conflict draft preservation, and locked protocol ends.
 */
export function PromptModulesSettingsSection({
  actions,
  t,
  initialChain = 'writing.screenplay',
  initialLocale = 'zh-Hans',
}: PromptModulesSettingsSectionProps) {
  const [chain, setChain] = useState<PromptChainKey>(initialChain)
  const [locale, setLocale] = useState<PromptLocale>(initialLocale)
  const [phase, setPhase] = useState<LoadPhase>('loading')
  const [items, setItems] = useState<readonly PromptModuleEditorItem[]>([])
  const requestSeq = useRef(0)

  const loadModules = useCallback(async (
    selectedChain: PromptChainKey,
    selectedLocale: PromptLocale,
    mode: 'replace' | 'merge',
    mergeOptions?: { readonly forceResetKey?: string; readonly adoptRevKeepDraftKey?: string },
  ) => {
    const seq = ++requestSeq.current
    if (mode === 'replace') {
      setPhase('loading')
    }
    try {
      const next = await actions.list(selectedChain, selectedLocale)
      if (seq !== requestSeq.current) return
      setItems(prev => mode === 'replace'
        ? createPromptModuleEditorItems(next)
        : mergeServerPromptModules(prev, next, mergeOptions))
      setPhase('ready')
    } catch {
      if (seq !== requestSeq.current) return
      if (mode === 'replace') {
        setPhase('error')
      }
    }
  }, [actions])

  useEffect(() => {
    void loadModules(chain, locale, 'replace')
    return () => { requestSeq.current += 1 }
  }, [chain, locale, loadModules])

  useEffect(() => {
    const watch = actions.watch
    if (!watch) return undefined
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const snapshot of watch(chain, locale, controller.signal)) {
          if (controller.signal.aborted) break
          setItems(prev => prev.length === 0
            ? createPromptModuleEditorItems(snapshot)
            : mergeServerPromptModules(prev, snapshot))
          setPhase('ready')
        }
      } catch (error) {
        // Subscription teardown or transient stream closure is ignored; manual refresh recovers.
        void error
      }
    })()
    return () => {
      controller.abort()
    }
  }, [actions, chain, locale])

  const updateDraft = useCallback((
    moduleKey: string,
    patch: Partial<{ readonly content: string; readonly isEnabled: boolean }>,
  ) => {
    setItems(prev => prev.map(item => {
      if (item.server.key !== moduleKey) return item
      const nextDraft = { ...item.draft, ...patch }
      return {
        ...item,
        draft: nextDraft,
        errorKey: null,
      }
    }))
  }, [])

  const discardDraft = useCallback((moduleKey: string) => {
    setItems(prev => prev.map(item => {
      if (item.server.key !== moduleKey) return item
      return {
        ...item,
        draft: { content: item.server.content, isEnabled: item.server.isEnabled },
        conflict: null,
        errorKey: null,
      }
    }))
  }, [])

  const handleSave = useCallback(async (item: PromptModuleEditorItem) => {
    const validation = validatePromptModuleDraft(item.draft)
    if (validation !== null) {
      setItems(prev => prev.map(entry =>
        entry.server.key === item.server.key
          ? { ...entry, errorKey: draftValidationErrorKey(validation) }
          : entry))
      return
    }
    const targetChain = chain
    const targetLocale = locale
    const targetKey = item.server.key
    const seqAtStart = requestSeq.current
    setItems(prev => prev.map(entry =>
      entry.server.key === targetKey
        ? { ...entry, saving: true, errorKey: null }
        : entry))
    try {
      const saved = await actions.save(
        targetChain,
        targetLocale,
        targetKey,
        { content: item.draft.content, isEnabled: item.draft.isEnabled },
        item.server.rev,
      )
      if (seqAtStart !== requestSeq.current) return
      setItems(prev => prev.map(entry =>
        entry.server.key === targetKey
          ? {
            server: saved,
            draft: { content: saved.content, isEnabled: saved.isEnabled },
            conflict: null,
            errorKey: null,
            saving: false,
            resetting: false,
          }
          : entry))
    } catch (error) {
      if (seqAtStart !== requestSeq.current) return
      const isConflict = isRevisionConflictError(error)
      const errorKey = mapPromptPackErrorKey(error)
      setItems(prev => prev.map(entry =>
        entry.server.key === targetKey
          ? {
            ...entry,
            saving: false,
            conflict: isConflict ? (entry.conflict ?? {}) : entry.conflict,
            errorKey: isConflict ? null : errorKey,
          }
          : entry))
    }
  }, [actions, chain, locale])

  const handleReset = useCallback(async (item: PromptModuleEditorItem) => {
    const targetChain = chain
    const targetLocale = locale
    const targetKey = item.server.key
    const seqAtStart = requestSeq.current
    setItems(prev => prev.map(entry =>
      entry.server.key === targetKey
        ? { ...entry, resetting: true, errorKey: null }
        : entry))
    try {
      const resetState = await actions.reset(targetChain, targetLocale, targetKey, item.server.rev)
      if (seqAtStart !== requestSeq.current) return
      setItems(prev => prev.map(entry =>
        entry.server.key === targetKey
          ? {
            server: resetState,
            draft: { content: resetState.content, isEnabled: resetState.isEnabled },
            conflict: null,
            errorKey: null,
            saving: false,
            resetting: false,
          }
          : entry))
    } catch (error) {
      if (seqAtStart !== requestSeq.current) return
      const isConflict = isRevisionConflictError(error)
      const errorKey = mapPromptPackErrorKey(error)
      setItems(prev => prev.map(entry =>
        entry.server.key === targetKey
          ? {
            ...entry,
            resetting: false,
            conflict: isConflict ? (entry.conflict ?? {}) : entry.conflict,
            errorKey: isConflict ? null : errorKey,
          }
          : entry))
    }
  }, [actions, chain, locale])

  const handleReloadKeepDraft = useCallback((moduleKey: string) => {
    void loadModules(chain, locale, 'merge', { adoptRevKeepDraftKey: moduleKey })
  }, [chain, locale, loadModules])

  const handleReloadLatest = useCallback((moduleKey: string) => {
    void loadModules(chain, locale, 'merge', { forceResetKey: moduleKey })
  }, [chain, locale, loadModules])

  const systemLayer = PROMPT_PROTOCOL_LAYERS[0]
  const outputLayer = PROMPT_PROTOCOL_LAYERS[1]

  return (
    <section className={styles.root} aria-labelledby="hua-settings-prompts-title">
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <h1 id="hua-settings-prompts-title" className={styles.title}>{t('promptsTitle')}</h1>
          <p className={styles.subtitle}>{t('promptsSubtitle')}</p>
        </div>
        <div className={styles.headerActions}>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => { void loadModules(chain, locale, 'merge') }}
          >
            {t('refresh')}
          </button>
        </div>
      </header>

      <div className={styles.toolbar}>
        <div className={styles.filterTabs} role="tablist" aria-label={t('promptsChainFilterLabel')}>
          {PROMPT_CHAIN_KEYS.map(chainKey => (
            <button
              key={chainKey}
              type="button"
              role="tab"
              aria-selected={chain === chainKey}
              className={styles.filterTab}
              onClick={() => { setChain(chainKey) }}
            >
              {t(chainLabelKey(chainKey))}
            </button>
          ))}
        </div>

        <div className={styles.sourceSegment} role="radiogroup" aria-label={t('promptsLocaleFilterLabel')}>
          {PROMPT_LOCALES.map(localeOption => (
            <button
              key={localeOption}
              type="button"
              role="radio"
              aria-checked={locale === localeOption}
              className={styles.sourceOption}
              onClick={() => { setLocale(localeOption) }}
            >
              {t(localeLabelKey(localeOption))}
            </button>
          ))}
        </div>
      </div>

      {phase === 'loading' ? (
        <div className={styles.stateBox} role="status">
          <h2 className={styles.stateTitle}>{t('promptsLoadingTitle')}</h2>
          <p className={styles.stateDescription}>{t('promptsLoadingDescription')}</p>
        </div>
      ) : null}

      {phase === 'error' ? (
        <div className={styles.stateBox} role="alert">
          <h2 className={styles.stateTitle}>{t('promptsLoadErrorTitle')}</h2>
          <p className={styles.stateDescription}>{t('promptsLoadErrorDescription')}</p>
          <button
            type="button"
            className={styles.primaryButton}
            onClick={() => { void loadModules(chain, locale, 'replace') }}
          >
            {t('retry')}
          </button>
        </div>
      ) : null}

      {phase === 'ready' ? (
        <div className={styles.promptLayerStack}>
          <ProtocolLayerCard layer={systemLayer} t={t} />

          <div className={styles.section}>
            <div className={styles.sectionHeader}>
              <div>
                <h2 className={styles.sectionTitle}>{t('promptsEditableLayerTitle')}</h2>
                <p className={styles.sectionSubtitle}>{t('promptsEditableLayerSubtitle')}</p>
              </div>
            </div>

            {items.length === 0 ? (
              <div className={styles.stateBox}>
                <h3 className={styles.stateTitle}>{t('promptsEmptyTitle')}</h3>
                <p className={styles.stateDescription}>{t('promptsEmptyDescription')}</p>
              </div>
            ) : (
              <ol className={styles.promptModuleList}>
                {items.map((item, index) => {
                  const dirty = isDraftDirty(item.server, item.draft)
                  const validation = validatePromptModuleDraft(item.draft)
                  const busy = item.saving || item.resetting
                  const revLabel = formatRevisionText(
                    item.server.rev,
                    t('promptsModuleRevPrefix'),
                    t('promptsModuleRevNone'),
                  )
                  const canReset = item.server.source === 'override' && !busy
                  const canSave = dirty && validation === null && !busy

                  return (
                    <li
                      key={item.server.key}
                      className={item.draft.isEnabled
                        ? styles.promptModuleCard
                        : `${styles.promptModuleCard} ${styles.promptModuleCardDisabled}`}
                      data-testid="prompt-module-card"
                      data-module-key={item.server.key}
                    >
                      <div className={styles.promptModuleCardHeader}>
                        <div className={styles.promptModuleIdentity}>
                          <span className={styles.promptModuleOrdinal}>{String(index + 1).padStart(2, '0')}</span>
                          <h3 className={styles.promptModuleName}>{item.server.name}</h3>
                          <span className={styles.promptModuleKey}>{item.server.key}</span>
                        </div>

                        <div className={styles.promptModuleControls}>
                          <span className={styles.badge}>
                            {item.server.source === 'override'
                              ? t('promptsModuleSourceOverride')
                              : t('promptsModuleSourceDefault')}
                          </span>
                          <span className={styles.badge} data-testid="prompt-module-rev">
                            {revLabel}
                          </span>
                          {!item.draft.isEnabled ? (
                            <span className={styles.badge}>{t('promptsModuleDisabledBadge')}</span>
                          ) : null}
                          {dirty ? (
                            <span className={styles.badge}>{t('promptsModuleUnsavedBadge')}</span>
                          ) : null}
                          <label className={styles.checkboxRow}>
                            <input
                              type="checkbox"
                              role="switch"
                              checked={item.draft.isEnabled}
                              disabled={busy}
                              aria-label={`${item.server.name} — ${t('promptsModuleEnabledToggle')}`}
                              onChange={event => {
                                updateDraft(item.server.key, { isEnabled: event.target.checked })
                              }}
                            />
                            <span>{t('promptsModuleEnabledToggle')}</span>
                          </label>
                        </div>
                      </div>

                      {item.conflict ? (
                        <div className={styles.promptConflictBanner} role="alert" data-testid="prompt-module-conflict">
                          <p className={styles.promptConflictTitle}>{t('promptsModuleConflictTitle')}</p>
                          <p className={styles.promptConflictDescription}>{t('promptsModuleConflictDescription')}</p>
                          <div className={styles.promptConflictActions}>
                            <button
                              type="button"
                              className={styles.primaryButton}
                              disabled={busy}
                              onClick={() => { handleReloadKeepDraft(item.server.key) }}
                            >
                              {t('promptsModuleConflictReloadKeepDraft')}
                            </button>
                            <button
                              type="button"
                              className={styles.secondaryButton}
                              disabled={busy}
                              onClick={() => { handleReloadLatest(item.server.key) }}
                            >
                              {t('promptsModuleConflictReloadLatest')}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      {item.errorKey ? (
                        <p className={styles.promptErrorBanner} role="alert">{t(item.errorKey)}</p>
                      ) : null}

                      <textarea
                        className={styles.promptModuleTextarea}
                        aria-label={`${item.server.name} — ${t('promptsModuleContentLabel')}`}
                        value={item.draft.content}
                        disabled={busy}
                        onChange={event => {
                          updateDraft(item.server.key, { content: event.target.value })
                        }}
                      />

                      {validation !== null && dirty ? (
                        <p className={styles.promptErrorBanner} role="alert">
                          {t(draftValidationErrorKey(validation))}
                        </p>
                      ) : null}

                      <div className={styles.promptModuleFooter}>
                        {dirty ? (
                          <button
                            type="button"
                            className={styles.secondaryButton}
                            disabled={busy}
                            onClick={() => { discardDraft(item.server.key) }}
                          >
                            {t('promptsModuleActionDiscard')}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={styles.secondaryButton}
                          disabled={!canReset}
                          onClick={() => { void handleReset(item) }}
                        >
                          {item.resetting ? t('promptsModuleActionResetting') : t('promptsModuleActionReset')}
                        </button>
                        <button
                          type="button"
                          className={styles.primaryButton}
                          disabled={!canSave}
                          onClick={() => { void handleSave(item) }}
                        >
                          {item.saving ? t('promptsModuleActionSaving') : t('promptsModuleActionSave')}
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ol>
            )}
          </div>

          <ProtocolLayerCard layer={outputLayer} t={t} />
        </div>
      ) : null}
    </section>
  )
}
