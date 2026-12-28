/** Choose a destination workspace and name for a copy of an asset. */
import { useCallback, useState, type ChangeEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ProjectId } from '@hua/ids'
import type { AssetView } from '@hua/story-assets/types'
import { Field, FormDialog, Select, TextInput, type ChoiceOption } from '@hua/ui-kit/client'
import { useCopyStoryAssetMutation, type StoryAssetsActions } from './queries.ts'
import { mapAssetErrorKey } from './ref-preview.ts'

/** Props for {@link CopyAssetDialog}. */
export interface CopyAssetDialogProps {
  /** Available workspaces excluding the source. */
  readonly targets: readonly ChoiceOption<ProjectId>[]
  /** Preferred destination when available. */
  readonly initialTargetId: ProjectId
  /** Source asset. */
  readonly asset: AssetView
  /** Asset operations for the current board. */
  readonly actions: StoryAssetsActions
  /** Localized message lookup. */
  readonly t: PropsLocale<'huaAssets'>['t']
  /** Report the saved name and destination after a successful copy. */
  readonly onCopied: (name: string, workspace: string) => void
  /** Cancel and close the dialog. */
  readonly onClose: () => void
}

/**
 * Confirm the copy and let the user rename it when the workspace already has that name.
 * @param props - Source asset, workspaces, actions, and callbacks.
 * @returns The copy dialog.
 */
export function CopyAssetDialog({ asset, targets, initialTargetId, actions, t, onCopied, onClose }: CopyAssetDialogProps) {
  const { mutate, isPending: copying, variables, error, reset } = useCopyStoryAssetMutation(actions)
  const [name, setName] = useState(asset.name)
  const [targetId, setTargetId] = useState(initialTargetId)
  const target = targets.find(item => item.value === targetId)
  const change = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setName(event.currentTarget.value)
    reset()
  }, [reset])
  const choose = useCallback((id: ProjectId): void => {
    setTargetId(id)
    reset()
  }, [reset])
  const trimmed = name.trim()
  const submit = useCallback((): void => {
    if (!target || !trimmed || copying) return
    mutate({ id: asset.id, scope: { kind: 'project', id: target.value }, name: trimmed }, {
      onSuccess: saved => { onCopied(saved.name, target.label) },
    })
  }, [asset.id, copying, mutate, onCopied, target, trimmed])
  let message: string | undefined
  if (error && target && variables.scope.id === target.value && variables.name === trimmed) {
    const key = mapAssetErrorKey(error)
    message = key === 'errorConflict' ? t('copyConflict', { workspace: target.label, name: trimmed }) : t(key)
  }
  return (
    <FormDialog
      busy={copying}
      dirty={name !== asset.name}
      error={message}
      onClose={onClose}
      onSubmit={submit}
      submitDisabled={!target || !trimmed}
      submitLabel={t('copy')}
      t={t}
      testId="hua-assets-copy-dialog"
      title={t('copyTitle')}
    >
      <Field label={t('copyTarget')}>
        <Select disabled={copying} onChange={choose} options={targets} placeholder={t('copyTarget')} value={targetId} />
      </Field>
      <Field hint={t('copyHint')} label={t('fieldName')}>
        <TextInput data-modal-autofocus="" disabled={copying} onChange={change} value={name} />
      </Field>
    </FormDialog>
  )
}
