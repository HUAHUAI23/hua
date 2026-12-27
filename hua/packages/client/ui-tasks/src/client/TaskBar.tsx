/** Bottom task status bar, expandable task queue drawer, and completion notification UI. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { GenTaskId } from '@hua/ids'
import type { CanvasFocus } from '@hua/ui-layout/client'
import type { TaskQueueEvent, TaskQueueItem } from '../types.ts'
import type { TasksLocaleKey } from './locales.ts'
import {
  buildSettlementNotice,
  filterTasks,
  formatTaskTime,
  isTaskCancellable,
  isTaskRetryable,
  mapTaskErrorLocaleKey,
  mapTaskStatusLocaleKey,
  mergeTaskUpdate,
  resolveTaskProgress,
  sortTasks,
  summarizeTasks,
  type TaskCompletionNotice,
  type TaskQueueFilterTab,
} from './task-queue-model.ts'
import css from './tasks.module.css'

type Translate = PropsLocale<'huaTasks'>['t']

// Saved tasks can carry either provider/model or kind/provider/model.
function taskModelName(model: string) {
  if (!model.includes('/')) return model
  return model.slice(model.lastIndexOf('/') + 1).replace(/[-_]+/g, ' ')
    .replace(/^gpt\b/i, 'GPT').replace(/^[a-z]/, letter => letter.toUpperCase())
}

/** Host-backed actions injected into the bottom task bar component. */
export interface TaskBarActions {
  readonly listTasks: () => Promise<readonly TaskQueueItem[]>
  readonly cancelTask: (taskId: GenTaskId) => Promise<TaskQueueItem | null>
  readonly retryTask: (taskId: GenTaskId, options?: { readonly confirmUnknown?: boolean; readonly downloadOnly?: boolean }) => Promise<TaskQueueItem>
  readonly watchTasks: (onEvent: (event: TaskQueueEvent) => void) => () => void
  readonly onReset: (refresh: () => void) => () => void
  readonly locateNode: (target: CanvasFocus) => void
  readonly notifySystem?: (title: string, body: string) => void
}

/** Props accepted by {@link TaskBar}. */
export interface TaskBarProps extends PropsLocale<'huaTasks'> {
  readonly actions: TaskBarActions
  readonly initialExpanded?: boolean
}

type LoadPhase = 'loading' | 'ready' | 'error'

function statusBadgeClass(status: TaskQueueItem['status']): string {
  switch (status) {
    case 'queued':
      return `${css.badge} ${css.badgeQueued}`
    case 'submitting':
    case 'running':
    case 'downloading':
      return `${css.badge} ${css.badgeActive}`
    case 'succeeded':
      return `${css.badge} ${css.badgeSucceeded}`
    case 'failed':
      return `${css.badge} ${css.badgeFailed}`
    case 'unknown':
      return `${css.badge} ${css.badgeUnknown}`
    case 'cancelled':
      return `${css.badge} ${css.badgeNeutral}`
  }
}

function noticeTitleKey(status: TaskCompletionNotice['status']): TasksLocaleKey {
  switch (status) {
    case 'succeeded':
      return 'toastSucceededTitle'
    case 'failed':
      return 'toastFailedTitle'
    case 'unknown':
      return 'toastUnknownTitle'
  }
}

function dispatchSystemNotification(title: string, body: string, notifySystem?: (title: string, body: string) => void): void {
  if (typeof document === 'undefined' || !document.hidden) return
  if (notifySystem) {
    notifySystem(title, body)
    return
  }
  if (typeof Notification === 'function' && Notification.permission === 'granted') {
    try {
      new Notification(title, { body })
    } catch (_error) {
      // Desktop/browser notification APIs can reject in headless or restricted contexts.
    }
  }
}

/**
 * Bottom shell task bar summarizing active generation tasks with an expandable queue drawer.
 * @param props - slot runtime, locale translator, and Host-backed task actions.
 * @returns Bottom bar and optional drawer/dialog elements.
 */
export function TaskBar({ actions, t, initialExpanded = false }: TaskBarProps) {
  const [expanded, setExpanded] = useState(initialExpanded)
  const [filter, setFilter] = useState<TaskQueueFilterTab>('all')
  const [phase, setPhase] = useState<LoadPhase>('loading')
  const [tasks, setTasks] = useState<readonly TaskQueueItem[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyTaskIds, setBusyTaskIds] = useState<ReadonlySet<GenTaskId>>(() => new Set())
  const [confirmingUnknown, setConfirmingUnknown] = useState<TaskQueueItem | null>(null)
  const [notice, setNotice] = useState<TaskCompletionNotice | null>(null)

  const seenNoticesRef = useRef<Set<string>>(new Set())
  const mountedRef = useRef(true)
  const loadSeqRef = useRef(0)

  const loadTasks = useCallback(async () => {
    const seq = ++loadSeqRef.current
    setPhase('loading')
    setLoadError(null)
    try {
      const items = await actions.listTasks()
      if (!mountedRef.current || seq !== loadSeqRef.current) return
      setTasks(sortTasks(items))
      setPhase('ready')
    } catch (error) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return
      setLoadError(error instanceof Error ? error.message : t('errorTitle'))
      setPhase('error')
    }
  }, [actions, t])

  useEffect(() => {
    mountedRef.current = true
    void loadTasks()
    const offWatch = actions.watchTasks(event => {
      if (!mountedRef.current) return
      setTasks(current => mergeTaskUpdate(current, event.task))
      setPhase(current => (current === 'loading' ? 'ready' : current))
      if (event.kind === 'settled') {
        const nextNotice = buildSettlementNotice(event.task)
        if (nextNotice && !seenNoticesRef.current.has(nextNotice.key)) {
          seenNoticesRef.current.add(nextNotice.key)
          const model = taskModelName(nextNotice.model)
          setNotice({ ...nextNotice, model })
          const title = t(noticeTitleKey(nextNotice.status))
          const body = nextNotice.errorCode
            ? `${model} — ${t(mapTaskErrorLocaleKey(nextNotice.errorCode))}`
            : model
          dispatchSystemNotification(title, body, actions.notifySystem)
        }
      }
    })
    const offReset = actions.onReset(() => {
      void loadTasks()
    })
    return () => {
      mountedRef.current = false
      offWatch()
      offReset()
    }
  }, [actions, loadTasks, t])

  const summary = useMemo(() => summarizeTasks(tasks), [tasks])
  const visibleTasks = useMemo(() => filterTasks(tasks, filter), [tasks, filter])

  const setTaskBusy = useCallback((taskId: GenTaskId, busy: boolean) => {
    setBusyTaskIds(current => {
      const next = new Set(current)
      if (busy) next.add(taskId)
      else next.delete(taskId)
      return next
    })
  }, [])

  const handleCancel = useCallback(async (task: TaskQueueItem) => {
    setActionError(null)
    setTaskBusy(task.taskId, true)
    try {
      const updated = await actions.cancelTask(task.taskId)
      if (!mountedRef.current) return
      if (updated) setTasks(current => mergeTaskUpdate(current, updated))
    } catch {
      if (!mountedRef.current) return
      setActionError(t('actionFailed'))
    } finally {
      if (mountedRef.current) setTaskBusy(task.taskId, false)
    }
  }, [actions, setTaskBusy, t])

  const runRetry = useCallback(async (task: TaskQueueItem, confirmUnknown: boolean) => {
    setActionError(null)
    setTaskBusy(task.taskId, true)
    try {
      const updated = await actions.retryTask(
        task.taskId,
        task.cloudDisplay?.phase === 'download_failed' ? { downloadOnly: true } : confirmUnknown ? { confirmUnknown: true } : undefined,
      )
      if (!mountedRef.current) return
      setTasks(current => mergeTaskUpdate(current, updated))
    } catch {
      if (!mountedRef.current) return
      setActionError(t('actionFailed'))
    } finally {
      if (mountedRef.current) setTaskBusy(task.taskId, false)
    }
  }, [actions, setTaskBusy, t])

  const handleRetryClick = useCallback((task: TaskQueueItem) => {
    if (task.status === 'unknown') {
      setConfirmingUnknown(task)
      return
    }
    void runRetry(task, false)
  }, [runRetry])

  const handleConfirmUnknown = useCallback(() => {
    if (!confirmingUnknown) return
    const target = confirmingUnknown
    setConfirmingUnknown(null)
    void runRetry(target, true)
  }, [confirmingUnknown, runRetry])

  const handleLocate = useCallback((canvasId: TaskQueueItem['canvasId'], nodeId: TaskQueueItem['nodeId']) => {
    actions.locateNode({ canvasId, nodeId })
  }, [actions])

  const tabs: readonly { readonly id: TaskQueueFilterTab; readonly label: string; readonly count: number }[] = [
    { id: 'all', label: t('filterAll'), count: summary.total },
    { id: 'active', label: t('filterActive'), count: summary.active },
    { id: 'attention', label: t('filterAttention'), count: summary.attention },
    { id: 'settled', label: t('filterSettled'), count: summary.total - summary.active },
  ]

  const visible = expanded
    || phase === 'error'
    || summary.active > 0
    || summary.attention > 0
    || notice !== null
    || confirmingUnknown !== null

  if (!visible) return null

  return (
    <div className={css.shell} data-hua-tasks-root="true">
      {expanded && (
        <section
          className={css.drawer}
          role="region"
          aria-label={t('drawerTitle')}
          data-hua-tasks-drawer="true"
        >
          <header className={css.drawerHeader}>
            <div className={css.drawerTitleGroup}>
              <h2 className={css.drawerTitle}>{t('drawerTitle')}</h2>
              <div className={css.tabs} role="tablist" aria-label={t('drawerTitle')}>
                {tabs.map(tab => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === tab.id}
                    className={filter === tab.id ? `${css.tab} ${css.tabActive}` : css.tab}
                    data-filter-tab={tab.id}
                    onClick={() => { setFilter(tab.id) }}
                  >
                    <span>{tab.label}</span>
                    <span className={css.tabCount}>{tab.count}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className={css.drawerControls}>
              <button
                type="button"
                className={css.button}
                data-action="refresh"
                disabled={phase === 'loading'}
                onClick={() => { void loadTasks() }}
              >
                {t('refresh')}
              </button>
              <button
                type="button"
                className={css.button}
                aria-label={t('drawerClose')}
                data-action="close-drawer"
                onClick={() => { setExpanded(false) }}
              >
                {t('toggleCollapse')}
              </button>
            </div>
          </header>

          <div className={css.drawerBody}>
            {actionError && (
              <div className={css.actionBanner} role="alert" data-hua-tasks-action-error="true">
                <span>{actionError}</span>
                <button
                  type="button"
                  className={css.button}
                  onClick={() => { setActionError(null) }}
                >
                  {t('actionDismiss')}
                </button>
              </div>
            )}

            {phase === 'loading' && (
              <div className={css.stateBox} role="status" data-hua-tasks-state="loading">
                <div className={css.stateTitle}>{t('loadingTitle')}</div>
                <div className={css.stateHint}>{t('loadingHint')}</div>
              </div>
            )}

            {phase === 'error' && (
              <div className={css.stateBox} role="alert" data-hua-tasks-state="error">
                <div className={`${css.stateTitle} ${css.errorText}`}>{t('errorTitle')}</div>
                {loadError && <div className={css.stateHint}>{loadError}</div>}
                <button
                  type="button"
                  className={`${css.button} ${css.buttonPrimary}`}
                  data-action="retry-load"
                  onClick={() => { void loadTasks() }}
                >
                  {t('errorRetry')}
                </button>
              </div>
            )}

            {phase === 'ready' && tasks.length === 0 && (
              <div className={css.stateBox} data-hua-tasks-state="empty">
                <div className={css.stateTitle}>{t('emptyTitle')}</div>
                <div className={css.stateHint}>{t('emptyHint')}</div>
              </div>
            )}

            {phase === 'ready' && tasks.length > 0 && visibleTasks.length === 0 && (
              <div className={css.stateBox} data-hua-tasks-state="empty-filtered">
                <div className={css.stateTitle}>{t('emptyFilteredTitle')}</div>
                <div className={css.stateHint}>{t('emptyFilteredHint')}</div>
              </div>
            )}

            {phase === 'ready' && visibleTasks.length > 0 && (
              <ul className={css.list} data-hua-tasks-state="ready">
                {visibleTasks.map(task => (
                  <TaskRow
                    key={task.taskId}
                    task={task}
                    t={t}
                    busy={busyTaskIds.has(task.taskId)}
                    onCancel={handleCancel}
                    onRetry={handleRetryClick}
                    onLocate={handleLocate}
                  />
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      <div className={css.bar} role="status" aria-label={t('barAriaLabel')} data-hua-tasks-bar="true">
        <div className={css.barLeft}>
          <button
            type="button"
            className={css.barToggle}
            aria-expanded={expanded}
            aria-label={expanded ? t('toggleCollapse') : t('toggleExpand')}
            data-action="toggle-drawer"
            onClick={() => { setExpanded(current => !current) }}
          >
            <span className={summary.active > 0 ? css.pulseDot : css.idleDot} aria-hidden="true" />
            <span>{t('drawerTitle')}</span>
            {summary.active === 0 && summary.attention === 0 && (
              <span className={css.timestamp} data-summary-idle="true">{t('summaryIdle')}</span>
            )}
            {summary.running > 0 && (
              <span className={`${css.pill} ${css.badgeActive}`} data-summary-running={summary.running}>
                {t('summaryRunning')} {summary.running}
              </span>
            )}
            {summary.queued > 0 && (
              <span className={`${css.pill} ${css.badgeQueued}`} data-summary-queued={summary.queued}>
                {t('summaryQueued')} {summary.queued}
              </span>
            )}
            {summary.attention > 0 && (
              <span className={`${css.pill} ${css.badgeFailed}`} data-summary-attention={summary.attention}>
                {t('summaryAttention')} {summary.attention}
              </span>
            )}
          </button>
        </div>

        {notice && (
          <div className={css.toast} role="status" data-hua-tasks-toast="true" data-notice-status={notice.status}>
            <span className={css.toastText}>
              {t(noticeTitleKey(notice.status))}: {notice.model}
            </span>
            <button
              type="button"
              className={css.button}
              data-action="toast-locate"
              onClick={() => { handleLocate(notice.canvasId, notice.nodeId) }}
            >
              {t('actionLocate')}
            </button>
            <button
              type="button"
              className={css.button}
              data-action="toast-dismiss"
              onClick={() => { setNotice(null) }}
            >
              {t('actionDismiss')}
            </button>
          </div>
        )}
      </div>

      {confirmingUnknown && (
        <div className={css.dialogBackdrop} data-hua-tasks-unknown-dialog="true">
          <div className={css.dialog} role="dialog" aria-modal="true" aria-label={t('unknownConfirmTitle')}>
            <h3 className={css.dialogTitle}>{t('unknownConfirmTitle')}</h3>
            <p className={css.dialogBody}>{t('unknownConfirmBody')}</p>
            <div className={css.dialogActions}>
              <button
                type="button"
                className={css.button}
                data-action="unknown-cancel"
                onClick={() => { setConfirmingUnknown(null) }}
              >
                {t('unknownCancelAction')}
              </button>
              <button
                type="button"
                className={`${css.button} ${css.buttonPrimary}`}
                data-action="unknown-confirm"
                onClick={handleConfirmUnknown}
              >
                {t('unknownConfirmAction')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

interface TaskRowProps {
  readonly task: TaskQueueItem
  readonly t: Translate
  readonly busy: boolean
  readonly onCancel: (task: TaskQueueItem) => Promise<void>
  readonly onRetry: (task: TaskQueueItem) => void
  readonly onLocate: (canvasId: TaskQueueItem['canvasId'], nodeId: TaskQueueItem['nodeId']) => void
}

function TaskRow({ task, t, busy, onCancel, onRetry, onLocate }: TaskRowProps) {
  const progress = resolveTaskProgress(task)
  const cloud = task.cloudDisplay
  const phase = cloud?.phase
  const hint = cloud?.pause ?? (phase === 'succeeded' || phase === 'cancelled' || phase === 'failed' || phase === 'unknown' ? undefined : phase)
  const cancellable = isTaskCancellable(task.status) && (!cloud || (!cloud.pause && (cloud.phase === 'queued' || cloud.phase === 'running')))
  const retryable = isTaskRetryable(task.status) && !cloud?.pause && cloud?.phase !== 'expired'
  const showError = task.status === 'failed' || (task.status === 'cancelled' && Boolean(task.errorCode))

  return (
    <li className={css.row} data-task-id={task.taskId} data-task-status={task.status}>
      <div className={css.rowTop}>
        <div className={css.rowMeta}>
          <span className={css.modelName}>{taskModelName(task.model)}</span>
          <span className={statusBadgeClass(task.status)}>{cloud ? t(`cloud_${cloud.phase}`) : t(mapTaskStatusLocaleKey(task.status))}</span>
          <span className={`${css.badge} ${css.badgeNeutral}`}>
            {task.source === 'byok' ? t('sourceByok') : t('sourceCloud')}
          </span>
          <span className={`${css.badge} ${css.badgeNeutral}`}>
            {task.initiatorAuthor === 'agent' ? t('initiatorAgent') : t('initiatorPerson')}
          </span>
          <span className={css.timestamp}>
            {t('createdAtLabel')} {formatTaskTime(task.createdAt)}
          </span>
        </div>

        <div className={css.rowActions}>
          <button
            type="button"
            className={css.button}
            data-action="locate"
            onClick={() => { onLocate(task.canvasId, task.nodeId) }}
          >
            {t('actionLocate')}
          </button>
          {cancellable && (
            <button
              type="button"
              className={`${css.button} ${css.buttonDanger}`}
              data-action="cancel"
              disabled={busy}
              onClick={() => { void onCancel(task) }}
            >
              {busy ? t('actionCancelling') : t('actionCancel')}
            </button>
          )}
          {retryable && (
            <button
              type="button"
              className={`${css.button} ${css.buttonPrimary}`}
              data-action="retry"
              disabled={busy}
              onClick={() => { onRetry(task) }}
            >
              {busy ? t('actionRetrying') : t(cloud?.phase === 'download_failed' ? 'retrieveAgain' : 'actionRetry')}
            </button>
          )}
        </div>
      </div>

      {hint && <div role="status" className={css.unknownWarning}>{t(`cloudHint_${hint}`)}</div>}
      {progress && !cloud?.pause && (
        <div className={css.progressWrap}>
          <div
            className={css.progressTrack}
            role="progressbar"
            aria-label={t('progressLabel')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress.value}
            data-indeterminate={progress.indeterminate ? 'true' : 'false'}
          >
            <div className={css.progressFill} style={{ width: `${progress.value}%` }} />
          </div>
          {!progress.indeterminate && <span className={css.progressPercent}>{progress.value}%</span>}
        </div>
      )}

      {task.status === 'unknown' && (
        <div className={css.unknownWarning} data-task-unknown-notice="true">
          {t('unknownNotice')}
        </div>
      )}

      {showError && (!cloud || cloud.phase === 'failed') && (
        <div className={css.errorSummary} data-task-error="true">
          {t(mapTaskErrorLocaleKey(task.errorCode))}
          {task.source !== 'cloud' && task.errorDetail ? ` (${task.errorDetail})` : ''}
        </div>
      )}

      {task.media.length > 0 && (
        <div className={css.mediaRow} data-task-media="true">
          {task.media.map(item => (
            <img
              key={item.id}
              src={item.thumbUrl}
              alt={t('resultPreviewAlt')}
              className={css.mediaThumb}
              loading="lazy"
            />
          ))}
        </div>
      )}
    </li>
  )
}
