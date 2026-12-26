/** Chain prompt module settings section for Hua Settings. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  PromptChainKey,
  PromptLocale,
  PromptModuleInput,
  PromptModuleVersion,
  SelectedPromptModule,
} from '@hua/prompt-packs/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import {
  PROMPT_CHAIN_KEYS,
  PROMPT_LOCALES,
  PROMPT_PROTOCOL_LAYERS,
  chainLabelKey,
  createPromptModuleEditorItems,
  draftValidationErrorKey,
  followSavedCopy,
  formatRevisionText,
  isDraftDirty,
  isOlderModule,
  isRevisionConflictError,
  localeLabelKey,
  mapPromptPackErrorKey,
  mergeServerPromptModules,
  validatePromptModuleDraft,
  type MergePromptModulesOptions,
  type PromptModuleEditorItem,
} from './prompt-modules-domain.ts'
import styles from './settings-models.module.css'

function moduleVersion({ packageId, activeRev, rev }: SelectedPromptModule): PromptModuleVersion {
  return { packageId, activeRev, rev }
}

/** Host remote operations consumed by {@link PromptModulesSettingsSection}. */
export interface PromptModulesSettingsActions {
  readonly list: (chain: PromptChainKey, locale: PromptLocale) => Promise<readonly SelectedPromptModule[]>
  readonly save: (
    chain: PromptChainKey,
    locale: PromptLocale,
    moduleKey: string,
    input: PromptModuleInput,
    expected: PromptModuleVersion,
  ) => Promise<SelectedPromptModule>
  readonly reset: (
    chain: PromptChainKey,
    locale: PromptLocale,
    moduleKey: string,
    expected: PromptModuleVersion,
  ) => Promise<SelectedPromptModule>
  readonly watch?: (
    chain: PromptChainKey,
    locale: PromptLocale,
    signal: AbortSignal,
  ) => AsyncIterable<readonly SelectedPromptModule[]>
}

/** Props injected into {@link PromptModulesSettingsSection} by the settings slot. */
export interface PromptModulesSettingsSectionProps {
  readonly actions: PromptModulesSettingsActions
  readonly t: (key: ModelsSettingsLocaleKey) => string
  readonly initialChain?: PromptChainKey
  readonly initialLocale?: PromptLocale
}

type LoadPhase = 'loading' | 'ready' | 'error'

interface EditorState {
  readonly initialized: boolean
  readonly phase: LoadPhase
  readonly items: readonly PromptModuleEditorItem[]
}

const INITIAL_EDITOR_STATE: EditorState = {
  initialized: false,
  phase: 'loading',
  items: [],
}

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
  const [editor, setEditor] = useState<EditorState>(INITIAL_EDITOR_STATE)
  const scopeEpochRef = useRef(0)
  const readSeqRef = useRef(0)

  const applySnapshot = useCallback((
    snapshot: readonly SelectedPromptModule[],
    epoch: number,
    mergeOptions?: MergePromptModulesOptions,
  ) => {
    if (epoch !== scopeEpochRef.current) return
    setEditor(prev => ({
      initialized: true,
      phase: 'ready',
      items: prev.initialized
        ? mergeServerPromptModules(prev.items, snapshot, mergeOptions)
        : createPromptModuleEditorItems(snapshot),
    }))
  }, [])

  const loadModules = useCallback(async (
    selectedChain: PromptChainKey,
    selectedLocale: PromptLocale,
    options?: {
      readonly epoch?: number
      readonly showLoading?: boolean
      readonly mergeOptions?: MergePromptModulesOptions
    },
  ) => {
    const epoch = options?.epoch ?? scopeEpochRef.current
    const readSeq = ++readSeqRef.current
    if (options?.showLoading) {
      setEditor(prev => prev.initialized ? prev : INITIAL_EDITOR_STATE)
    }
    try {
      const next = await actions.list(selectedChain, selectedLocale)
      if (epoch !== scopeEpochRef.current || readSeq !== readSeqRef.current) return
      applySnapshot(next, epoch, options?.mergeOptions)
    } catch {
      if (epoch !== scopeEpochRef.current || readSeq !== readSeqRef.current) return
      setEditor(prev => prev.initialized ? prev : { ...prev, phase: 'error' })
    }
  }, [actions, applySnapshot])

  useEffect(() => {
    const epoch = ++scopeEpochRef.current
    readSeqRef.current += 1
    setEditor(INITIAL_EDITOR_STATE)
    void loadModules(chain, locale, { epoch })

    const watch = actions.watch
    if (!watch) {
      return () => {
        scopeEpochRef.current += 1
      }
    }
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const snapshot of watch(chain, locale, controller.signal)) {
          if (controller.signal.aborted || epoch !== scopeEpochRef.current) break
          applySnapshot(snapshot, epoch)
        }
      } catch (error) {
        // Subscription teardown or transient stream closure is ignored; manual refresh recovers.
        void error
      }
    })()
    return () => {
      scopeEpochRef.current += 1
      controller.abort()
    }
  }, [actions, applySnapshot, chain, loadModules, locale])

  const updateDraft = useCallback((
    moduleKey: string,
    patch: Partial<{ readonly content: string; readonly isEnabled: boolean }>,
  ) => {
    setEditor(prev => ({
      ...prev,
      items: prev.items.map(item => {
        if (item.server.key !== moduleKey) return item
        const nextDraft = { ...item.draft, ...patch }
        return {
          ...item,
          draft: nextDraft,
          errorKey: null,
        }
      }),
    }))
  }, [])

  const discardDraft = useCallback((item: PromptModuleEditorItem) => {
    if (item.conflict && !item.conflict.latestServer) {
      void loadModules(chain, locale, { mergeOptions: { forceResetKey: item.server.key } })
      return
    }
    setEditor(prev => ({
      ...prev,
      items: prev.items.map(entry => {
        if (entry.server.key !== item.server.key) return entry
        const nextServer = entry.conflict?.latestServer ?? entry.server
        return {
          ...entry,
          server: nextServer,
          draft: { content: nextServer.content, isEnabled: nextServer.isEnabled },
          conflict: null,
          errorKey: null,
        }
      }),
    }))
  }, [chain, loadModules, locale])

  const handleSave = useCallback(async (item: PromptModuleEditorItem) => {
    const validation = validatePromptModuleDraft(item.draft)
    if (validation !== null) {
      setEditor(prev => ({
        ...prev,
        items: prev.items.map(entry =>
          entry.server.key === item.server.key
            ? { ...entry, errorKey: draftValidationErrorKey(validation) }
            : entry),
      }))
      return
    }
    const targetChain = chain
    const targetLocale = locale
    const targetKey = item.server.key
    const epochAtStart = scopeEpochRef.current
    setEditor(prev => ({
      ...prev,
      items: prev.items.map(entry =>
        entry.server.key === targetKey
          ? { ...entry, saving: true, errorKey: null }
          : entry),
    }))
    try {
      const saved = await actions.save(
        targetChain,
        targetLocale,
        targetKey,
        { content: item.draft.content, isEnabled: item.draft.isEnabled },
        moduleVersion(item.server),
      )
      if (epochAtStart !== scopeEpochRef.current) return
      setEditor(prev => ({
        ...prev,
        items: prev.items.map(entry => {
          if (entry.server.key !== targetKey) return followSavedCopy(entry, item.server, saved)
          const knownLatest = entry.conflict?.latestServer ?? entry.server
          const finalServer = isOlderModule(saved, knownLatest) ? knownLatest : saved
          return {
            server: finalServer,
            draft: { content: finalServer.content, isEnabled: finalServer.isEnabled },
            conflict: null,
            errorKey: null,
            saving: false,
            resetting: false,
          }
        }),
      }))
    } catch (error) {
      if (epochAtStart !== scopeEpochRef.current) return
      const isConflict = isRevisionConflictError(error)
      const errorKey = mapPromptPackErrorKey(error)
      setEditor(prev => ({
        ...prev,
        items: prev.items.map(entry =>
          entry.server.key === targetKey
            ? {
              ...entry,
              saving: false,
              conflict: isConflict ? (entry.conflict ?? {}) : entry.conflict,
              errorKey: isConflict ? null : errorKey,
            }
            : entry),
      }))
    }
  }, [actions, chain, locale])

  const handleReset = useCallback(async (item: PromptModuleEditorItem) => {
    const targetChain = chain
    const targetLocale = locale
    const targetKey = item.server.key
    const epochAtStart = scopeEpochRef.current
    setEditor(prev => ({
      ...prev,
      items: prev.items.map(entry =>
        entry.server.key === targetKey
          ? { ...entry, resetting: true, errorKey: null }
          : entry),
    }))
    try {
      const resetState = await actions.reset(targetChain, targetLocale, targetKey, moduleVersion(item.server))
      if (epochAtStart !== scopeEpochRef.current) return
      setEditor(prev => ({
        ...prev,
        items: prev.items.map(entry => {
          if (entry.server.key !== targetKey) return entry
          const knownLatest = entry.conflict?.latestServer ?? entry.server
          const finalServer = isOlderModule(resetState, knownLatest) ? knownLatest : resetState
          return {
            server: finalServer,
            draft: { content: finalServer.content, isEnabled: finalServer.isEnabled },
            conflict: null,
            errorKey: null,
            saving: false,
            resetting: false,
          }
        }),
      }))
    } catch (error) {
      if (epochAtStart !== scopeEpochRef.current) return
      const isConflict = isRevisionConflictError(error)
      const errorKey = mapPromptPackErrorKey(error)
      setEditor(prev => ({
        ...prev,
        items: prev.items.map(entry =>
          entry.server.key === targetKey
            ? {
              ...entry,
              resetting: false,
              conflict: isConflict ? (entry.conflict ?? {}) : entry.conflict,
              errorKey: isConflict ? null : errorKey,
            }
            : entry),
      }))
    }
  }, [actions, chain, locale])

  const handleReloadKeepDraft = useCallback((moduleKey: string) => {
    void loadModules(chain, locale, { mergeOptions: { adoptRevKeepDraftKey: moduleKey } })
  }, [chain, locale, loadModules])

  const handleReloadLatest = useCallback((moduleKey: string) => {
    void loadModules(chain, locale, { mergeOptions: { forceResetKey: moduleKey } })
  }, [chain, locale, loadModules])

  const { phase, items } = editor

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
            onClick={() => { void loadModules(chain, locale) }}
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
            onClick={() => { void loadModules(chain, locale, { showLoading: true }) }}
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
                  const otherPackage = item.conflict?.missing
                    || (item.conflict?.latestServer && item.conflict.latestServer.packageId !== item.server.packageId)
                  const canReset = !otherPackage && item.server.source === 'override' && !busy
                  const canSave = !otherPackage && dirty && validation === null && !busy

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
                          <p className={styles.promptConflictDescription}>{t(otherPackage ? 'promptsModulePackageConflict' : 'promptsModuleConflictDescription')}</p>
                          <div className={styles.promptConflictActions}>
                            <button
                              type="button"
                              className={styles.primaryButton}
                              disabled={busy || Boolean(otherPackage)}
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
                            onClick={() => { discardDraft(item) }}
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
