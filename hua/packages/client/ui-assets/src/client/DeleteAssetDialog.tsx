/** Confirmation dialog for soft-deleting a story asset. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssetView } from '@hua/story-assets/types'
import { ConfirmDeleteDialog } from '@hua/ui-kit/client'
import { mapAssetErrorKey } from './ref-preview.ts'

type Translate = PropsLocale<'huaAssets'>['t']

/** Props for {@link DeleteAssetDialog}. */
export interface DeleteAssetDialogProps {
  /** Asset scheduled for soft deletion. */
  readonly asset: AssetView
  readonly label?: string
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
 * Confirm deleting a story asset.
 * @param props - Target asset, status, and callbacks.
 * @returns The confirmation dialog.
 */
export function DeleteAssetDialog({ asset, label, deleting, error, t, onConfirm, onClose }: DeleteAssetDialogProps) {
  return (
    <ConfirmDeleteDialog
      busy={deleting}
      confirmLabel={t('deleteConfirm')}
      description={t('deleteConfirmDescription', { name: asset.name, refKey: label ?? asset.name })}
      error={error ? t(mapAssetErrorKey(error)) : undefined}
      onClose={onClose}
      onConfirm={onConfirm}
      t={t}
      testId="hua-assets-delete-dialog"
      title={t('deleteTitle')}
    />
  )
}
