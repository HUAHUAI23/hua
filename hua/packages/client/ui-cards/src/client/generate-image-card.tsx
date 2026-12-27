import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { GenTaskStatus } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CardTaskMedia, CardTaskRetryTarget, CardTaskSnapshot, CardTaskTarget } from '../types.ts'
import type { CanvasCardsLocaleKey } from './locales.ts'
import { formatGenerationCost } from './cost.ts'
import type { GenerateImagePresentation } from './router.ts'
import { initialTaskProjection, type ProjectedTask, type TaskProjectionStore } from './task-projection.ts'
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
  tasks: TaskProjectionStore
}

interface GenerateImageCardProps {
  readonly meta: GenerateImagePresentation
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
}

const MAX_WATCH_RECOVERY_ATTEMPTS = 1

function isInProgressStatus(status: GenTaskStatus): boolean {
  return status === 'queued'
    || status === 'submitting'
    || status === 'running'
    || status === 'downloading'
}

/**
 * Render a persistent generation task card for hua.generate-image.v1 without a canvas undo button.
 * @param props - validated presentation metadata, call ID, locale helper, and Host actions.
 * @returns Card element, or null when another active card already owns the same taskId.
 */
export function GenerateImageCard({ meta, callId, t, actions }: GenerateImageCardProps) {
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
  const [confirmedUnknown, setConfirmedUnknown] = useState(false)
  const [failedThumbs, setFailedThumbs] = useState<ReadonlySet<MediaObjectId>>(() => new Set())
  const [thumbAttempts, setThumbAttempts] = useState<Readonly<Record<string, number>>>({})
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

    const latestStatus = (): GenTaskStatus => (
      actions.tasks.get(currentMeta.taskId)?.status ?? currentMeta.status
    )

    const fetchLatest = async (options: { resubscribe: boolean }): Promise<void> => {
      const current = ++generation.current
      try {
        const snapshot = await actions.getTask(target)
        if (disposed || generation.current !== current) return
        const merged = snapshot ? actions.tasks.apply(snapshot) : undefined
        if (merged) setTask(merged)
        const status = merged?.status ?? snapshot?.status ?? latestStatus()
        if (options.resubscribe && isInProgressStatus(status)) {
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
            if (isInProgressStatus(latestStatus())) setSyncError(true)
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

  const refresh = () => {
    setRefreshTick(value => value + 1)
  }

  const markThumbFailed = (id: MediaObjectId) => {
    setFailedThumbs(prev => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  const retryThumb = (id: MediaObjectId) => {
    setThumbAttempts(prev => ({ ...prev, [id]: (prev[id] ?? 0) + 1 }))
    setFailedThumbs(prev => {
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

  return <section className={css.card} data-task-id={task.taskId} data-task-status={task.status}>
    <header>
      <strong>{t('generateImage')} · {cloud ? t(`cloud_${cloud.phase}`) : t(STATUS_KEYS[task.status])}</strong>
      <small>{t('agent')}</small>
    </header>
    {hint && <p role="status">{t(`cloudHint_${hint}`)}</p>}
    <div>
      <span>{task.modelName}<small>{detailText}</small></span>
      <button type="button" disabled={locating} onClick={() => { void locate() }}>
        {t(locating ? 'locating' : 'locate')}
      </button>
    </div>
    {task.status === 'succeeded' && (task.media.length > 0 || task.mediaIds.length > 0) && (
      <div className={css.mediaRow}>
        {task.media.length > 0
          ? task.media.map((item, index) => {
            const attempt = thumbAttempts[item.id] ?? 0
            const failed = failedThumbs.has(item.id)
            if (failed) {
              return <div key={item.id} className={css.thumbFallback}>
                <span>{t('thumbUnavailable')}</span>
                {task.source !== 'cloud' && <code className={css.mediaId}>{item.id}</code>}
                <button type="button" onClick={() => { retryThumb(item.id) }}>{t('retryThumb')}</button>
              </div>
            }
            return <button
              key={`${item.id}:${attempt}`}
              type="button"
              className={css.thumbButton}
              aria-haspopup="dialog"
              aria-label={t('openViewer')}
              onClick={event => {
                const opened = actions.openMedia?.({
                  items: task.media.map(entry => ({
                    mediaId: entry.id,
                    src: entry.fullUrl,
                    thumbSrc: entry.thumbUrl,
                    kind: 'image' as const,
                    title: task.modelName,
                  })),
                  index,
                  source: 'card',
                })
                if (opened) return
                openerRef.current = event.currentTarget
                setViewer(item)
              }}
            >
              <img
                className={css.thumbImage}
                src={item.thumbUrl}
                alt={task.modelName}
                onError={() => { markThumbFailed(item.id) }}
              />
            </button>
          })
          : task.mediaIds.map(id => (
            <div key={id} className={css.thumbFallback}>
              <span>{t('thumbUnavailable')}</span>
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
      <img src={viewer.fullUrl || viewer.thumbUrl} alt={task.modelName} />
    </dialog>}
    {task.status === 'failed' && (!cloud || cloud.phase === 'failed') && <p role="alert">{t(errorKey)}</p>}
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
    {syncError && <div className={css.syncRow}>
      <small role="status">{t('taskSyncFailed')}</small>
      <button type="button" onClick={refresh}>{t('refreshTask')}</button>
    </div>}
    {locateUnavailable && <p role="status">{t('unavailable')}</p>}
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
