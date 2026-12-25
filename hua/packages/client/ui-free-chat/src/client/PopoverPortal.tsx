/** Portal-mounted floating popover anchored to a composer toolbar trigger. */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import styles from './free-chat.module.css'

/** Props for {@link PopoverPortal}. */
export interface PopoverPortalProps {
  readonly open: boolean
  readonly anchorRef: RefObject<HTMLElement | null>
  readonly ariaLabel: string
  readonly onClose: () => void
  readonly children: ReactNode
}

interface Position {
  readonly left: number
  readonly bottom: number
}

const POPOVER_WIDTH = 320
const VIEWPORT_MARGIN = 12
const GAP = 8

/**
 * Render floating composer overlays in `document.body` so docked composer containment does not clip them.
 * @param props - Anchor element reference, open state, and dismissal callback.
 * @returns Portal popover when open, otherwise `null`.
 */
export function PopoverPortal({
  open,
  anchorRef,
  ariaLabel,
  onClose,
  children,
}: PopoverPortalProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<Position>({ left: VIEWPORT_MARGIN, bottom: 56 })

  useLayoutEffect(() => {
    if (!open) return
    const update = () => {
      const anchor = anchorRef.current
      if (!anchor) return
      const rect = anchor.getBoundingClientRect()
      const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - POPOVER_WIDTH - VIEWPORT_MARGIN)
      const left = Math.min(Math.max(VIEWPORT_MARGIN, rect.left), maxLeft)
      const bottom = Math.max(VIEWPORT_MARGIN, window.innerHeight - rect.top + GAP)
      setPosition({ left, bottom })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, anchorRef])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
        anchorRef.current?.focus()
      }
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (panelRef.current?.contains(target)) return
      if (anchorRef.current?.contains(target)) return
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open, anchorRef, onClose])

  if (!open || typeof document === 'undefined') return null

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={ariaLabel}
      className={styles.popover}
      style={{ left: `${position.left}px`, bottom: `${position.bottom}px` }}
    >
      {children}
    </div>,
    document.body,
  )
}
