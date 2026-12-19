/** Create and edit BYOK connection modal form with client-side validation. */

import { useEffect, useState, type SyntheticEvent } from 'react'
import type { ConnectionKind, ConnectionSettingsView } from '@hua/connections/types'
import type { ModelInfo } from '@hua/generation/types'
import {
  CONNECTION_KINDS,
  FORMAT_PRESETS,
  createInitialFormValues,
  isMaskedBaseUrl,
  kindLocaleKey,
  mapUpsertErrorKey,
  parseModelsText,
  toggleModelInText,
  validateConnectionForm,
  type ConnectionFormErrors,
  type ConnectionFormValues,
  type ConnectionUpsertPayload,
} from './connection-form-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

const CUSTOM_FORMAT_OPTION = '__custom__'
/** Saves faster than this never show the keychain authorization hint. */
const KEYCHAIN_HINT_DELAY_MS = 600

/** Props accepted by {@link ConnectionFormModal}. */
export interface ConnectionFormModalProps {
  readonly connection?: ConnectionSettingsView
  readonly defaultKind: ConnectionKind
  readonly rememberedBaseUrl?: string
  readonly enabledOverride?: boolean
  readonly requireBaseUrlNotice?: boolean
  readonly catalogModels: readonly ModelInfo[]
  readonly t: (key: ModelsSettingsLocaleKey) => string
  readonly onSubmit: (payload: ConnectionUpsertPayload) => Promise<void>
  readonly onClose: () => void
}

/** Modal dialog for creating or updating one BYOK connection. */
export function ConnectionFormModal({
  connection,
  defaultKind,
  rememberedBaseUrl,
  enabledOverride,
  requireBaseUrlNotice = false,
  catalogModels,
  t,
  onSubmit,
  onClose,
}: ConnectionFormModalProps) {
  const isEditing = connection !== undefined
  const [values, setValues] = useState<ConnectionFormValues>(() =>
    createInitialFormValues(connection, defaultKind, rememberedBaseUrl, enabledOverride),
  )
  const presets = FORMAT_PRESETS[values.kind]
  const matchesPreset = presets.some(preset => preset.value === values.format)
  const [useCustomFormat, setUseCustomFormat] = useState(!matchesPreset)
  const [showSecret, setShowSecret] = useState(false)
  const [errors, setErrors] = useState<ConnectionFormErrors>({})
  const [submitError, setSubmitError] = useState<ModelsSettingsLocaleKey | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [keychainPending, setKeychainPending] = useState(false)

  const clearError = (field: keyof ConnectionFormErrors): void => {
    setErrors(prev => {
      if (prev[field] === undefined) return prev
      const next: {
        upstream?: ModelsSettingsLocaleKey
        format?: ModelsSettingsLocaleKey
        baseUrl?: ModelsSettingsLocaleKey
        secret?: ModelsSettingsLocaleKey
        models?: ModelsSettingsLocaleKey
        weight?: ModelsSettingsLocaleKey
      } = { ...prev }
      switch (field) {
        case 'upstream': delete next.upstream; break
        case 'format': delete next.format; break
        case 'baseUrl': delete next.baseUrl; break
        case 'secret': delete next.secret; break
        case 'models': delete next.models; break
        case 'weight': delete next.weight; break
      }
      return next
    })
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !submitting) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [onClose, submitting])

  const selectedModels = new Set(parseModelsText(values.modelsText))
  const suggestedModels = catalogModels.filter(model => model.kind === values.kind)
  const showMaskedHint = connection !== undefined && isMaskedBaseUrl(connection.baseUrl)

  const handleKindChange = (nextKind: ConnectionKind): void => {
    const nextPresets = FORMAT_PRESETS[nextKind]
    const nextFormat = nextPresets[0]?.value ?? ''
    const currentPresetDefault = FORMAT_PRESETS[values.kind].find(item => item.value === values.format)?.defaultBaseUrl
    const nextBaseUrl = !isEditing && (!values.baseUrl.trim() || values.baseUrl === currentPresetDefault)
      ? (nextPresets[0]?.defaultBaseUrl ?? '')
      : values.baseUrl
    setValues(prev => ({ ...prev, kind: nextKind, format: nextFormat, baseUrl: nextBaseUrl }))
    setUseCustomFormat(false)
    setErrors({})
    setSubmitError(null)
  }

  const handleFormatSelect = (nextValue: string): void => {
    if (nextValue === CUSTOM_FORMAT_OPTION) {
      setUseCustomFormat(true)
      setValues(prev => ({ ...prev, format: '' }))
      return
    }
    setUseCustomFormat(false)
    const preset = presets.find(item => item.value === nextValue)
    const prevPreset = presets.find(item => item.value === values.format)
    setValues(prev => ({
      ...prev,
      format: nextValue,
      baseUrl: !isEditing && (!prev.baseUrl.trim() || prev.baseUrl === prevPreset?.defaultBaseUrl)
        ? (preset?.defaultBaseUrl ?? prev.baseUrl)
        : prev.baseUrl,
    }))
    clearError('format')
  }

  const handleSubmit = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submitting) return
    setSubmitError(null)
    const result = validateConnectionForm(values, {
      isEditing,
      hasSavedCredential: connection?.credentialConfigured ?? false,
    })
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setSubmitting(true)
    // A first keychain write can wait for a system authorization dialog; explain it once the save is visibly slow.
    const keychainHint = result.payload.secret === undefined
      ? undefined
      : setTimeout(() => { setKeychainPending(true) }, KEYCHAIN_HINT_DELAY_MS)
    try {
      await onSubmit(result.payload)
      onClose()
    } catch (error) {
      setSubmitError(mapUpsertErrorKey(error))
    } finally {
      clearTimeout(keychainHint)
      setKeychainPending(false)
      setSubmitting(false)
    }
  }

  return (
    <div className={styles.backdrop} role="presentation" onClick={event => {
      if (event.target === event.currentTarget && !submitting) onClose()
    }}>
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="hua-connection-form-title"
      >
        <div className={styles.dialogHeader}>
          <div>
            <h2 id="hua-connection-form-title" className={styles.dialogTitle}>
              {isEditing ? t('formEditTitle') : t('formCreateTitle')}
            </h2>
            <p className={styles.dialogSubtitle}>{t('formSubtitle')}</p>
          </div>
          <button
            type="button"
            className={styles.closeButton}
            aria-label={t('actionClose')}
            disabled={submitting}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        {requireBaseUrlNotice ? (
          <div className={styles.noticeBanner} role="status">
            {t('formConfirmBaseUrlNotice')}
          </div>
        ) : null}

        {keychainPending ? (
          <div className={styles.noticeBanner} role="status" data-keychain-pending="true">
            {t('formKeychainPending')}
          </div>
        ) : null}

        {submitError ? (
          <div className={styles.inlineBanner} role="alert">
            {t(submitError)}
          </div>
        ) : null}

        <form className={styles.form} noValidate onSubmit={event => { void handleSubmit(event) }}>
          <div className={styles.fieldRow}>
            <div className={styles.field}>
              <label htmlFor="hua-conn-kind" className={styles.fieldLabel}>{t('fieldKind')}</label>
              <select
                id="hua-conn-kind"
                className={styles.selectInput}
                value={values.kind}
                disabled={submitting || isEditing}
                onChange={event => { handleKindChange(event.target.value as ConnectionKind) }}
              >
                {CONNECTION_KINDS.map(kind => (
                  <option key={kind} value={kind}>{t(kindLocaleKey(kind))}</option>
                ))}
              </select>
            </div>

            <div className={styles.field}>
              <label htmlFor="hua-conn-weight" className={styles.fieldLabel}>{t('fieldWeight')}</label>
              <input
                id="hua-conn-weight"
                className={styles.textInput}
                type="number"
                min={1}
                max={1000}
                step={1}
                value={values.weight}
                disabled={submitting}
                aria-invalid={errors.weight !== undefined}
                onChange={event => {
                  setValues(prev => ({ ...prev, weight: event.target.value }))
                  if (errors.weight) clearError('weight')
                }}
              />
              {errors.weight ? (
                <p className={styles.fieldError} role="alert">{t(errors.weight)}</p>
              ) : (
                <p className={styles.fieldHint}>{t('fieldWeightHint')}</p>
              )}
            </div>
          </div>

          <div className={styles.field}>
            <label htmlFor="hua-conn-upstream" className={styles.fieldLabel}>{t('fieldUpstream')}</label>
            <input
              id="hua-conn-upstream"
              className={styles.textInput}
              type="text"
              value={values.upstream}
              placeholder={t('fieldUpstreamPlaceholder')}
              disabled={submitting}
              aria-invalid={errors.upstream !== undefined}
              onChange={event => {
                setValues(prev => ({ ...prev, upstream: event.target.value }))
                if (errors.upstream) clearError('upstream')
              }}
            />
            {errors.upstream ? <p className={styles.fieldError} role="alert">{t(errors.upstream)}</p> : null}
          </div>

          <div className={styles.field}>
            <label htmlFor="hua-conn-format" className={styles.fieldLabel}>{t('fieldFormat')}</label>
            <select
              id="hua-conn-format"
              className={styles.selectInput}
              value={useCustomFormat ? CUSTOM_FORMAT_OPTION : values.format}
              disabled={submitting}
              aria-invalid={!useCustomFormat && errors.format !== undefined}
              onChange={event => { handleFormatSelect(event.target.value) }}
            >
              {presets.map(preset => (
                <option key={preset.value} value={preset.value}>{preset.label}</option>
              ))}
              <option value={CUSTOM_FORMAT_OPTION}>{t('fieldFormatCustomOption')}</option>
            </select>
            {useCustomFormat ? (
              <input
                id="hua-conn-format-custom"
                className={styles.textInput}
                type="text"
                aria-label={t('fieldFormatCustomLabel')}
                placeholder={t('fieldFormatCustomPlaceholder')}
                value={values.format}
                disabled={submitting}
                aria-invalid={errors.format !== undefined}
                onChange={event => {
                  setValues(prev => ({ ...prev, format: event.target.value }))
                  if (errors.format) clearError('format')
                }}
              />
            ) : null}
            {errors.format ? <p className={styles.fieldError} role="alert">{t(errors.format)}</p> : null}
          </div>

          <div className={styles.field}>
            <label htmlFor="hua-conn-base-url" className={styles.fieldLabel}>{t('fieldBaseUrl')}</label>
            <input
              id="hua-conn-base-url"
              className={styles.textInput}
              type="url"
              value={values.baseUrl}
              placeholder={showMaskedHint ? connection.baseUrl : t('fieldBaseUrlPlaceholder')}
              disabled={submitting}
              aria-invalid={errors.baseUrl !== undefined}
              onChange={event => {
                setValues(prev => ({ ...prev, baseUrl: event.target.value }))
                if (errors.baseUrl) clearError('baseUrl')
              }}
            />
            {errors.baseUrl ? (
              <p className={styles.fieldError} role="alert">{t(errors.baseUrl)}</p>
            ) : showMaskedHint ? (
              <p className={styles.fieldHint}>{t('fieldBaseUrlMaskedHint')}</p>
            ) : null}
          </div>

          <div className={styles.field}>
            <label htmlFor="hua-conn-secret" className={styles.fieldLabel}>
              {t('fieldSecret')}
              {connection?.maskedSecret ? ` (${connection.maskedSecret})` : ''}
            </label>
            <div className={styles.secretRow}>
              <input
                id="hua-conn-secret"
                className={styles.textInput}
                type={showSecret ? 'text' : 'password'}
                autoComplete="new-password"
                value={values.secret}
                placeholder={isEditing ? t('fieldSecretPlaceholderEdit') : t('fieldSecretPlaceholderCreate')}
                disabled={submitting}
                aria-invalid={errors.secret !== undefined}
                onChange={event => {
                  setValues(prev => ({ ...prev, secret: event.target.value }))
                  if (errors.secret) clearError('secret')
                }}
              />
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={submitting}
                onClick={() => { setShowSecret(prev => !prev) }}
              >
                {showSecret ? t('fieldSecretHide') : t('fieldSecretShow')}
              </button>
            </div>
            {errors.secret ? <p className={styles.fieldError} role="alert">{t(errors.secret)}</p> : null}
          </div>

          <div className={styles.field}>
            <label htmlFor="hua-conn-models" className={styles.fieldLabel}>{t('fieldModels')}</label>
            <textarea
              id="hua-conn-models"
              className={styles.textarea}
              value={values.modelsText}
              placeholder={t('fieldModelsPlaceholder')}
              disabled={submitting}
              aria-invalid={errors.models !== undefined}
              onChange={event => {
                setValues(prev => ({ ...prev, modelsText: event.target.value }))
                if (errors.models) clearError('models')
              }}
            />
            {errors.models ? (
              <p className={styles.fieldError} role="alert">{t(errors.models)}</p>
            ) : (
              <p className={styles.fieldHint}>{t('fieldModelsHint')}</p>
            )}
            {suggestedModels.length > 0 ? (
              <div className={styles.quickPickBox}>
                <span className={styles.metaLabel}>{t('fieldModelsQuickPick')}</span>
                <div className={styles.chipList}>
                  {suggestedModels.map(model => {
                    const key = String(model.key)
                    const active = selectedModels.has(key)
                    return (
                      <button
                        key={key}
                        type="button"
                        className={styles.quickPickChip}
                        aria-pressed={active}
                        disabled={submitting}
                        onClick={() => {
                          setValues(prev => ({ ...prev, modelsText: toggleModelInText(prev.modelsText, key) }))
                          if (errors.models) clearError('models')
                        }}
                      >
                        {key}
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}
          </div>

          <label className={styles.checkboxRow}>
            <input
              type="checkbox"
              checked={values.enabled}
              disabled={submitting}
              onChange={event => { setValues(prev => ({ ...prev, enabled: event.target.checked })) }}
            />
            <span>{t('fieldEnabled')}</span>
          </label>

          <div className={styles.dialogFooter}>
            <button type="button" className={styles.secondaryButton} disabled={submitting} onClick={onClose}>
              {t('actionCancel')}
            </button>
            <button type="submit" className={styles.primaryButton} disabled={submitting}>
              {submitting ? t('actionSaving') : t('actionSave')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
