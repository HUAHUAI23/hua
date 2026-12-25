/** Form dialog with a cancel and submit row, and the confirmation dialog for deletions. */
import type { ReactNode } from 'react'
import { Button } from './Button.tsx'
import { Dialog, type DialogProps } from './Dialog.tsx'
import { Notice } from './Notice.tsx'

/** Props for {@link FormDialog}. */
export interface FormDialogProps extends Omit<DialogProps, 'footer' | 'onSubmit'> {
  /** Submit button text. Keep it unchanged while busy; the button shows a spinner. */
  readonly submitLabel: string
  /** Blocks submitting for a reason no field can show, such as data that is still loading. */
  readonly submitDisabled?: boolean
  /** Failure that belongs to no single field, shown after the fields. */
  readonly error?: string | undefined
  /** Replaces the cancel button, for example with a back button. */
  readonly secondary?: ReactNode
  /** Validate and save. Report field problems through `Field`'s `error`. */
  readonly onSubmit: () => void
}

/**
 * Render a form dialog. The cancel button closes without asking.
 * @param props - Dialog props, submit state, and callbacks.
 * @returns The dialog.
 */
export function FormDialog({ submitLabel, submitDisabled = false, error, secondary, children, ...dialog }: FormDialogProps) {
  return (
    <Dialog
      {...dialog}
      footer={(
        <>
          {secondary ?? <Button disabled={dialog.busy} onClick={dialog.onClose}>{dialog.t('kitCancel')}</Button>}
          <Button busy={dialog.busy === true} disabled={submitDisabled} type="submit" variant="primary">{submitLabel}</Button>
        </>
      )}
    >
      {children}
      {error ? <Notice tone="error">{error}</Notice> : null}
    </Dialog>
  )
}

/** Props for {@link ConfirmDeleteDialog}. */
export interface ConfirmDeleteDialogProps extends Pick<DialogProps, 'title' | 'busy' | 't' | 'testId' | 'onClose'> {
  /** What is deleted and what goes with it. */
  readonly description: string
  /** Delete button text. */
  readonly confirmLabel: string
  /** Failure of the last attempt. */
  readonly error?: string | undefined
  /** Delete. */
  readonly onConfirm: () => void
}

/**
 * Ask before deleting. The cancel button has the initial focus, so Enter does not delete by accident.
 * @param props - Copy, progress state, and callbacks.
 * @returns The confirmation dialog.
 */
export function ConfirmDeleteDialog({ confirmLabel, error, onConfirm, ...dialog }: ConfirmDeleteDialogProps) {
  return (
    <Dialog
      {...dialog}
      footer={(
        <>
          <Button data-modal-autofocus="" disabled={dialog.busy} onClick={dialog.onClose}>{dialog.t('kitCancel')}</Button>
          <Button busy={dialog.busy === true} onClick={onConfirm} variant="danger">{confirmLabel}</Button>
        </>
      )}
      size="sm"
    >
      {error ? <Notice tone="error">{error}</Notice> : null}
    </Dialog>
  )
}
