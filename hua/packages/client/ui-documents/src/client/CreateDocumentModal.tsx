/** Modal dialog for creating a new script, storyboard, or text document. */
import { useCallback, useState, type ChangeEvent } from 'react'
import type { DocumentKind } from '@hua/documents/types'
import { Field, FormDialog, Select, TextArea, TextInput } from '@hua/ui-kit/client'
import type { TranslateFn } from './ConflictDialog.tsx'

/** Payload emitted when the user submits the create-document form. */
export interface CreateDocumentFormValues {
  readonly kind: DocumentKind
  readonly title: string
  readonly content: string
}

/** Props for `CreateDocumentModal`. */
export interface CreateDocumentModalProps {
  readonly defaultKind: DocumentKind
  readonly allowStoryboard?: boolean
  readonly isSubmitting: boolean
  readonly errorMessage?: string | undefined
  readonly t: TranslateFn
  readonly onCancel: () => void
  readonly onSubmit: (values: CreateDocumentFormValues) => void
}

/**
 * Modal form to create a script, storyboard, or text document.
 * @param props - Default kind, submission state, translator, and callbacks.
 * @returns The form dialog.
 */
export function CreateDocumentModal({
  defaultKind,
  allowStoryboard = true,
  isSubmitting,
  errorMessage,
  t,
  onCancel,
  onSubmit,
}: CreateDocumentModalProps) {
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<DocumentKind>(defaultKind)
  const [content, setContent] = useState('')
  const [titleMissing, setTitleMissing] = useState(false)

  const handleSubmit = useCallback((): void => {
    const trimmed = title.trim()
    if (!trimmed) {
      setTitleMissing(true)
      return
    }
    onSubmit({ kind, title: trimmed, content })
  }, [content, kind, onSubmit, title])

  const handleTitle = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    setTitle(event.target.value)
    setTitleMissing(false)
  }, [])

  const handleContent = useCallback((event: ChangeEvent<HTMLTextAreaElement>): void => {
    setContent(event.target.value)
  }, [])

  return (
    <FormDialog
      busy={isSubmitting}
      dirty={title !== '' || content !== ''}
      error={errorMessage}
      onClose={onCancel}
      onSubmit={handleSubmit}
      submitLabel={t('createSubmit')}
      t={t}
      testId="create-document-modal"
      title={t('createModalTitle')}
    >
      <Field error={titleMissing ? t('createTitleRequired') : undefined} label={t('createTitleLabel')}>
        <TextInput
          data-modal-autofocus=""
          disabled={isSubmitting}
          onChange={handleTitle}
          placeholder={t('createTitlePlaceholder')}
          value={title}
        />
      </Field>
      <Field label={t('createKindLabel')}>
        <Select
          disabled={isSubmitting}
          onChange={setKind}
          options={[
            { value: 'script', label: t('kindScript') },
            ...allowStoryboard ? [{ value: 'storyboard' as const, label: t('kindStoryboard') }] : [],
            { value: 'text', label: t('kindText') },
          ]}
          value={kind}
        />
      </Field>
      <Field label={t('createContentLabel')}>
        <TextArea
          disabled={isSubmitting}
          onChange={handleContent}
          placeholder={t('createContentPlaceholder')}
          rows={6}
          value={content}
        />
      </Field>
    </FormDialog>
  )
}
