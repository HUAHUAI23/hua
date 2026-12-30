/** Task list shown in the entry's popover: current tasks first, then recent results or the full history. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, CloseButton, generationPause, Notice } from '@hua/ui-kit/client'
import type { TaskQueueItem } from '../types.ts'
import {
  filterTasks,
  formatTaskCost,
  formatTaskTime,
  isTaskActive,
  isTaskCancellable,
  isTaskRetryable,
  mapTaskErrorLocaleKey,
  mapTaskStatusLocaleKey,
  resolveTaskProgress,
  taskName,
  type TaskQueueFilterTab,
} from './task-queue-model.ts'
import type { TaskState, TaskStore } from './task-store.ts'
import css from './tasks.module.css'

type Translate = PropsLocale<'huaTasks'>['t']

interface TaskListProps {
  readonly store: TaskStore
  readonly state: TaskState
  readonly t: Translate
  readonly onClose: () => void
}

const RECENT_COUNT = 6
const TABS = [
  { id: 'all', label: 'filterAll' },
  { id: 'active', label: 'filterActive' },
  { id: 'attention', label: 'filterAttention' },
  { id: 'settled', label: 'filterSettled' },
] as const satisfies readonly { id: TaskQueueFilterTab; label: string }[]

/** Tasks waiting for a decision stay listed however old they are. */
function isRecent(task: TaskQueueItem, index: number): boolean {
  return index < RECENT_COUNT || task.status === 'unknown' || task.cloudDisplay?.phase === 'download_failed'
}

/**
 * @param props - Shared task state, translator and close action.
 * @returns The list with its header, history controls and row actions.
 */
export function TaskList({ store, state, t, onClose }: TaskListProps) {
  const [history, setHistory] = useState(false)
  const [filter, setFilter] = useState<TaskQueueFilterTab>('all')
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => { root.current?.focus({ preventScroll: true }) }, [])

  const reload = useCallback(() => { void store.load() }, [store])
  const loadOlder = useCallback(() => { void store.loadMore() }, [store])
  const toggleHistory = useCallback(() => { setHistory(shown => !shown) }, [])

  const { tasks, phase } = state
  const active = tasks.filter(task => isTaskActive(task.status))
  const settled = tasks.filter(task => !isTaskActive(task.status))
  const rows = (items: readonly TaskQueueItem[]) => <ul className={css.list}>
    {items.map(task => <TaskRow key={task.taskId} task={task} t={t} busy={state.busy.has(task.taskId)} store={store} />)}
  </ul>
  const filtered = filterTasks(tasks, filter)
  const recent = settled.filter(isRecent)

  return <div ref={root} className={css.panel} tabIndex={-1} data-hua-tasks-list={history ? 'history' : 'recent'}>
    <header className={css.header}>
      <h2>{t('listTitle')}</h2>
      <CloseButton label={t('listClose')} onClick={onClose} />
    </header>
    {history && <div className={css.tabs} role="group" aria-label={t('listTitle')}>
      {TABS.map(({ id, label }) => <button key={id} type="button" aria-pressed={filter === id} data-filter-tab={id}
        onClick={() => { setFilter(id) }}>{t(label)}</button>)}
    </div>}
    <div className={css.body}>
      {state.actionFailed && <Notice tone="error" testId="tasks-action-error"
        action={<Button variant="ghost" onClick={store.dismissError}>{t('noticeClose')}</Button>}>{t('actionFailed')}</Notice>}
      {phase === 'error' && <Notice tone="error" testId="tasks-load-error"
        action={<Button data-action="retry-load" onClick={reload}>{t('errorRetry')}</Button>}>{t('errorTitle')}</Notice>}
      {!tasks.length && phase !== 'error' && <div className={css.empty} role="status">
        {phase === 'loading' ? t('loadingTitle') : <><strong>{t('emptyTitle')}</strong><span>{t('emptyHint')}</span></>}
      </div>}
      {history ? <>
        {rows(filtered)}
        {tasks.length > 0 && !filtered.length && <div className={css.empty}>{t('emptyFilteredTitle')}</div>}
        {state.next && <Button variant="ghost" className={css.more} busy={state.loadingMore} data-action="load-older"
          onClick={loadOlder}>{t(state.loadingMore ? 'loadingOlder' : 'loadOlder')}</Button>}
      </> : <>
        {active.length > 0 && <section aria-label={t('sectionActive')}><h3>{t('sectionActive')}</h3>{rows(active)}</section>}
        {recent.length > 0 && <section aria-label={t('sectionRecent')}><h3>{t('sectionRecent')}</h3>{rows(recent)}</section>}
      </>}
    </div>
    {(history || recent.length < settled.length || state.next) && <footer className={css.footer}>
      <Button variant="ghost" data-action="toggle-history" onClick={toggleHistory}>
        {t(history ? 'hideHistory' : 'showHistory')}
      </Button>
    </footer>}
  </div>
}

const KIND_ICONS = {
  image: 'M4 5h16v14H4zM4 16l4.5-4.5 4 4 2.5-2.5 5 5M15 9.5h.01',
  video: 'M4 6h16v12H4zM10 9.5v5l4-2.5z',
  audio: 'M9 17V6l10-2v11M9 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM19 15a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z',
} as const

/**
 * @param props - Task whose first output is shown.
 * @returns The output image, or an icon for its kind while there is none.
 */
export function Thumbnail({ task }: { readonly task: TaskQueueItem }) {
  const [media] = task.media
  const [failed, setFailed] = useState<string>()
  return <span className={css.thumb} aria-hidden="true">
    {media && task.kind !== 'audio' && failed !== media.thumbUrl
      ? <img src={media.thumbUrl} alt="" loading="lazy" onError={() => { setFailed(media.thumbUrl) }} />
      : <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
          strokeLinecap="round" strokeLinejoin="round"><path d={KIND_ICONS[task.kind ?? 'image']} /></svg>}
    {task.media.length > 1 && <small>{task.media.length}</small>}
  </span>
}

function TaskRow({ task, t, busy, store }: {
  readonly task: TaskQueueItem
  readonly t: Translate
  readonly busy: boolean
  readonly store: TaskStore
}) {
  const cancel = useCallback(() => { void store.cancel(task) }, [store, task])
  const retry = useCallback(() => { void store.retry(task) }, [store, task])
  const progress = resolveTaskProgress(task)
  const cloud = task.cloudDisplay
  const phase = cloud?.phase
  const hint = cloud?.pause ?? (phase === 'succeeded' || phase === 'cancelled' || phase === 'failed' || phase === 'unknown' ? undefined : phase)
  const modelPaused = generationPause(task)
  const localOnly = task.source === 'byok' && task.status === 'cancelled' && task.errorCode === 'HUA_TASK_CANCELLED' && Boolean(task.errorDetail)
  const cancellable = modelPaused !== 'modelPendingReceipt' && isTaskCancellable(task.status)
    && (!cloud || (!cloud.pause && (cloud.phase === 'queued' || cloud.phase === 'running')))
  const retryable = isTaskRetryable(task.status) && !cloud?.pause && phase !== 'expired'
  const showError = (task.status === 'failed' || (task.status === 'cancelled' && Boolean(task.errorCode))) && (!cloud || phase === 'failed')
  const status = cloud ? t(`cloud_${cloud.phase}`)
    : t(localOnly ? 'trackingStopped' : modelPaused ? 'statusPaused' : mapTaskStatusLocaleKey(task.status))
  const name = taskName(task) ?? t('unnamedModel')
  const model = task.modelName ?? (task.title === null ? null : t('unnamedModel'))
  const cost = task.cost && formatTaskCost(task.cost)
  const details = [
    model === name ? null : model,
    task.initiatorAuthor === 'agent' ? t('initiatorAgent') : null,
    cost ? t(cost.key, { amount: cost.amount }) : null,
    formatTaskTime(task.settledAt ?? task.createdAt),
  ].filter(item => item !== null)
  const located = task.canvasTitle !== null

  return <li className={css.row} data-task-id={task.taskId} data-task-status={task.status}>
    <Thumbnail task={task} />
    <div className={css.main}>
      <div className={css.titleLine}>
        {located ? <button type="button" className={css.locate} data-action="locate" title={`${t('actionLocate')} · ${name}`}
          onClick={() => { store.locate(task) }}>{name}</button> : <span className={css.name}>{name}</span>}
        <span className={css.status}>{status}</span>
      </div>
      <div className={css.place}>{task.canvasTitle ?? t('sourceDeleted')}</div>
      <div className={css.details}>{details.join(' · ')}</div>
      {progress && !cloud?.pause && !modelPaused && <div className={css.track} role="progressbar" aria-label={t('progressLabel')}
        aria-valuemin={0} aria-valuemax={100} {...(!progress.indeterminate && { 'aria-valuenow': progress.value })}>
        <span style={{ width: `${progress.value}%` }} />
      </div>}
      {hint && <p className={css.hint}>{t(`cloudHint_${hint}`)}</p>}
      {modelPaused && <p className={css.warning}>{t(modelPaused)}</p>}
      {task.status === 'unknown' && <p className={css.warning}>{t('unknownNotice')}</p>}
      {showError && <p className={css.error} data-task-error>
        {localOnly ? t('pollingStopped') : t(mapTaskErrorLocaleKey(task.errorCode))}
        {!localOnly && task.source !== 'cloud' && task.errorDetail ? ` (${task.errorDetail})` : ''}
      </p>}
      {(cancellable || retryable) && <div className={css.actions}>
        {cancellable && <Button variant="ghost" busy={busy} data-action="cancel" onClick={cancel}>
          {busy ? t('actionCancelling') : t(modelPaused === 'modelAccepted' ? 'stopTracking' : 'actionCancel')}
        </Button>}
        {retryable && <Button busy={busy} data-action="retry" onClick={retry}>
          {busy ? t('actionRetrying') : t(phase === 'download_failed' ? 'retrieveAgain' : 'actionRetry')}
        </Button>}
      </div>}
    </div>
  </li>
}
