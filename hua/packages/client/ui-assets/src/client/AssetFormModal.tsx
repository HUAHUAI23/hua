/** Modal dialog for creating or editing a story asset with live stable `@ref` preview. */
import { useCallback, useMemo, useState, type ChangeEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssetInput, AssetType, AssetView } from '@hua/story-assets/types'
import { Button, Field, FormDialog, Notice, RadioCards, TextArea, TextInput, useField } from '@hua/ui-kit/client'
import {
  ASSET_TYPES,
  assetTypeLocaleKey,
  findDuplicateStoryAsset,
  mapAssetErrorKey,
  previewAssetRefKey,
} from './ref-preview.ts'
import css from './assets.module.css'

type Translate = PropsLocale<'huaAssets'>['t']

/** Validity of the target scope locked when the form modal opened. */
export type FormTargetStatus = 'valid' | 'missing' | 'changed' | 'error'

/** Props for {@link AssetFormModal}. */
export interface AssetFormModalProps {
  /** Existing asset when editing, or `null` when creating a new asset. */
  readonly asset: AssetView | null
  /** Live assets in the locked target scope used to block silent duplicate-name overwrites. */
  readonly existingAssets: readonly AssetView[]
  /** Existing `refKey` values (including soft-deleted tombstones) in the locked target scope for accurate collision previews. */
  readonly takenRefKeys: ReadonlySet<string>
  /** Query readiness of the locked target scope's assets and reserved ref keys for create mode. */
  readonly scopeDataState?: 'ready' | 'loading' | 'error'
  /** Validity of the locked target scope after background canvas-list refreshes. */
  readonly targetStatus?: FormTargetStatus
  /** Retry callback when scope data failed to load while the modal is open. */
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
 * @returns The form dialog.
 */
export function AssetFormModal({
  asset,
  existingAssets,
  takenRefKeys,
  scopeDataState = 'ready',
  targetStatus = 'valid',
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
  const [nameMissing, setNameMissing] = useState(false)

  const targetBlocked = targetStatus !== 'valid'
  const effectiveScopeState = isEdit ? 'ready' : scopeDataState
  const createBlockedByScope = !isEdit && effectiveScopeState !== 'ready'
  const blocked = targetBlocked || createBlockedByScope

  const duplicateAsset = useMemo(
    () => (blocked ? undefined : findDuplicateStoryAsset(existingAssets, type, name, asset?.id)),
    [asset?.id, blocked, existingAssets, name, type],
  )

  const previewRef = useMemo(() => {
    if (isEdit) return asset.refKey
    if (blocked || duplicateAsset) return null
    return previewAssetRefKey(type, name, takenRefKeys)
  }, [asset, blocked, duplicateAsset, isEdit, name, takenRefKeys, type])

  const trimmedName = name.trim()
  const dirty = name !== (asset?.name ?? '') || description !== (asset?.description ?? '')

  const handleSubmit = useCallback((): void => {
    if (blocked || duplicateAsset) return
    if (!trimmedName) {
      setNameMissing(true)
      return
    }
    const trimmedDescription = description.trim()
    onSubmit({
      ...(isEdit ? { id: asset.id } : { createOnly: true }),
      type,
      name: trimmedName,
      description: trimmedDescription.length > 0 ? trimmedDescription : null,
    })
  }, [asset, blocked, description, duplicateAsset, isEdit, onSubmit, trimmedName, type])

  const handleName = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setName(event.currentTarget.value)
    setNameMissing(false)
  }, [])

  const handleDescription = useCallback((event: ChangeEvent<HTMLTextAreaElement>): void => {
    setDescription(event.currentTarget.value)
  }, [])

  const editExisting = useCallback((): void => {
    if (duplicateAsset) onEditExisting?.(duplicateAsset)
  }, [duplicateAsset, onEditExisting])

  const duplicateMessage = duplicateAsset && t('duplicateNameConflict', {
    type: t(assetTypeLocaleKey(duplicateAsset.type)),
    name: duplicateAsset.name,
    refKey: duplicateAsset.refKey,
  })

  return (
    <FormDialog
      busy={submitting}
      dirty={dirty}
      error={error ? t(mapAssetErrorKey(error)) : undefined}
      onClose={onClose}
      onSubmit={handleSubmit}
      submitDisabled={blocked || duplicateAsset !== undefined}
      submitLabel={t(isEdit ? 'save' : 'create')}
      t={t}
      testId="hua-assets-form-dialog"
      title={t(isEdit ? 'editTitle' : 'createTitle')}
    >
      {targetStatus === 'missing' || targetStatus === 'changed' ? (
        <Notice
          action={<Button disabled={submitting} onClick={onClose}>{t('reselectScope')}</Button>}
          testId="hua-assets-form-target-invalid"
          tone="error"
        >
          {t(targetStatus === 'missing' ? 'targetScopeMissing' : 'targetScopeChanged')}
        </Notice>
      ) : targetStatus === 'error' || effectiveScopeState === 'error' ? (
        <Notice
          action={onRetryScopeData ? <Button disabled={submitting} onClick={onRetryScopeData}>{t('retry')}</Button> : undefined}
          testId="hua-assets-form-scope-error"
          tone="error"
        >
          {t(targetStatus === 'error' ? 'scopeError' : 'scopeDataError')}
        </Notice>
      ) : effectiveScopeState === 'loading' ? (
        <Notice testId="hua-assets-form-scope-loading">{t('scopeDataLoading')}</Notice>
      ) : null}

      <Field hint={isEdit ? t('fieldTypeLocked') : undefined} label={t('fieldType')}>
        <RadioCards
          disabled={submitting || isEdit}
          layout="row"
          onChange={setType}
          options={ASSET_TYPES.map(value => ({ value, label: t(assetTypeLocaleKey(value)) }))}
          value={type}
        />
      </Field>

      <Field
        error={nameMissing ? t('nameRequired') : duplicateMessage}
        errorAction={!nameMissing && duplicateAsset && !isEdit && onEditExisting ? (
          <Button disabled={submitting} onClick={editExisting}>{t('editExistingAsset')}</Button>
        ) : undefined}
        label={t('fieldName')}
      >
        <TextInput
          data-modal-autofocus=""
          disabled={submitting}
          onChange={handleName}
          placeholder={t('fieldNamePlaceholder')}
          value={name}
        />
      </Field>

      <Field hint={t(isEdit ? 'fieldRefHintEdit' : 'fieldRefHintCreate')} label={t('fieldRef')}>
        <RefPreview placeholder={t('fieldRefPlaceholder')} refKey={previewRef} />
      </Field>

      <Field label={t('fieldDescription')}>
        <TextArea
          disabled={submitting}
          onChange={handleDescription}
          placeholder={t('fieldDescriptionPlaceholder')}
          value={description}
        />
      </Field>
    </FormDialog>
  )
}

function RefPreview({ refKey, placeholder }: { readonly refKey: string | null; readonly placeholder: string }) {
  const field = useField()
  return (
    <output aria-describedby={field?.describedBy} className={css.refPreviewBox} data-testid="hua-assets-ref-preview" id={field?.controlId}>
      {refKey
        ? <code className={css.refPreviewValue}>@{refKey}</code>
        : <span className={css.refPreviewPlaceholder}>{placeholder}</span>}
    </output>
  )
}
