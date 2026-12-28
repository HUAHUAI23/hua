/** Name confirmation for copying an asset into the current workspace. */
import { useCallback, useState, type ChangeEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AssetView } from '@hua/story-assets/types'
import { Field, FormDialog, TextInput } from '@hua/ui-kit/client'
import { mapAssetErrorKey } from './ref-preview.ts'

/** Props for {@link CopyAssetDialog}. */
export interface CopyAssetDialogProps {
  /** Asset in another workspace. */
  readonly asset: AssetView
  /** Whether the copy is in flight. */
  readonly copying: boolean
  /** Error returned by the copy attempt, if any. */
  readonly error: unknown
  /** Localized message lookup. */
  readonly t: PropsLocale<'huaAssets'>['t']
  /** Copy under the given name. */
  readonly onConfirm: (name: string) => void
  /** Cancel and close the dialog. */
  readonly onClose: () => void
}

/**
 * Confirm the copy and let the user rename it when the workspace already has that name.
 * @param props - Source asset, status, and callbacks.
 * @returns The copy dialog.
 */
export function CopyAssetDialog({ asset, copying, error, t, onConfirm, onClose }: CopyAssetDialogProps) {
  const [name, setName] = useState(asset.name)
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setName(event.currentTarget.value) }, [])
  const trimmed = name.trim()
  const submit = useCallback((): void => { onConfirm(trimmed) }, [onConfirm, trimmed])
  return (
    <FormDialog
      busy={copying}
      dirty={name !== asset.name}
      error={error ? t(mapAssetErrorKey(error)) : undefined}
      onClose={onClose}
      onSubmit={submit}
      submitDisabled={!trimmed}
      submitLabel={t('copy')}
      t={t}
      testId="hua-assets-copy-dialog"
      title={t('copyTitle')}
    >
      <Field hint={t('copyHint')} label={t('fieldName')}>
        <TextInput data-modal-autofocus="" disabled={copying} onChange={change} value={name} />
      </Field>
    </FormDialog>
  )
}
