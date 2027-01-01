/** Dialog frame: title and description, scrolling content, and an action row that stays visible. */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode, SubmitEvent } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, CloseButton } from './Button.tsx'
import type { KitTranslate } from './copy.ts'
import css from './kit.module.css'

/** Focusable controls with an error; an invalid radio group is represented by its Tab stop. */
const INVALID_CONTROL = '[aria-invalid="true"]:not(:disabled, [role="radiogroup"]), [role="radiogroup"][aria-invalid="true"] [tabindex="0"]:not(:disabled)'

/** Props for {@link Dialog}. */
export interface DialogProps {
  /** Dialog heading, also its accessible name. */
  readonly title: string
  /** Editable heading in place of the title. The title remains the accessible name. */
  readonly heading?: ReactNode
  /** Optional sentence under the heading. */
  readonly description?: string | undefined
  /** Defaults to 640px for forms, 960px for content, or 440px for a confirmation without a body. Reserve `compose` for the video editor. */
  readonly size?: 'sm' | 'md' | 'lg' | 'compose'
  /** Whether an action is running; every way to close the dialog is then ignored. */
  readonly busy?: boolean
  /** Whether closing would lose input; the mask, Escape, and the close button then ask first. */
  readonly dirty?: boolean
  /** Fixed content between the heading and the scrolling area, such as a step indicator. */
  readonly banner?: ReactNode
  /** Full-height references alongside the header, body and footer. Stacks below them in narrow windows. */
  readonly sidebar?: ReactNode
  /** Action row contents, aligned to the end. */
  readonly footer?: ReactNode
  /** Scrolling content. Mark the initial-focus control with `data-modal-autofocus`, never React `autoFocus`. */
  readonly children?: ReactNode
  /** `data-testid` of the dialog content. */
  readonly testId?: string | undefined
  /** Translator covering the kit entries. */
  readonly t: KitTranslate
  /** Makes the content a form. After a submit, the first invalid field receives focus. */
  readonly onSubmit?: (() => void) | undefined
  /** Close the dialog; called only when closing is allowed. */
  readonly onClose: () => void
}

/**
 * Render an open dialog. Mount it to open and unmount it to close; focus then returns to the control that opened it.
 * @param props - Copy, state, content, and callbacks.
 * @returns The dialog, portaled to the document body.
 */
export function Dialog({
  title, heading, description, size, busy = false, dirty = false, banner, sidebar, footer, children, testId, t, onSubmit, onClose,
}: DialogProps) {
  const width = size ?? (onSubmit ? 'md' : children == null ? 'sm' : 'lg')
  const panel = useRef<HTMLElement | null>(null)
  const setPanel = useCallback((element: HTMLElement | null): void => { panel.current = element }, [])
  const resume = useRef<HTMLElement | null>(null)
  const focusInvalid = useRef(false)
  const [confirming, setConfirming] = useState(false)
  const [, setAttempt] = useState(0)
  const titleId = useId()
  const descriptionId = useId()

  // Modal owns the dialog element but takes no description id.
  useLayoutEffect(() => {
    const dialog = panel.current?.closest('[role="dialog"]')
    if (description) dialog?.setAttribute('aria-describedby', descriptionId)
    else dialog?.removeAttribute('aria-describedby')
  }, [description, descriptionId])

  // Errors may arrive in the render after a submit or once a request settles, so every render checks.
  useLayoutEffect(() => {
    if (!focusInvalid.current || busy) return
    const field = panel.current?.querySelector<HTMLElement>(INVALID_CONTROL)
    if (!field) return
    focusInvalid.current = false
    field.focus()
  })

  useEffect(() => {
    if (confirming) panel.current?.querySelector<HTMLElement>('[data-kit-keep]')?.focus()
  }, [confirming])

  const keepEditing = useCallback((): void => {
    setConfirming(false)
    if (resume.current?.isConnected) resume.current.focus()
  }, [])

  const requestClose = useCallback((): void => {
    if (busy) return
    if (confirming) {
      keepEditing()
      return
    }
    if (!dirty) {
      onClose()
      return
    }
    resume.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setConfirming(true)
  }, [busy, confirming, dirty, keepEditing, onClose])

  const handleInput = (): void => {
    focusInvalid.current = false
    // Typing answers the discard question: editing continues.
    setConfirming(false)
  }

  const submit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault()
    // React bubbles a portaled dialog's submit into the form that rendered it.
    event.stopPropagation()
    if (busy || confirming) return
    focusInvalid.current = true
    // A repeated submit can leave the owner's errors unchanged; this render still moves focus.
    setAttempt(value => value + 1)
    onSubmit?.()
  }

  const main = (
    <>
      <div className={css.header}>
        {heading ?? <h2 className={css.title} id={titleId}>{title}</h2>}
        {description ? <p className={css.description} id={descriptionId}>{description}</p> : null}
      </div>
      {banner}
      <div className={css.body} onInputCapture={handleInput}>{children}</div>
      {confirming ? (
        <div className={css.footer}>
          <p className={css.discardQuestion} role="alert">{t('kitDiscardQuestion')}</p>
          <Button onClick={onClose} variant="danger">{t('kitDiscardConfirm')}</Button>
          <Button data-kit-keep="" onClick={keepEditing} variant="primary">{t('kitDiscardKeep')}</Button>
        </div>
      ) : footer ? <div className={css.footer}>{footer}</div> : null}
    </>
  )
  const content = (
    <>
      {sidebar ? <div className={css.columns}>
        <div className={css.main}>{main}</div>
        <div className={css.sidebar}>{sidebar}</div>
      </div> : main}
      <CloseButton label={t('kitClose')} className={css.close} disabled={busy} onClick={requestClose} />
    </>
  )

  return (
    <Modal className={`${css.dialog} ${css[width]}`} headless onClose={requestClose} open title={title}>
      {onSubmit
        ? <form aria-busy={busy} className={css.panel} data-testid={testId} noValidate onKeyDown={keepTabInside} onSubmit={submit} ref={setPanel}>{content}</form>
        : <div aria-busy={busy} className={css.panel} data-testid={testId} onKeyDown={keepTabInside} ref={setPanel}>{content}</div>}
    </Modal>
  )
}

/**
 * Wrap Tab between the first and last controls the browser actually stops at. Modal's own trap counts
 * `tabindex="-1"` options of a radio group, which would let Tab leave the dialog.
 */
function keepTabInside(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
  const panel = event.currentTarget
  const active = document.activeElement
  // A portaled menu handles its own Tab.
  if (!panel.contains(active)) return
  const stops = [...panel.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href], [tabindex]')]
    .filter(item => item.tabIndex >= 0 && !item.matches(':disabled') && !item.closest('[hidden], [inert]'))
  const first = stops[0]
  const last = stops.at(-1)
  if (active !== (event.shiftKey ? first : last)) return
  event.preventDefault()
  ;(event.shiftKey ? last : first)?.focus()
}
