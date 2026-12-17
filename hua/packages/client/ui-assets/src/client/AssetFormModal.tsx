/** Modal dialog for creating or editing a story asset with live stable `@ref` preview. */
import { useEffect, useId, useMemo, useState, type SubmitEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssetInput, AssetType, AssetView } from '@hua/story-assets/types'
import {
  ASSET_TYPES,
  assetTypeLocaleKey,
  findDuplicateStoryAsset,
  mapAssetErrorKey,
  previewAssetRefKey,
} from './ref-preview.ts'
import css from './assets.module.css'

type Translate = PropsLocale<'huaAssets'>['t']

/** Props for {@link AssetFormModal}. */
export interface AssetFormModalProps {
  /** Existing asset when editing, or `null` when creating a new asset. */
  readonly asset: AssetView | null
  /** Live assets in the active scope used to block silent duplicate-name overwrites. */
  readonly existingAssets: readonly AssetView[]
  /** Existing `refKey` values (including soft-deleted tombstones) in the active scope for accurate collision previews. */
  readonly takenRefKeys: ReadonlySet<string>
  /** Query readiness of the active scope's assets and reserved ref keys for create mode. */
  readonly scopeDataState?: 'ready' | 'loading' | 'error'
  /** Retry callback when scope data failed to load while the create modal is open. */
  readonly onRetryScopeData?: () => void
  /** Whether the save mutation is currently in flight. */
  readonly submitting: boolean
  /** Error returned by the most recent save attempt, if any. */
  readonly error: unknown
  /** Localized message lookup. */
  readonly t: Translate
  /** Submit validated create/edit fields. */
  readonly onSubmit: (input: AssetInput) => void
  /** Switch from create mode to editing the colliding existing asset. */
  readonly onEditExisting?: (existing: AssetView) => void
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
  existingAssets,
  takenRefKeys,
  scopeDataState = 'ready',
  onRetryScopeData,
  submitting,
  error,
  t,
  onSubmit,
  onEditExisting,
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

  const effectiveScopeState = isEdit ? 'ready' : scopeDataState
  const createBlockedByScope = !isEdit && effectiveScopeState !== 'ready'

  const duplicateAsset = useMemo(
    () => (createBlockedByScope ? undefined : findDuplicateStoryAsset(existingAssets, type, name, asset?.id)),
    [asset?.id, createBlockedByScope, existingAssets, name, type],
  )

  const previewRef = useMemo(() => {
    if (isEdit) return asset.refKey
    if (createBlockedByScope || duplicateAsset) return null
    return previewAssetRefKey(type, name, takenRefKeys)
  }, [asset, createBlockedByScope, duplicateAsset, isEdit, name, takenRefKeys, type])

  const trimmedName = name.trim()
  const canSubmit = trimmedName.length > 0 && !createBlockedByScope && duplicateAsset === undefined && !submitting

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!canSubmit) return
    const trimmedDescription = description.trim()
    const input: AssetInput = {
      ...(isEdit ? { id: asset.id } : { createOnly: true }),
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
          {effectiveScopeState === 'error' ? (
            <div className={css.conflictBox} data-testid="hua-assets-form-scope-error" role="alert">
              <p className={css.conflictText}>{t('scopeDataError')}</p>
              {onRetryScopeData ? (
                <button
                  className={css.secondaryButton}
                  disabled={submitting}
                  onClick={onRetryScopeData}
                  type="button"
                >
                  {t('retry')}
                </button>
              ) : null}
            </div>
          ) : effectiveScopeState === 'loading' ? (
            <p className={css.fieldHint} data-testid="hua-assets-form-scope-loading" role="status">
              {t('scopeDataLoading')}
            </p>
          ) : null}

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
            {duplicateAsset ? (
              <div className={css.conflictBox} data-testid="hua-assets-duplicate-conflict" role="alert">
                <p className={css.conflictText}>
                  {t('duplicateNameConflict', {
                    type: t(assetTypeLocaleKey(duplicateAsset.type)),
                    name: duplicateAsset.name,
                    refKey: duplicateAsset.refKey,
                  })}
                </p>
                {!isEdit && onEditExisting ? (
                  <button
                    className={css.secondaryButton}
                    disabled={submitting}
                    onClick={() => { onEditExisting(duplicateAsset) }}
                    type="button"
                  >
                    {t('editExistingAsset')}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className={css.field}>
            <span className={css.fieldLabel}>
              {t(isEdit ? 'fieldRefStable' : 'fieldRefPreview')}
            </span>
            <div className={css.refPreviewBox} data-testid="hua-assets-ref-preview">
              {previewRef ? (
                <code className={css.refPreviewValue}>@{previewRef}</code>
              ) : (
                <span className={css.refPreviewPlaceholder}>
                  {t(
                    effectiveScopeState === 'loading'
                      ? 'scopeDataLoading'
                      : effectiveScopeState === 'error'
                        ? 'scopeDataError'
                        : 'fieldRefPlaceholder',
                  )}
                </span>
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
