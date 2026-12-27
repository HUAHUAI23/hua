import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ResultActionsRow, type ResultActions } from './result-actions.tsx'
import type { GenTaskStatus } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CardTaskMedia, CardTaskRetryTarget, CardTaskSnapshot, CardTaskTarget } from '../types.ts'
import type { CanvasCardsLocaleKey } from './locales.ts'
import { formatGenerationCost } from './cost.ts'
import { initialTaskProjection, isInProgressStatus, needsTaskWatch, type GenerationTaskPresentation, type ProjectedTask, type TaskProjectionStore } from './task-projection.ts'
import css from './cards.module.css'

/** Task-card actions injected by the client plugin. */
export interface TaskCardActions {
  locate(canvasId: CanvasId, nodeId: NodeId): Promise<boolean>
  getTask(target: CardTaskTarget): Promise<CardTaskSnapshot | null>
  retryTask(target: CardTaskRetryTarget): Promise<CardTaskSnapshot>
  cancelTask?(target: CardTaskTarget): Promise<CardTaskSnapshot>
  watchTask(
    target: CardTaskTarget,
    onSnapshot: (snapshot: CardTaskSnapshot) => void,
    onError: () => void,
  ): () => void
  onReset(refresh: () => void): () => void
  openMedia?(request: MediaViewerOpenRequest): boolean
  results?: ResultActions
  tasks: TaskProjectionStore
}

interface GenerationCardProps {
  readonly session: SessionId
  readonly meta: GenerationTaskPresentation
  readonly callId: string
  readonly t: PropsLocale<'huaCards'>['t']
  readonly actions: TaskCardActions
}

const STATUS_KEYS: Readonly<Record<GenTaskStatus, CanvasCardsLocaleKey>> = {
  queued: 'statusQueued',
  submitting: 'statusSubmitting',
  running: 'statusRunning',
  downloading: 'statusDownloading',
  succeeded: 'statusSucceeded',
  failed: 'statusFailed',
  cancelled: 'statusCancelled',
  unknown: 'statusUnknown',
}

const VIDEO_STAGES: readonly { readonly status: GenTaskStatus; readonly labelKey: CanvasCardsLocaleKey }[] = [
  { status: 'queued', labelKey: 'videoStageQueued' },
  { status: 'submitting', labelKey: 'videoStageSubmitting' },
  { status: 'running', labelKey: 'videoStageRunning' },
  { status: 'downloading', labelKey: 'videoStageDownloading' },
  { status: 'succeeded', labelKey: 'videoStageSucceeded' },
]

const ERROR_KEYS: Readonly<Record<string, CanvasCardsLocaleKey>> = {
  HUA_TASK_DOWNLOAD_FAILED: 'errorDownloadFailed',
  HUA_TASK_RESULT_EXPIRED: 'errorResultExpired',
  HUA_TASK_DEADLINE_EXCEEDED: 'errorDeadlineExceeded',
  HUA_TASK_ROUTE_UNAVAILABLE: 'errorRouteUnavailable',
  HUA_GEN_INSUFFICIENT_BALANCE: 'errorBalance',
  HUA_GEN_INVALID_KEY: 'errorKey',
  HUA_GW_AUTH_REQUIRED: 'errorLogin',
  HUA_TASK_SUBMISSION_UNKNOWN: 'errorSubmissionUnknown',
  HUA_TASK_STATE_CONFLICT: 'errorStateConflict',
  HUA_TASK_NOT_FOUND: 'errorNotFound',
  HUA_TASK_CANCELLED: 'errorCancelled',
  HUA_TASK_CANCEL_UNCONFIRMED: 'errorCancelUnconfirmed',
}

const MAX_WATCH_RECOVERY_ATTEMPTS = 1

function stageIndex(status: GenTaskStatus): number {
  return VIDEO_STAGES.findIndex(stage => stage.status === status)
}

/**
 * Render one generation task and follow it through cancellation, retry and media delivery.
 * @param props - validated presentation metadata, call ID, locale helper, and Host actions.
 * @returns Card element, or null when another active card already owns the same taskId.
 */
export function GenerationCard({ session, meta, callId, t, actions }: GenerationCardProps) {
  const video = meta.schema === 'hua.generate-video.v1'
  const title = t(video ? 'generateVideo' : 'generateImage')
  const instanceId = useId()
  const ownerId = `${callId}:${instanceId}`
  const subscribeOwner = useCallback(
    (listener: () => void) => actions.tasks.subscribeOwner(meta.taskId, listener),
    [actions, meta.taskId],
  )
  const getIsOwner = useCallback(
    () => actions.tasks.isOwner(meta.taskId, ownerId),
    [actions, meta.taskId, ownerId],
  )
  const isOwner = useSyncExternalStore(subscribeOwner, getIsOwner, getIsOwner)
  const [task, setTask] = useState<ProjectedTask>(() => actions.tasks.get(meta.taskId) ?? initialTaskProjection(meta))
  const [syncError, setSyncError] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const [locating, setLocating] = useState(false)
  const [locateUnavailable, setLocateUnavailable] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState(false)
  const [confirmedUnknown, setConfirmedUnknown] = useState(false)
  const [failedCovers, setFailedCovers] = useState<ReadonlySet<MediaObjectId>>(() => new Set())
  const [coverAttempts, setCoverAttempts] = useState<Readonly<Record<string, number>>>({})
  const [viewer, setViewer] = useState<CardTaskMedia | null>(null)
  const viewerRef = useRef<HTMLDialogElement>(null)
  const viewerCloseRef = useRef<HTMLButtonElement>(null)
  const openerRef = useRef<HTMLButtonElement | null>(null)
  const generation = useRef(0)
  const watchingRef = useRef(false)

  useLayoutEffect(() => {
    actions.tasks.claim(meta.taskId, ownerId)
    return () => { actions.tasks.release(meta.taskId, ownerId) }
  }, [actions, meta.taskId, ownerId])

  const metaRef = useRef(meta)
  metaRef.current = meta

  useEffect(() => {
    if (!isOwner) return
    const currentMeta = metaRef.current
    const target: CardTaskTarget = {
      canvasId: currentMeta.canvasId,
      nodeId: currentMeta.nodeId,
      taskId: currentMeta.taskId,
    }
    setTask(actions.tasks.seed(currentMeta))
    const unsubscribeStore = actions.tasks.subscribe(currentMeta.taskId, next => {
      setTask(next)
      setSyncError(false)
      if (next.status !== 'unknown') setConfirmedUnknown(false)
    })

    let disposed = false
    let unwatch: (() => void) | undefined
    let watchFailures = 0

    const stopWatch = () => {
      unwatch?.()
      unwatch = undefined
      watchingRef.current = false
    }

    const latestTask = () => (
      actions.tasks.get(currentMeta.taskId) ?? currentMeta
    )

    const fetchLatest = async (options: { resubscribe: boolean }): Promise<void> => {
      const current = ++generation.current
      try {
        const snapshot = await actions.getTask(target)
        if (disposed || generation.current !== current) return
        const merged = snapshot ? actions.tasks.apply(snapshot) : undefined
        if (merged) setTask(merged)
        const latest = merged ?? snapshot ?? latestTask()
        if (options.resubscribe && needsTaskWatch(latest)) {
          if (watchFailures <= MAX_WATCH_RECOVERY_ATTEMPTS) {
            setSyncError(false)
            startWatch()
          } else {
            setSyncError(true)
          }
        } else {
          setSyncError(false)
        }
      } catch {
        if (!disposed && generation.current === current) setSyncError(true)
      }
    }

    const startWatch = () => {
      stopWatch()
      const sub = { active: true }
      const cleanup = actions.watchTask(
        target,
        snapshot => {
          if (!sub.active || disposed) return
          const previous = actions.tasks.get(currentMeta.taskId)
          const merged = actions.tasks.apply(snapshot)
          if (merged && merged !== previous) {
            watchFailures = 0
            setSyncError(false)
            setTask(merged)
          }
        },
        () => {
          if (!sub.active || disposed) return
          sub.active = false
          stopWatch()
          watchFailures += 1
          if (watchFailures > MAX_WATCH_RECOVERY_ATTEMPTS) {
            if (needsTaskWatch(latestTask())) setSyncError(true)
            return
          }
          void fetchLatest({ resubscribe: true })
        },
      )
      if (sub.active && !disposed) {
        watchingRef.current = true
        unwatch = () => {
          sub.active = false
          cleanup()
        }
      } else {
        cleanup()
      }
    }

    const offReset = actions.onReset(() => {
      if (disposed) return
      watchFailures = 0
      stopWatch()
      void fetchLatest({ resubscribe: true })
    })

    const initGeneration = generation.current
    startWatch()
    if (generation.current === initGeneration) {
      void fetchLatest({ resubscribe: false })
    }

    return () => {
      disposed = true
      generation.current++
      unsubscribeStore()
      stopWatch()
      offReset()
    }
  }, [actions, isOwner, meta.canvasId, meta.nodeId, meta.taskId, refreshTick])

  useEffect(() => {
    if (!viewer) return
    const dialog = viewerRef.current
    if (!dialog) return
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal()
      else dialog.setAttribute('open', '')
    }
    viewerCloseRef.current?.focus()
    return () => {
      if (dialog.open) {
        if (typeof dialog.close === 'function') dialog.close()
        else dialog.removeAttribute('open')
      }
      openerRef.current?.focus()
    }
  }, [viewer])

  if (!isOwner) return null

  const locate = async () => {
    setLocating(true)
    setLocateUnavailable(false)
    try {
      setLocateUnavailable(!await actions.locate(task.canvasId, task.nodeId))
    } catch {
      setLocateUnavailable(true)
    } finally {
      setLocating(false)
    }
  }

  const handleRetry = async (confirmUnknown: boolean) => {
    if (retrying) return
    if (confirmUnknown && !confirmedUnknown) return
    setRetrying(true)
    setRetryError(false)
    try {
      const updated = await actions.retryTask({
        canvasId: task.canvasId,
        nodeId: task.nodeId,
        taskId: task.taskId,
        ...(task.cloudDisplay?.phase === 'download_failed' && { downloadOnly: true }),
        ...(confirmUnknown ? { confirmUnknown: true } : {}),
      })
      const merged = actions.tasks.apply(updated)
      if (merged) setTask(merged)
      setConfirmedUnknown(false)
      if (!watchingRef.current) setRefreshTick(value => value + 1)
    } catch {
      setRetryError(true)
    } finally {
      setRetrying(false)
    }
  }

  const handleCancel = async () => {
    if (cancelling || !actions.cancelTask) return
    setCancelling(true)
    setCancelError(false)
    try {
      const updated = await actions.cancelTask({
        canvasId: task.canvasId,
        nodeId: task.nodeId,
        taskId: task.taskId,
      })
      const merged = actions.tasks.apply(updated)
      if (merged) setTask(merged)
    } catch {
      setCancelError(true)
    } finally {
      setCancelling(false)
    }
  }

  const refresh = () => {
    setRefreshTick(value => value + 1)
  }

  const markCoverFailed = (id: MediaObjectId) => {
    setFailedCovers(prev => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  const retryCover = (id: MediaObjectId) => {
    setCoverAttempts(prev => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
    setFailedCovers(prev => {
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }

  const estimateText = formatGenerationCost(task.estimate, task.actualAmount, t)
  const cloud = task.cloudDisplay
  const phase = cloud?.phase
  const hint = cloud?.pause ?? (phase === 'succeeded' || phase === 'cancelled' || phase === 'failed' || phase === 'unknown' ? undefined : phase)
  const sourceText = task.source === 'cloud' ? t('sourceCloud') : task.source === 'byok' ? t('sourceByok') : ''
  const detailText = sourceText ? `${estimateText} · ${sourceText}` : estimateText
  const errorKey = (task.errorCode && ERROR_KEYS[task.errorCode]) || 'errorGeneric'
  const activeStage = stageIndex(task.status)
  const viewCanvas = <button type="button" disabled={locating} onClick={() => { void locate() }}>
    {t(locating ? 'locating' : 'viewCanvas')}
  </button>

  return <section className={css.card} data-task-id={task.taskId} data-task-status={task.status} data-card-kind={video ? 'video' : 'image'}>
    <header>
      <strong>{title} · {cloud ? t(`cloud_${cloud.phase}`) : t(STATUS_KEYS[task.status])}</strong>
      <small>{t('agent')}</small>
    </header>
    {hint && <p role="status">{t(`cloudHint_${hint}`)}</p>}
    <div>
      <span>{task.modelName}<small>{detailText}</small></span>
      {(task.status !== 'succeeded' || !task.media.length) && viewCanvas}
    </div>
    {activeStage >= 0 && task.status !== 'succeeded' && !cloud?.pause && cloud?.phase !== 'cancel_pending' && cloud?.phase !== 'reconciling' && (
      <ol className={css.stageTrack} aria-label={title}>
        {VIDEO_STAGES.map((stage, index) => {
          const state = index < activeStage
            ? 'done'
            : index === activeStage
              ? 'active'
              : 'pending'
          return (
            <li
              key={stage.status}
              className={css.stageItem}
              data-stage={stage.status}
              data-state={state}
              aria-current={state === 'active' ? 'step' : undefined}
            >
              {t(!video && stage.status === 'running' ? 'statusRunning' : stage.labelKey)}
            </li>
          )
        })}
      </ol>
    )}
    {task.status === 'succeeded' && (task.media.length > 0 || task.mediaIds.length > 0) && (
      <div className={css.results}>
        {task.media.length > 0
          ? task.media.map((item, index) => {
            const attempt = coverAttempts[item.id] ?? 0
            const open = (button: HTMLButtonElement) => {
              const opened = actions.openMedia?.({
                items: task.media.map(entry => ({
                  mediaId: entry.id,
                  src: entry.fullUrl,
                  thumbSrc: entry.thumbUrl,
                  ...(video && { posterSrc: entry.thumbUrl }),
                  kind: video ? 'video' : 'image',
                  title: task.modelName,
                })),
                index,
                source: 'card',
              })
              if (opened) return
              openerRef.current = button
              setViewer(item)
            }
            return <figure key={`${item.id}:${index}`}>
              {failedCovers.has(item.id) ? <div className={css.thumbFallback}>
                <span>{t(video ? 'videoCoverUnavailable' : 'thumbUnavailable')}</span>
                {task.source !== 'cloud' && <code className={css.mediaId}>{item.id}</code>}
                <button type="button" onClick={() => { retryCover(item.id) }}>{t('retryThumb')}</button>
              </div> : video
                ? <video key={attempt} controls playsInline preload="metadata" poster={item.thumbUrl}
                  src={item.fullUrl} aria-label={task.modelName} onError={() => { markCoverFailed(item.id) }} />
                : <button type="button" className={css.thumbButton} aria-haspopup="dialog"
                  aria-label={t('openViewer')} onClick={event => { open(event.currentTarget) }}>
                  <img key={attempt} src={item.thumbUrl} alt={task.modelName} onError={() => { markCoverFailed(item.id) }} />
                </button>}
              <figcaption className={css.resultActions}>
                {actions.results && <ResultActionsRow session={session} item={item} video={video} index={index}
                  canvas={task.canvasId} node={task.nodeId} t={t} actions={actions.results} />}
                {viewCanvas}
                {video && <button type="button" aria-haspopup="dialog" onClick={event => {
                  const player = event.currentTarget.closest('figure')?.querySelector('video')
                  if (player && !player.paused) player.pause()
                  open(event.currentTarget)
                }}>{t('openVideoPlayer')}</button>}
              </figcaption>
            </figure>
          })
          : task.mediaIds.map(id => (
            <div key={id} className={css.thumbFallback}>
              <span>{t(video ? 'videoCoverUnavailable' : 'thumbUnavailable')}</span>
              {task.source !== 'cloud' && <code className={css.mediaId}>{id}</code>}
              <button type="button" onClick={refresh}>{t('retryThumb')}</button>
            </div>
          ))}
      </div>
    )}
    {viewer && <dialog
      ref={viewerRef}
      className={css.viewer}
      aria-modal="true"
      aria-label={task.modelName}
      onCancel={event => { event.preventDefault(); setViewer(null) }}
      onClick={event => { if (event.target === event.currentTarget) setViewer(null) }}
    >
      <button
        ref={viewerCloseRef}
        type="button"
        className={css.viewerClose}
        onClick={() => { setViewer(null) }}
      >
        {t('closeViewer')}
      </button>
      {video ? <video controls poster={viewer.thumbUrl} src={viewer.fullUrl} />
        : <img src={viewer.fullUrl || viewer.thumbUrl} alt={task.modelName} />}
    </dialog>}
    {task.status === 'failed' && (!cloud || cloud.phase === 'failed') && <p role="alert">{t(errorKey)}</p>}
    {task.status === 'cancelled' && task.errorCode === 'HUA_TASK_CANCEL_UNCONFIRMED' && (
      <p role="status">{t('errorCancelUnconfirmed')}</p>
    )}
    {task.status === 'unknown' && !cloud?.pause && <>
      <p role="status">{t('unknownHint')}</p>
      <label className={css.confirm}>
        <input
          type="checkbox"
          checked={confirmedUnknown}
          onChange={event => { setConfirmedUnknown(event.target.checked) }}
        />
        <span>{t('unknownConfirm')}</span>
      </label>
    </>}
    {retryError && <p role="alert">{t('retryFailed')}</p>}
    {cancelError && <p role="alert">{t('cancelFailed')}</p>}
    {syncError && <div className={css.syncRow}>
      <small role="status">{t('taskSyncFailed')}</small>
      <button type="button" onClick={refresh}>{t('refreshTask')}</button>
    </div>}
    {locateUnavailable && <p role="status">{t('unavailable')}</p>}
    {isInProgressStatus(task.status) && (!cloud || (!cloud.pause && (cloud.phase === 'queued' || cloud.phase === 'running'))) && actions.cancelTask && <footer>
      <button type="button" disabled={cancelling} onClick={() => { void handleCancel() }}>
        {t(cancelling ? 'cancellingTask' : 'cancelTask')}
      </button>
    </footer>}
    {task.status === 'failed' && !cloud?.pause && cloud?.phase !== 'expired' && <footer>
      <button type="button" disabled={retrying} onClick={() => { void handleRetry(false) }}>
        {t(retrying ? 'retrying' : cloud?.phase === 'download_failed' ? 'retrieveAgain' : 'retry')}
      </button>
    </footer>}
    {task.status === 'unknown' && !cloud?.pause && <footer>
      <button type="button" disabled={retrying || !confirmedUnknown} onClick={() => { void handleRetry(true) }}>
        {t(retrying ? 'retrying' : 'confirmRetry')}
      </button>
    </footer>}
  </section>
}
