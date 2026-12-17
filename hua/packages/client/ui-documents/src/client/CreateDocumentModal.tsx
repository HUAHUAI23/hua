/** Modal dialog for creating a new script, storyboard, or text document. */
import { useState, type SyntheticEvent } from 'react'
import type { DocumentKind } from '@hua/documents/types'
import type { TranslateFn } from './ConflictDialog.tsx'
import styles from './documents.module.css'

/** Payload emitted when the user submits the create-document form. */
export interface CreateDocumentFormValues {
  readonly kind: DocumentKind
  readonly title: string
  readonly content: string
}

/** Props for `CreateDocumentModal`. */
export interface CreateDocumentModalProps {
  readonly defaultKind: DocumentKind
  readonly isSubmitting: boolean
  readonly errorMessage?: string | undefined
  readonly t: TranslateFn
  readonly onCancel: () => void
  readonly onSubmit: (values: CreateDocumentFormValues) => void
}

/**
 * Modal form to create a script, storyboard, or text document.
 * @param props - Default kind, submission state, translator, and callbacks.
 * @returns Rendered modal dialog.
 */
export function CreateDocumentModal({
  defaultKind,
  isSubmitting,
  errorMessage,
  t,
  onCancel,
  onSubmit,
}: CreateDocumentModalProps) {
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<DocumentKind>(defaultKind)
  const [content, setContent] = useState('')
  const [validationError, setValidationError] = useState<string | undefined>()

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = title.trim()
    if (!trimmed) {
      setValidationError(t('createTitleRequired'))
      return
    }
    setValidationError(undefined)
    onSubmit({ kind, title: trimmed, content })
  }

  return (
    <div className={styles.modalBackdrop} role="presentation">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="hua-doc-create-title"
        className={styles.modalDialog}
        onSubmit={handleSubmit}
        data-testid="create-document-modal"
      >
        <div className={styles.modalHeader}>
          <h3 id="hua-doc-create-title" className={styles.modalTitle}>
            {t('createModalTitle')}
          </h3>
        </div>

        <div className={styles.modalBody}>
          {validationError ?? errorMessage ? (
            <p role="alert" className={styles.formError}>
              {validationError ?? errorMessage}
            </p>
          ) : null}

          <label className={styles.formField}>
            <span className={styles.formLabel}>{t('createTitleLabel')}</span>
            <input
              type="text"
              className={styles.formInput}
              value={title}
              placeholder={t('createTitlePlaceholder')}
              onChange={event => {
                setTitle(event.target.value)
                if (validationError) setValidationError(undefined)
              }}
              autoFocus
            />
          </label>

          <label className={styles.formField}>
            <span className={styles.formLabel}>{t('createKindLabel')}</span>
            <select
              className={styles.formInput}
              value={kind}
              onChange={event => { setKind(event.target.value as DocumentKind) }}
            >
              <option value="script">{t('kindScript')}</option>
              <option value="storyboard">{t('kindStoryboard')}</option>
              <option value="text">{t('kindText')}</option>
            </select>
          </label>

          <label className={styles.formField}>
            <span className={styles.formLabel}>{t('createContentLabel')}</span>
            <textarea
              className={styles.formTextarea}
              value={content}
              placeholder={t('createContentPlaceholder')}
              onChange={event => { setContent(event.target.value) }}
            />
          </label>
        </div>

        <div className={styles.modalFooter}>
          <button
            type="button"
            className={styles.secondaryButton}
            disabled={isSubmitting}
            onClick={onCancel}
          >
            {t('cancel')}
          </button>
          <button
            type="submit"
            className={styles.primaryButton}
            disabled={isSubmitting}
          >
            {isSubmitting ? t('creatingSubmit') : t('createSubmit')}
          </button>
        </div>
      </form>
    </div>
  )
}
