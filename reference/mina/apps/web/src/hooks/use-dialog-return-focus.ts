import { useRef } from 'react'

/** Dialogs opened without a DialogTrigger still return keyboard focus. */
export function useDialogReturnFocus(returnFocus?: (() => void) | undefined) {
  const origin = useRef(typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null)
  return (event: Event) => {
    event.preventDefault()
    if (returnFocus) returnFocus()
    else if (origin.current?.isConnected) origin.current.focus({ preventScroll: true })
  }
}
