/** Prompt preset quick panel and variable fill-in popover for the free-chat composer toolbar. */

import { useCallback, useId, useMemo, useRef, useState, type SyntheticEvent } from 'react'
import type { PresetSelection } from '@hua/free-chat/types'
import type { PromptPreset, PromptPresetId } from '@hua/prompt-presets/types'
import { buildPresetVariableValues, errorMessage, groupPresetsByCategory } from './domain.ts'
import styles from './free-chat.module.css'
import { PopoverPortal } from './PopoverPortal.tsx'
import type { FreeChatTranslator } from './types.ts'

/** Props for {@link PresetPicker}. */
export interface PresetPickerProps {
  readonly presets: readonly PromptPreset[]
  readonly activePresetId: PromptPresetId | null
  readonly loading: boolean
  readonly error: string | null
  readonly busy: boolean
  readonly open: boolean
  readonly compact?: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onRetry: () => void
  readonly onApplyPreset: (selection: PresetSelection | null) => Promise<void>
  readonly onOpenManager: () => void
  readonly t: FreeChatTranslator
}

/** Props for {@link PresetPopoverContent}. */
export interface PresetPopoverContentProps {
  readonly presets: readonly PromptPreset[]
  readonly activePresetId: PromptPresetId | null
  readonly loading: boolean
  readonly error: string | null
  readonly busy: boolean
  readonly onRetry: () => void
  readonly onApplyPreset: (selection: PresetSelection | null) => Promise<void>
  readonly onOpenManager: () => void
  readonly onClose?: () => void
  readonly t: FreeChatTranslator
}

export function SparkleIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M8 2 9.4 6.1 13.5 7.5 9.4 8.9 8 13 6.6 8.9 2.5 7.5 6.6 6.1 8 2Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ChevronIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4.5 6.5 8 10l3.5-3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function CheckIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Inner panel for searching, applying (with optional variable fill-in), or clearing prompt presets.
 * @param props - Preset catalog state, selection callbacks, and translator.
 * @returns Popover body element.
 */
export function PresetPopoverContent({
  presets,
  activePresetId,
  loading,
  error,
  busy,
  onRetry,
  onApplyPreset,
  onOpenManager,
  onClose,
  t,
}: PresetPopoverContentProps) {
  const idPrefix = useId()
  const [search, setSearch] = useState('')
  const [pendingPreset, setPendingPreset] = useState<PromptPreset | null>(null)
  const [variableDraft, setVariableDraft] = useState<Record<string, string>>({})
  const [applying, setApplying] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const groups = useMemo(() => groupPresetsByCategory(presets, search), [presets, search])

  const applySelection = async (selection: PresetSelection | null) => {
    setApplying(true)
    setActionError(null)
    try {
      await onApplyPreset(selection)
      setPendingPreset(null)
      setVariableDraft({})
      onClose?.()
    } catch (err) {
      setActionError(errorMessage(err, t('actionFailed')))
    } finally {
      setApplying(false)
    }
  }

  const handlePickPreset = (item: PromptPreset) => {
    setActionError(null)
    if (item.variables.length === 0) {
      void applySelection({ id: item.id, values: {} })
      return
    }
    setPendingPreset(item)
    setVariableDraft(buildPresetVariableValues(item.variables, {}))
  }

  const handleSubmitVariables = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!pendingPreset) return
    const values = buildPresetVariableValues(pendingPreset.variables, variableDraft)
    void applySelection({ id: pendingPreset.id, values })
  }

  if (pendingPreset) {
    return (
      <>
        <div className={styles.popoverHeader}>
          <h3 className={styles.popoverTitle}>{pendingPreset.name}</h3>
          <button
            type="button"
            className={styles.headerAction}
            onClick={() => {
              setPendingPreset(null)
              setActionError(null)
            }}
            disabled={applying}
          >
            {t('presetVariablesBack')}
          </button>
        </div>

        <form className={styles.formBody} onSubmit={handleSubmitVariables}>
          <p className={styles.templatePreview}>{pendingPreset.template}</p>

          {pendingPreset.variables.map(varName => {
            const fieldId = `${idPrefix}-var-${varName}`
            return (
              <div key={varName} className={styles.field}>
                <label className={styles.fieldLabel} htmlFor={fieldId}>
                  {varName}
                </label>
                <input
                  id={fieldId}
                  type="text"
                  className={styles.input}
                  value={variableDraft[varName] ?? ''}
                  onChange={event => { setVariableDraft(prev => ({ ...prev, [varName]: event.target.value })) }}
                  placeholder={t('presetVariablesPlaceholder', { name: varName })}
                  disabled={applying}
                />
              </div>
            )
          })}

          {actionError ? (
            <p className={styles.inlineError} role="alert">{actionError}</p>
          ) : null}

          <div className={styles.formActions}>
            <button type="submit" className={styles.primaryButton} disabled={applying || busy}>
              {applying ? t('presetVariablesApplying') : t('presetVariablesApply')}
            </button>
          </div>
        </form>
      </>
    )
  }

  return (
    <>
      <div className={styles.popoverHeader}>
        <h3 className={styles.popoverTitle}>{t('presetPopoverTitle')}</h3>
      </div>

      {loading ? (
        <div className={styles.stateBox} role="status">
          <p className={styles.stateTitle}>{t('presetLoading')}</p>
        </div>
      ) : error ? (
        <div className={styles.errorBox} role="alert">
          <div>
            <strong>{t('presetErrorTitle')}</strong>
            <div>{error}</div>
          </div>
          <div>
            <button type="button" className={styles.secondaryButton} onClick={onRetry}>
              {t('retry')}
            </button>
          </div>
        </div>
      ) : (
        <>
          {presets.length > 0 ? (
            <div className={styles.searchRow}>
              <input
                type="search"
                className={styles.input}
                aria-label={t('presetSearchPlaceholder')}
                placeholder={t('presetSearchPlaceholder')}
                value={search}
                onChange={event => { setSearch(event.target.value) }}
              />
            </div>
          ) : null}

          {actionError ? (
            <div className={styles.errorBox} role="alert">{actionError}</div>
          ) : null}

          <div className={styles.list} role="listbox" aria-label={t('presetPopoverTitle')}>
            <button
              type="button"
              role="option"
              aria-selected={activePresetId === null}
              className={`${styles.option} ${activePresetId === null ? styles.optionSelected : ''}`}
              disabled={busy || applying}
              onClick={() => { void applySelection(null) }}
            >
              <span className={styles.optionCheck}>
                {activePresetId === null ? <CheckIcon /> : null}
              </span>
              <span className={styles.optionMain}>
                <span className={styles.optionTitle}>{t('presetNoneOption')}</span>
                <span className={styles.optionMeta}>{t('presetNoneDescription')}</span>
              </span>
            </button>

            {presets.length === 0 ? (
              <div className={styles.stateBox}>
                <p className={styles.stateTitle}>{t('presetEmptyTitle')}</p>
                <p className={styles.stateHint}>{t('presetEmptyHint')}</p>
              </div>
            ) : groups.length === 0 ? (
              <div className={styles.stateBox}>
                <p className={styles.stateHint}>{t('presetSearchEmpty')}</p>
              </div>
            ) : (
              groups.map(group => (
                <div key={group.category}>
                  <div className={styles.groupHeading}>{group.category}</div>
                  {group.presets.map(item => {
                    const selected = item.id === activePresetId
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={`${styles.option} ${selected ? styles.optionSelected : ''}`}
                        disabled={busy || applying}
                        onClick={() => { handlePickPreset(item) }}
                      >
                        <span className={styles.optionCheck}>
                          {selected ? <CheckIcon /> : null}
                        </span>
                        <span className={styles.optionMain}>
                          <span className={styles.optionTitleRow}>
                            <span className={styles.optionTitle}>{item.name}</span>
                            <span className={styles.badge}>
                              {item.builtin ? t('presetBuiltinBadge') : t('presetCustomBadge')}
                            </span>
                            {item.variables.length > 0 ? (
                              <span className={styles.badge}>
                                {t('presetVariablesCount', { count: item.variables.length })}
                              </span>
                            ) : null}
                          </span>
                          <span className={styles.optionMeta}>{item.template}</span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              ))
            )}
          </div>
        </>
      )}

      <div className={styles.footer}>
        <button
          type="button"
          className={styles.footerLinkButton}
          onClick={() => {
            onClose?.()
            onOpenManager()
          }}
        >
          {t('presetManageAction')}
        </button>
      </div>
    </>
  )
}

/**
 * Toolbar button and portal-mounted popover for selecting or managing prompt presets.
 * @param props - Picker state, callbacks, and translator.
 * @returns Trigger button with optional portal popover.
 */
export function PresetPicker(props: PresetPickerProps) {
  const { onOpenChange } = props
  const anchorRef = useRef<HTMLButtonElement>(null)
  const active = props.presets.find(item => item.id === props.activePresetId) ?? null
  const ariaLabel = active
    ? props.t('presetActiveAria', { name: active.name })
    : props.t('presetButtonAria')
  const handleClose = useCallback(() => { onOpenChange(false) }, [onOpenChange])

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`${styles.trigger} ${active ? styles.triggerActive : ''} ${props.compact ? styles.triggerCompact : ''}`}
        aria-label={ariaLabel}
        title={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={props.open}
        onClick={() => { onOpenChange(!props.open) }}
      >
        <span className={styles.triggerIcon}><SparkleIcon /></span>
        <span className={styles.triggerLabel}>{active ? active.name : props.t('presetButton')}</span>
        <span className={styles.triggerChevron}><ChevronIcon /></span>
      </button>

      <PopoverPortal
        open={props.open}
        anchorRef={anchorRef}
        ariaLabel={props.t('presetPopoverTitle')}
        onClose={handleClose}
      >
        <PresetPopoverContent
          presets={props.presets}
          activePresetId={props.activePresetId}
          loading={props.loading}
          error={props.error}
          busy={props.busy}
          onRetry={props.onRetry}
          onApplyPreset={props.onApplyPreset}
          onOpenManager={props.onOpenManager}
          onClose={handleClose}
          t={props.t}
        />
      </PopoverPortal>
    </>
  )
}
