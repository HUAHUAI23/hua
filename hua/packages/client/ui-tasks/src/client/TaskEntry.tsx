/** Sidebar entry and collapsed-sidebar badge that open the task list. */

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { IconFlatListOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { PopoverPortal } from '@hua/ui-kit/client'
import { summarizeTasks } from './task-queue-model.ts'
import type { TaskListAnchor, TaskStore } from './task-store.ts'
import { TaskList } from './TaskList.tsx'
import css from './tasks.module.css'

/** Props accepted by {@link TaskEntry}. */
export interface TaskEntryProps extends PropsLocale<'huaTasks'> {
  readonly store: TaskStore
  /** Seat holding this entry. */
  readonly at: TaskListAnchor
  /** The expanded sidebar has room for text; every other seat shows the count only. */
  readonly wide?: boolean
}

const MAX_BADGE_COUNT = 99

/**
 * Show unfinished tasks and those that need the user, and open the list. Once shown it stays, so earlier results remain reachable.
 * @param props - Shared task state, seat and translator.
 * @returns The entry, or null while this launch has had no task.
 */
export function TaskEntry({ store, at, wide = false, t }: TaskEntryProps) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const anchor = useRef<HTMLButtonElement>(null)
  const { generating, paused, attention, progress } = summarizeTasks(state.tasks, state.seen)
  const open = state.openAt === at
  const { close } = store
  const closeAndRefocus = useCallback(() => {
    anchor.current?.focus()
    close()
  }, [close])

  // The collapsed sidebar replaces this seat, so its list has no anchor left.
  useEffect(() => () => { if (store.getSnapshot().openAt === at) store.close() }, [at, store, wide])

  const unavailable = state.phase === 'error'
  if (!open && !state.used && !unavailable) return null

  const labels = [
    ...(generating ? [t('entryGenerating', { count: generating })] : []),
    ...(paused ? [t('entryPaused', { count: paused })] : []),
    ...(attention ? [t('entryAttention', { count: attention })] : []),
    ...(unavailable ? [t('entryError')] : []),
  ]
  const [main = t('entryIdle')] = labels
  const label = labels.join(' · ') || main
  const count = generating || paused || attention
  const dot = generating ? 'ongoing' : labels.length ? 'warning' : undefined

  return <div className={wide ? css.entry : css.badge} data-sidebar-status data-hua-tasks-entry={at}>
    <button ref={anchor} type="button" className={css.entryButton} aria-label={label} title={wide ? undefined : label}
      aria-haspopup="dialog" aria-expanded={open} data-generating={generating} data-attention={attention}
      onClick={() => { if (open) store.close(); else store.open(at) }}>
      {dot ? <span className={css.entryDot} aria-hidden="true"><StateDot state={dot} /></span>
        : <IconFlatListOutlineRegular size={16} />}
      {wide ? <span className={css.entryLabel}>{main}</span>
        : count > 0 && <span className={css.entryCount}>{count > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : count}</span>}
      {wide && generating > 0 && attention > 0 && <span className={css.entryAttention}>{attention}</span>}
      {generating > 0 && <span className={css.entryTrack} aria-hidden="true"><span style={{ width: `${progress}%` }} /></span>}
    </button>
    <PopoverPortal open={open} anchorRef={anchor} ariaLabel={t('listTitle')} onClose={close} size="lg">
      <TaskList key={state.visit} store={store} state={state} t={t} onClose={closeAndRefocus} />
    </PopoverPortal>
  </div>
}
