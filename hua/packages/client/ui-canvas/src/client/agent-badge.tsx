import { useCallback, useEffect, useId, useState, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react'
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

/** Corner badge with hover/focus attribution summary and conversation jump action. */
export function AgentBadge({ nodeId, attribution, highlighted = false, t, onLocateConversation }: AgentBadgeProps) {
  const [open, setOpen] = useState(false)
  const [locateState, setLocateState] = useState<'idle' | 'locating' | 'not-found' | 'session-failed'>('idle')
  const popoverId = useId()
  const hasSourceRef = Boolean(attribution.sessionId || attribution.callId || attribution.planRunId)

  useEffect(() => {
    if (!open) setLocateState('idle')
  }, [open, attribution])

  const show = useCallback(() => { setOpen(true) }, [])
  const hide = useCallback(() => { setOpen(false) }, [])
  const handleBlur = useCallback((event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
  }, [])
  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') setOpen(false)
  }, [])
  const stopPointer = useCallback((event: PointerEvent) => { event.stopPropagation() }, [])
  const handleLocate = useCallback(() => {
    if (!onLocateConversation || locateState === 'locating') return
    setLocateState('locating')
    void Promise.resolve(onLocateConversation({
      nodeId,
      author: attribution.author,
      ...(attribution.sessionId ? { sessionId: attribution.sessionId } : {}),
      ...(attribution.callId ? { callId: attribution.callId } : {}),
      ...(attribution.planRunId ? { planRunId: attribution.planRunId } : {}),
    })).then(result => {
      if (result.ok) {
        setLocateState('idle')
      } else {
        setLocateState(result.reason === 'session-failed' ? 'session-failed' : 'not-found')
      }
    }).catch(() => {
      setLocateState('not-found')
    })
  }, [attribution, locateState, nodeId, onLocateConversation])

  const badgeLabel = t(attribution.author === 'plan' ? 'planBadge' : 'agentBadge')

  return <div
    className={`${css.badgeAnchor} nodrag nopan`}
    onMouseEnter={show}
    onMouseLeave={hide}
    onFocus={show}
    onBlur={handleBlur}
    onKeyDown={handleKeyDown}
    onPointerDown={stopPointer}
  >
    <button
      type="button"
      className={css.agentBadge}
      data-author={attribution.author}
      data-highlighted={highlighted ? 'true' : 'false'}
      aria-expanded={open}
      aria-describedby={open ? popoverId : undefined}
      onClick={show}
    >
      <svg className={css.badgeIcon} viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <path fill="currentColor" d="M8 1.5l1.65 4.35L14 7.5l-4.35 1.65L8 13.5l-1.65-4.35L2 7.5l4.35-1.65L8 1.5z" />
      </svg>
      <span>{badgeLabel}</span>
    </button>
    {open && <div className={css.badgePopoverSlot}>
      <div id={popoverId} role="tooltip" className={css.badgePopover}>
        <p className={css.popoverSummary}>{t(summaryKey(attribution))}</p>
        {hasSourceRef && <dl className={css.popoverMeta}>
          {attribution.sessionId && <div>
            <dt>{t('sourceConversation')}</dt>
            <dd><code>{attribution.sessionId}</code></dd>
          </div>}
          {attribution.callId && <div>
            <dt>{t('sourceToolCall')}</dt>
            <dd><code>{attribution.callId}</code></dd>
          </div>}
          {attribution.planRunId && <div>
            <dt>{t('sourcePlanRun')}</dt>
            <dd><code>{attribution.planRunId}</code></dd>
          </div>}
        </dl>}
        {hasSourceRef && onLocateConversation && <button
          type="button"
          className={css.locateAction}
          disabled={locateState === 'locating'}
          onClick={handleLocate}
        >
          {t(locateState === 'locating' ? 'locatingConversation' : 'locateConversation')}
        </button>}
        {(locateState === 'not-found' || locateState === 'session-failed') && <p role="status" className={css.locateFeedback}>
          {t(locateState === 'session-failed' ? 'locateSessionFailed' : 'locateNotFound')}
        </p>}
      </div>
    </div>}
  </div>
}
