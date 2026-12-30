/** Portal-mounted floating popover anchored to a trigger. */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import styles from './kit.module.css'

/** Props for {@link PopoverPortal}. */
export interface PopoverPortalProps {
  readonly open: boolean
  readonly anchorRef: RefObject<HTMLElement | null>
  readonly ariaLabel: string
  readonly onClose: () => void
  /** `lg` fits lists with thumbnails and row actions. */
  readonly size?: 'md' | 'lg'
  readonly children: ReactNode
}

interface Position {
  readonly left: number
  readonly top?: number
  readonly bottom?: number
  readonly maxHeight: number
}

const VIEWPORT_MARGIN = 12
const GAP = 8

/**
 * Mount in `document.body` to escape clipping. Scroll within the larger space above or below the trigger.
 * @param props - Anchor element reference, open state, and dismissal callback.
 * @returns Portal popover when open, otherwise `null`.
 */
export function PopoverPortal({
  open,
  anchorRef,
  ariaLabel,
  onClose,
  size = 'md',
  children,
}: PopoverPortalProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<Position>({ left: VIEWPORT_MARGIN, maxHeight: 0 })

  useLayoutEffect(() => {
    if (!open) return
    const panel = panelRef.current
    const anchor = anchorRef.current
    if (!panel || !anchor) return
    const update = () => {
      const rect = anchor.getBoundingClientRect()
      const maxLeft = window.innerWidth - panel.offsetWidth - VIEWPORT_MARGIN
      const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, maxLeft))
      const above = rect.top - GAP - VIEWPORT_MARGIN
      const below = window.innerHeight - rect.bottom - GAP - VIEWPORT_MARGIN
      setPosition(above >= below
        ? { left, bottom: window.innerHeight - rect.top + GAP, maxHeight: above }
        : { left, top: rect.bottom + GAP, maxHeight: below })
    }
    update()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(anchor)
    observer?.observe(panel)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      observer?.disconnect()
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
      data-hua-popover=""
      data-size={size}
      style={position}
    >
      {children}
    </div>,
    document.body,
  )
}
