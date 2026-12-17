/** Modal dialog for creating or editing a story asset with live stable `@ref` preview. */
import { useEffect, useId, useMemo, useState, type SubmitEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssetInput, AssetType, AssetView } from '@hua/story-assets/types'
import { ASSET_TYPES, assetTypeLocaleKey, mapAssetErrorKey, previewAssetRefKey } from './ref-preview.ts'
import css from './assets.module.css'

type Translate = PropsLocale<'huaAssets'>['t']

/** Props for {@link AssetFormModal}. */
export interface AssetFormModalProps {
  /** Existing asset when editing, or `null` when creating a new asset. */
  readonly asset: AssetView | null
  /** Existing `refKey` values in the active scope for accurate collision previews. */
  readonly takenRefKeys: ReadonlySet<string>
  /** Whether the save mutation is currently in flight. */
  readonly submitting: boolean
  /** Error returned by the most recent save attempt, if any. */
  readonly error: unknown
  /** Localized message lookup. */
  readonly t: Translate
  /** Submit validated create/edit fields. */
  readonly onSubmit: (input: AssetInput) => void
  /** Dismiss the dialog. */
  readonly onClose: () => void
}

/**
 * Create/edit modal for a story asset (name, type, description, and stable `@ref` preview).
 * @param props - Modal state and callbacks.
 * @returns Accessible dialog overlay.
 */
export function AssetFormModal({
  asset,
  takenRefKeys,
  submitting,
  error,
  t,
  onSubmit,
  onClose,
}: AssetFormModalProps) {
  const isEdit = asset !== null
  const [type, setType] = useState<AssetType>(asset?.type ?? 'character')
  const [name, setName] = useState(asset?.name ?? '')
  const [description, setDescription] = useState(asset?.description ?? '')
  const titleId = useId()
  const nameId = useId()
  const descriptionId = useId()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !submitting) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [onClose, submitting])

  const previewRef = useMemo(() => {
    if (isEdit) return asset.refKey
    return previewAssetRefKey(type, name, takenRefKeys)
  }, [asset, isEdit, name, takenRefKeys, type])

  const trimmedName = name.trim()
  const canSubmit = trimmedName.length > 0 && !submitting

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!canSubmit) return
    const trimmedDescription = description.trim()
    const input: AssetInput = {
      ...(isEdit ? { id: asset.id } : {}),
      type,
      name: trimmedName,
      description: trimmedDescription.length > 0 ? trimmedDescription : null,
    }
    onSubmit(input)
  }

  return (
    <div
      className={css.backdrop}
      data-testid="hua-assets-form-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget && !submitting) onClose()
      }}
    >
      <div
        aria-labelledby={titleId}
        aria-modal="true"
        className={css.dialog}
        data-testid="hua-assets-form-dialog"
        role="dialog"
      >
        <div className={css.dialogHeader}>
          <h2 className={css.dialogTitle} id={titleId}>
            {t(isEdit ? 'editTitle' : 'createTitle')}
          </h2>
          <button
            aria-label={t('closeDialog')}
            className={css.closeButton}
            disabled={submitting}
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </div>

        <form className={css.form} onSubmit={handleSubmit}>
          <div className={css.field}>
            <span className={css.fieldLabel}>{t('fieldType')}</span>
            <div aria-label={t('fieldType')} className={css.radioRow} role="radiogroup">
              {ASSET_TYPES.map(option => (
                <button
                  aria-checked={type === option}
                  className={css.radioOption}
                  disabled={submitting || isEdit}
                  key={option}
                  onClick={() => { setType(option) }}
                  role="radio"
                  type="button"
                >
                  {t(assetTypeLocaleKey(option))}
                </button>
              ))}
            </div>
            {isEdit ? <p className={css.fieldHint}>{t('fieldTypeLocked')}</p> : null}
          </div>

          <div className={css.field}>
            <label className={css.fieldLabel} htmlFor={nameId}>
              {t('fieldName')}
            </label>
            <input
              autoFocus
              className={css.textInput}
              disabled={submitting}
              id={nameId}
              onChange={event => { setName(event.currentTarget.value) }}
              placeholder={t('fieldNamePlaceholder')}
              required
              type="text"
              value={name}
            />
          </div>

          <div className={css.field}>
            <span className={css.fieldLabel}>
              {t(isEdit ? 'fieldRefStable' : 'fieldRefPreview')}
            </span>
            <div className={css.refPreviewBox} data-testid="hua-assets-ref-preview">
              {previewRef ? (
                <code className={css.refPreviewValue}>@{previewRef}</code>
              ) : (
                <span className={css.refPreviewPlaceholder}>{t('fieldRefPlaceholder')}</span>
              )}
            </div>
            <p className={css.fieldHint}>
              {t(isEdit ? 'fieldRefHintEdit' : 'fieldRefHintCreate')}
            </p>
          </div>

          <div className={css.field}>
            <label className={css.fieldLabel} htmlFor={descriptionId}>
              {t('fieldDescription')}
            </label>
            <textarea
              className={css.textarea}
              disabled={submitting}
              id={descriptionId}
              onChange={event => { setDescription(event.currentTarget.value) }}
              placeholder={t('fieldDescriptionPlaceholder')}
              value={description}
            />
          </div>

          {error ? (
            <p className={css.errorText} role="alert">
              {t(mapAssetErrorKey(error))}
            </p>
          ) : null}

          <div className={css.dialogFooter}>
            <button
              className={css.secondaryButton}
              disabled={submitting}
              onClick={onClose}
              type="button"
            >
              {t('cancel')}
            </button>
            <button
              className={css.primaryButton}
              disabled={!canSubmit}
              type="submit"
            >
              {submitting ? t('saving') : t(isEdit ? 'save' : 'create')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
