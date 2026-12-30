import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasOrigin } from '@hua/canvas/types'
import type { AgentAttribution } from './mirror.ts'
import type { ConversationLocateResult, ConversationLocateTarget } from './sync.ts'
import css from './surface.module.css'

/** Duration in milliseconds for the transient highlight on the latest Agent/Plan change. */
export const AGENT_HIGHLIGHT_DURATION_MS = 2600

/** Check whether a canvas change origin belongs to Agent or Plan execution. */
export function isAgentOrigin(origin: CanvasOrigin | undefined): origin is Extract<CanvasOrigin, { readonly author: 'agent' | 'plan' }> {
  return origin?.author === 'agent' || origin?.author === 'plan'
}

export interface AgentBadgeProps {
  readonly nodeId: string
  readonly attribution: AgentAttribution
  readonly highlighted?: boolean
  readonly t: PropsLocale<'huaFlow'>['t']
  readonly onLocateConversation?: (target: Omit<ConversationLocateTarget, 'canvasId'>) => Promise<ConversationLocateResult> | ConversationLocateResult
}

function summaryKey(attribution: AgentAttribution) {
  if (attribution.author === 'plan') {
    return attribution.action === 'created' ? 'planCreated' : 'planModified'
  }
  return attribution.action === 'created' ? 'agentCreated' : 'agentModified'
}

/** Shared glyph for an in-progress edit and its saved attribution. */
export function AgentIcon() {
  return <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path fill="currentColor" d="M8 1.5l1.65 4.35L14 7.5l-4.35 1.65L8 13.5l-1.65-4.35L2 7.5l4.35-1.65L8 1.5z" />
  </svg>
}

/** Corner badge with hover/focus attribution summary and conversation jump action. */
export function AgentBadge({ nodeId, attribution, highlighted = false, t, onLocateConversation }: AgentBadgeProps) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<'locateNotFound' | 'locateSessionFailed'>()
  const anchor = useRef<HTMLDivElement>(null)
  const tip = useRef<HTMLDivElement>(null)
  const id = useId()

  useLayoutEffect(() => {
    const button = anchor.current
    const tooltip = tip.current
    if (!open || !button || !tooltip) return
    const surface = button.closest('[data-canvas-surface]')
    let frame: number
    const place = () => {
      const rect = button.getBoundingClientRect()
      const bounds = surface?.getBoundingClientRect()
      const left = Math.max(0, bounds?.left ?? 0) + 6
      const right = Math.min(innerWidth, bounds?.right ?? innerWidth) - 6
      const bottom = Math.min(innerHeight, bounds?.bottom ?? innerHeight) - 6
      tooltip.style.maxWidth = `${Math.max(0, right - left)}px`
      tooltip.style.left = `${Math.max(left, Math.min(rect.left, right - tooltip.offsetWidth))}px`
      tooltip.style.top = `${Math.max(bounds?.top ?? 0, Math.min(rect.bottom + 6, bottom - tooltip.offsetHeight))}px`
      frame = requestAnimationFrame(place)
    }
    place()
    return () => { cancelAnimationFrame(frame) }
  }, [open])

  async function locate() {
    if (pending) return
    setPending(true)
    setFailure(undefined)
    try {
      const { author, sessionId, callId, planRunId } = attribution
      const result = await onLocateConversation?.({
        nodeId, author, ...(sessionId && { sessionId }), ...(callId && { callId }), ...(planRunId && { planRunId }),
      })
      if (result?.ok) setOpen(false)
      else {
        setFailure(result?.reason === 'session-failed' ? 'locateSessionFailed' : 'locateNotFound')
        setOpen(true)
      }
    } catch {
      setFailure('locateSessionFailed')
      setOpen(true)
    } finally {
      setPending(false)
    }
  }

  const badgeLabel = t(attribution.author === 'plan' ? 'planBadge' : highlighted ? 'agentEditing' : 'agentBadge')
  return <div ref={anchor} className={`${css.badgeAnchor} nodrag nopan`}
    onMouseEnter={() => { setOpen(true) }} onMouseLeave={() => { setOpen(false) }}
    onFocus={() => { setOpen(true) }} onBlur={() => { setOpen(false) }}
    onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}
    onPointerDown={event => { event.stopPropagation() }}>
    <button type="button" className={css.agentBadge} data-author={attribution.author}
      data-highlighted={highlighted} aria-label={badgeLabel} aria-describedby={open ? id : undefined}
      aria-busy={pending} onClick={event => { event.stopPropagation(); void locate() }}>
      <AgentIcon />
    </button>
    {open && createPortal(<div ref={tip} id={id} role="tooltip" className={css.badgePopover}>
      {t(summaryKey(attribution))}
      {attribution.timestamp !== undefined && <> · {new Date(attribution.timestamp).toLocaleString()}</>}
      {failure && <div role="status">{t(failure)}</div>}
    </div>, document.body)}
  </div>
}
