import { useEffect, useRef } from 'react'

/** Let an open dialog, menu or selection assistant consume Escape first. */
export function useExpandedEscape(expanded: boolean, collapse: () => void) {
  const collapseRef = useRef(collapse)
  collapseRef.current = collapse
  useEffect(() => {
    if (!expanded) return
    const handle = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [data-radix-popper-content-wrapper]')) return
      event.preventDefault()
      collapseRef.current()
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [expanded])
}
