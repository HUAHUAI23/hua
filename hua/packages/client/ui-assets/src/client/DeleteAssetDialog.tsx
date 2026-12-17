/** Confirmation dialog for soft-deleting a story asset. */
import { useEffect, useId } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssetView } from '@hua/story-assets/types'
import { mapAssetErrorKey } from './ref-preview.ts'
import css from './assets.module.css'

type Translate = PropsLocale<'huaAssets'>['t']

/** Props for {@link DeleteAssetDialog}. */
export interface DeleteAssetDialogProps {
  /** Asset scheduled for soft deletion. */
  readonly asset: AssetView
  /** Whether the delete mutation is currently in flight. */
  readonly deleting: boolean
  /** Error returned by the delete attempt, if any. */
  readonly error: unknown
  /** Localized message lookup. */
  readonly t: Translate
  /** Confirm soft deletion. */
  readonly onConfirm: () => void
  /** Cancel and close the dialog. */
  readonly onClose: () => void
}

/**
 * Accessible alert dialog confirming soft-deletion of a story asset.
 * @param props - Target asset, status, and callbacks.
 * @returns Confirmation dialog overlay.
 */
export function DeleteAssetDialog({
  asset,
  deleting,
  error,
  t,
  onConfirm,
  onClose,
}: DeleteAssetDialogProps) {
  const titleId = useId()
  const descId = useId()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !deleting) {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [deleting, onClose])

  return (
    <div
      className={css.backdrop}
      data-testid="hua-assets-delete-backdrop"
      onClick={event => {
        if (event.target === event.currentTarget && !deleting) onClose()
      }}
    >
      <div
        aria-describedby={descId}
        aria-labelledby={titleId}
        aria-modal="true"
        className={css.dialog}
        data-testid="hua-assets-delete-dialog"
        role="alertdialog"
      >
        <div className={css.dialogHeader}>
          <h2 className={css.dialogTitle} id={titleId}>
            {t('deleteTitle')}
          </h2>
          <button
            aria-label={t('closeDialog')}
            className={css.closeButton}
            disabled={deleting}
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </div>

        <p className={css.stateDescription} id={descId}>
          {t('deleteConfirmDescription', { name: asset.name, refKey: asset.refKey })}
        </p>

        {error ? (
          <p className={css.errorText} role="alert">
            {t(mapAssetErrorKey(error))}
          </p>
        ) : null}

        <div className={css.dialogFooter}>
          <button
            className={css.secondaryButton}
            disabled={deleting}
            onClick={onClose}
            type="button"
          >
            {t('cancel')}
          </button>
          <button
            className={css.dangerButton}
            disabled={deleting}
            onClick={onConfirm}
            type="button"
          >
            {deleting ? t('deleting') : t('deleteConfirm')}
          </button>
        </div>
      </div>
    </div>
  )
}
