/**
 * The Mina assistant on every signed-in page: a small tab on a screen edge that can be dragged
 * along either side or hidden. Pointing at it opens the card; once the person engages (types,
 * clicks inside, or opened it with a click) the card stays until closed.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useMatches } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { HelpCircle } from 'lucide-react'
import { toast } from 'sonner'

import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import type { HelpLocale } from '@mina/contracts/modules/product-help'
import { ApiClientError } from '../../../lib/http'
import { helpAreaOf } from '../domain/help-area'
import { readPlacement, snap, writePlacement, type LauncherPlacement } from '../domain/launcher-placement'
import { useHelpStore } from '../hooks/help-store'
import { HelpArticleReader } from './HelpArticleReader'
import { HelpCard } from './HelpCard'

const HOVER_OPEN_MS = 300
const HOVER_CLOSE_MS = 400
/** An error seen this recently is offered as what the person may be asking about. */
const RECENT_ERROR_MS = 3 * 60_000
const CARD_WIDTH = 380
const CARD_HEIGHT = 560

const editable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))

export function HelpAssistant() {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const { pathname, routeId } = useMatches({ select: matches => ({ pathname: matches.at(-1)?.pathname ?? '/', routeId: matches.at(-1)?.routeId ?? '' }) })
  const area = helpAreaOf(pathname)
  const open = useHelpStore(state => state.open)
  const setOpen = useHelpStore(state => state.setOpen)
  const [placement, setPlacement] = useState<LauncherPlacement>(readPlacement)
  const [drag, setDrag] = useState<{ x: number; y: number; moved: boolean }>()
  const [engaged, setEngaged] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const cardRef = useRef<HTMLDivElement>(null)
  const lastError = useRef<{ code: string; message: string; at: number }>(undefined)

  const place = (next: LauncherPlacement) => { setPlacement(next); writePlacement(next) }
  const close = () => { setOpen(false); setEngaged(false) }

  // The last request Mina refused, so "what went wrong?" needs no retelling.
  useEffect(() => queryClient.getMutationCache().subscribe(event => {
    if (event.type === 'updated' && event.action.type === 'error' && event.action.error instanceof ApiClientError) {
      lastError.current = { code: event.action.error.code, message: event.action.error.message, at: Date.now() }
    }
  }), [queryClient])
  useEffect(() => {
    if (!open) return
    const recent = lastError.current
    const state = useHelpStore.getState()
    if (recent && Date.now() - recent.at < RECENT_ERROR_MS && !state.error && !state.conversationId) state.setError({ code: recent.code, message: recent.message })
    lastError.current = undefined
  }, [open])

  // Shift+? brings the assistant back (or opens it) from anywhere outside a text field.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Escape closes the card only from inside it; elsewhere it belongs to the page (or the article reader).
      if (event.key === 'Escape' && event.target instanceof Node && cardRef.current?.contains(event.target)) { close(); return }
      if (event.key !== '?' || !event.shiftKey || editable(event.target)) return
      event.preventDefault()
      if (placement.hidden) place({ ...placement, hidden: false })
      setOpen(true); setEngaged(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const hoverOpen = () => { clearTimeout(timer.current); if (!open) timer.current = setTimeout(() => setOpen(true), HOVER_OPEN_MS) }
  const hoverLeave = () => { clearTimeout(timer.current); if (open && !engaged) timer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_MS) }
  useEffect(() => () => clearTimeout(timer.current), [])

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ x: event.clientX, y: event.clientY, moved: false })
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!drag) return
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return
    clearTimeout(timer.current)
    setDrag({ x: event.clientX, y: event.clientY, moved: true })
  }
  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!drag) return
    if (drag.moved) place({ ...placement, ...snap(event.clientX, event.clientY, window.innerWidth, window.innerHeight) })
    else { setOpen(!open || !engaged); setEngaged(true) }
    setDrag(undefined)
  }

  const hide = () => {
    close()
    place({ ...placement, hidden: true })
    toast.info(m.help_hidden_restore())
  }

  if (placement.hidden) return null
  const top = drag?.moved ? drag.y : placement.y * (typeof window === 'undefined' ? 800 : window.innerHeight)
  const left = placement.edge === 'left'
  const cardTop = Math.max(8, Math.min(top - CARD_HEIGHT / 2, (typeof window === 'undefined' ? 800 : window.innerHeight) - CARD_HEIGHT - 8))

  return <>
    <button type="button" aria-label={m.help_title()} aria-expanded={open} title={m.help_title()}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => setDrag(undefined)}
      onPointerEnter={hoverOpen} onPointerLeave={hoverLeave}
      onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpen(!open); setEngaged(true) } }}
      onContextMenu={event => { event.preventDefault(); hide() }}
      style={drag?.moved ? { top, left: drag.x - 16 } : { top }}
      className={cn('fixed z-40 flex h-9 w-7 -translate-y-1/2 touch-none select-none items-center justify-center border border-border bg-surface-container-lowest text-muted-foreground shadow-sm transition-[width,color] hover:w-9 hover:text-foreground',
        drag?.moved ? 'cursor-grabbing rounded-md' : left ? 'left-0 rounded-r-md border-l-0' : 'right-0 rounded-l-md border-r-0',
        open && 'text-foreground')}>
      <HelpCircle aria-hidden="true" className="size-4" />
    </button>
    {/* Pointing inside or typing keeps the card; focus alone does not, so a card opened by pointing still closes when the pointer leaves. */}
    {open ? <div ref={cardRef} onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={hoverLeave}
      onPointerDown={() => setEngaged(true)} onKeyDownCapture={() => setEngaged(true)}
      style={{ top: cardTop, width: CARD_WIDTH, height: CARD_HEIGHT, ...(left ? { left: 44 } : { right: 44 }) }}
      className="fixed z-50 max-h-[calc(100vh-16px)] max-w-[calc(100vw-56px)] overflow-hidden rounded-lg border border-border bg-surface-container-lowest shadow-lg">
      <HelpCard area={area} routeId={routeId} autoFocus={engaged} onClose={close} onHide={hide} />
    </div> : null}
    <HelpArticleReader locale={locale as HelpLocale} />
  </>
}
