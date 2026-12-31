/** Completion notices at the bottom right, and the confirmation before retrying an unconfirmed task. */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, CloseButton, Dialog } from '@hua/ui-kit/client'
import type { TaskQueueItem } from '../types.ts'
import { formatTaskCost, taskName, taskReasonKey } from './task-queue-model.ts'
import type { TaskListAnchor, TaskStore } from './task-store.ts'
import { Thumbnail } from './TaskList.tsx'
import { useDocumentHidden } from './use-document-hidden.ts'
import css from './tasks.module.css'

/** Props accepted by {@link TaskNotices}. */
export interface TaskNoticesProps extends PropsLocale<'huaTasks'> {
  readonly store: TaskStore
}

const SUCCESS_HOLD_MS = 6000
const EDGE = 16
const GAP = 12
/** Controls the notice must stay above in any window size. */
const OBSTACLES = '[data-composer-card], [data-canvas-toolbar], [data-canvas-dock]'

/** The badge's seat is mounted and reachable only while the sidebar is hidden. */
function visibleAnchor(): TaskListAnchor {
  return document.querySelector('[data-shell-leading]:not([inert])') ? 'leading' : 'sidebar'
}

/** Keep the stack in the corner, or directly above the controls it would cover. */
function useClearCorner(ref: RefObject<HTMLElement | null>, shown: boolean): number {
  const [bottom, setBottom] = useState(EDGE)
  useLayoutEffect(() => {
    const stack = ref.current
    if (!shown || !stack) return
    const place = () => {
      const { left, right, height } = stack.getBoundingClientRect()
      const obstacles = [...document.querySelectorAll(OBSTACLES)].map(item => item.getBoundingClientRect())
        .filter(rect => rect.width > 0 && rect.height > 0 && rect.left < right && rect.right > left)
        .toSorted((a, b) => b.bottom - a.bottom)
      let next = EDGE
      for (const rect of obstacles) {
        const floor = window.innerHeight - next
        if (rect.bottom > floor - height - GAP && rect.top < floor) next = window.innerHeight - rect.top + GAP
      }
      setBottom(Math.max(EDGE, Math.min(next, window.innerHeight - height - EDGE)))
    }
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    const track = () => {
      // Observing an element again does not report it again.
      for (const item of [stack, ...document.querySelectorAll(OBSTACLES)]) sizes?.observe(item)
      place()
    }
    let frame = 0
    // Opening another page mounts its composer and toolbar while the notice stays.
    const mounts = new MutationObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(track)
    })
    track()
    mounts.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('resize', place)
    return () => {
      cancelAnimationFrame(frame)
      mounts.disconnect()
      sizes?.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [ref, shown])
  return bottom
}

/** Count down only while the window is visible and the notice is neither hovered nor focused. */
function useExpiry(tasks: readonly TaskQueueItem[], held: boolean, expire: () => void): void {
  const hidden = useDocumentHidden()
  useEffect(() => {
    if (!tasks.length || held || hidden || document.hidden) return
    const timer = setTimeout(() => { expire() }, SUCCESS_HOLD_MS)
    return () => { clearTimeout(timer) }
  }, [expire, held, hidden, tasks])
}

/**
 * State the outcome before the name. Cloud results that were not retrieved did generate, so they keep the list's wording.
 * @param task - Settled task.
 * @param t - Translator.
 * @returns Title of an in-app or system notice about this task alone.
 */
export function noticeTitle(task: TaskQueueItem, t: TaskNoticesProps['t']): string {
  const title = taskName(task) ?? t('unnamedModel')
  const cost = task.source === 'cloud' && task.cost?.actual && formatTaskCost(task.cost)
  const name = cost ? `${title} · ${t(cost.key, { amount: cost.amount })}` : title
  const phase = task.cloudDisplay?.phase
  if (phase === 'download_failed' || phase === 'expired') return t('noticeCloud', { status: t(`cloud_${phase}`), name })
  return t(task.status === 'succeeded' ? 'noticeSucceeded' : task.status === 'unknown' ? 'noticeUnknown' : 'noticeFailed', { name })
}

/**
 * @param props - Shared task state and translator.
 * @returns At most one success notice and one failure notice, and the retry confirmation.
 */
export function TaskNotices({ store, t }: TaskNoticesProps) {
  const { succeeded, failed, confirming } = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [held, setHeld] = useState(false)
  const stack = useRef<HTMLDivElement>(null)
  const shown = succeeded.length + failed.length > 0
  const bottom = useClearCorner(stack, shown)
  const dismissSucceeded = useCallback(() => { store.dismiss('succeeded') }, [store])
  const dismissFailed = useCallback(() => { store.dismiss('failed') }, [store])
  const decline = useCallback(() => { void store.answer(false) }, [store])
  const confirm = useCallback(() => { void store.answer(true) }, [store])
  useExpiry(succeeded, held, dismissSucceeded)
  // Removing the hovered notice fires no leave event.
  useEffect(() => { if (!succeeded.length) setHeld(false) }, [succeeded.length])

  const notice = (kind: 'succeeded' | 'failed', tasks: readonly TaskQueueItem[]) => {
    const [task] = tasks
    if (!task) return null
    const many = tasks.length > 1
    const text = many ? t(kind === 'succeeded' ? 'noticeSucceededMany' : 'noticeFailedMany', { count: tasks.length }) : noticeTitle(task, t)
    const reasonKey = many ? undefined : taskReasonKey(task)
    const reason = reasonKey && t(reasonKey)
    const located = !many && task.canvasTitle !== null
    return <div className={css.notice} role={kind === 'failed' ? 'alert' : 'status'} data-hua-tasks-toast data-notice-status={kind}
      {...(kind === 'succeeded' && {
        onPointerEnter: () => { setHeld(true) }, onPointerLeave: () => { setHeld(false) },
        onFocus: () => { setHeld(true) }, onBlur: () => { setHeld(false) },
      })}>
      {kind === 'succeeded' && !many && task.media.length > 0 ? <Thumbnail task={task} /> : <span className={css.noticeMark} aria-hidden="true" />}
      <button type="button" className={css.noticeAction} data-action="toast-locate" title={reason ? `${text}\n${reason}` : text}
        onClick={() => { if (located) store.locate(task); else store.open(visibleAnchor(), tasks) }}>
        <span>{text}</span>
        {reason && <span className={css.noticeReason} data-notice-reason>{reason}</span>}
        <small>{t(located ? 'noticeLocate' : 'noticeView')}</small>
      </button>
      <CloseButton label={t('noticeClose')} data-action="toast-dismiss" onClick={kind === 'failed' ? dismissFailed : dismissSucceeded} />
    </div>
  }

  return <>
    {shown && <div ref={stack} className={css.notices} style={{ bottom }}>
      {notice('failed', failed)}
      {notice('succeeded', succeeded)}
    </div>}
    {confirming && <Dialog size="sm" title={t('unknownConfirmTitle')} description={t('unknownConfirmBody')} t={t}
      onClose={decline} footer={<>
        <Button data-modal-autofocus="" data-action="unknown-cancel" onClick={decline}>{t('unknownCancelAction')}</Button>
        <Button variant="primary" data-action="unknown-confirm" onClick={confirm}>{t('unknownConfirmAction')}</Button>
      </>} />}
  </>
}
