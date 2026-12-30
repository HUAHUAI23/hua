/** Per-node run-state corner badge, status/progress bar, error retry, and unknown confirmation dialog. */

import { Button, CloseButton, generationPause, reviewFailureText } from '@hua/ui-kit/client'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { IconShieldOutlineRegular, IconWarningOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { createPortal } from 'react-dom'
import type { CanvasEdge, CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { CanvasFlowActions, CanvasNodeRunStatus, GenerationModelOption } from '../types.ts'
import { localizeGenerationError } from './generation-composer.tsx'
import type { CanvasNodeRuntimeState, CanvasTranslate, RunStateSyncStatus } from './node-registry.ts'
import { downstreamNodes, RunEstimate, useRunPrice, type RunPricing } from './run-price.tsx'
import { isSettledNodeRunStatus, stoppedLocally } from './node-runtime.ts'
import css from './surface.module.css'

/** Effective visual run-state projected onto a canvas node overlay. */
export type DisplayNodeRunStatus = CanvasNodeRunStatus | 'cancelling'

/** Props for {@link NodeRunOverlay}. */
export interface NodeRunOverlayProps extends RunPricing {
  readonly reviewStatus?: GenerationModelOption['reviewStatus']
  readonly nodes?: readonly CanvasNode[] | undefined
  readonly edges?: readonly CanvasEdge[] | undefined
  readonly nodeId: NodeId
  readonly nodeType: CanvasNode['data']['nodeType']
  readonly runtime: CanvasNodeRuntimeState | undefined
  readonly t: CanvasTranslate
  readonly flows?: CanvasFlowActions | undefined
  readonly runStateSync?: RunStateSyncStatus | undefined
  readonly hasDownstream?: boolean | undefined
  /** Title of the video supplying this shot's opening frame. */
  readonly continuedTitle?: string | undefined
}

const DEFAULT_STAGE_PROGRESS: Readonly<Record<'queued' | 'submitting' | 'running' | 'downloading' | 'cancelling', number>> = {
  queued: 15,
  submitting: 35,
  running: 65,
  downloading: 90,
  cancelling: 95,
}

/**
 * Derive the effective display status from transient runtime flags and Host status.
 * @param runtime - Transient per-node runtime state outside Y.Doc.
 * @returns Effective display status, or undefined when the node is idle.
 */
export function resolveDisplayRunStatus(runtime: CanvasNodeRuntimeState | undefined): DisplayNodeRunStatus | undefined {
  if (!runtime) return undefined
  const settled = runtime.status !== undefined && isSettledNodeRunStatus(runtime.status)
  if (runtime.cancelling && !settled) return 'cancelling'
  if (runtime.submitting) return 'submitting'
  return runtime.status
}

function isActiveDisplayStatus(
  status: DisplayNodeRunStatus,
): status is 'queued' | 'submitting' | 'running' | 'downloading' | 'cancelling' {
  return status === 'queued'
    || status === 'submitting'
    || status === 'running'
    || status === 'downloading'
    || status === 'cancelling'
}

function badgeLabel(status: DisplayNodeRunStatus, t: CanvasTranslate): string {
  switch (status) {
    case 'queued':
      return t('queued')
    case 'submitting':
      return t('submitting')
    case 'running':
      return t('running')
    case 'downloading':
      return t('downloading')
    case 'cancelling':
      return t('cancelling')
    case 'failed':
      return t('runStateFailed')
    case 'skipped':
      return t('skipped')
    case 'cancelled':
      return t('cancelled')
    case 'unknown':
      return t('unknown')
    case 'succeeded':
      return t('succeeded')
  }
}

function rejection(code: string | undefined) {
  if (!code) return
  if (code === 'HUA_GEN_CONTENT_REJECTED') return 'contentRejected'
  if (code === 'HUA_GEN_REAL_PERSON_REJECTED' || code === 'PROVIDER_REAL_PERSON_REJECTED' || /^Input\w*SensitiveContentDetected\.PrivacyInformation$/i.test(code)) return 'personRejected'
  if (/^PROVIDER_(INPUT|OUTPUT|CONTENT)_REJECTED$|SensitiveContent|ContentPolicy|ContentFilter|sensitive_words_detected|content_policy_violation|content_filter|content_blocked|ResponsibleAIPolicyViolation/i.test(code)) return 'contentRejected'
}

function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, Math.round(value)))
}

/**
 * Overlay rendering a canvas node's transient run-state corner badge, bottom status/progress bar,
 * localized error/skipped summary with retry, and an explicit confirmation dialog for `unknown` retries.
 * Reads exclusively from the external runtime store and never mutates Y.Doc.
 */
export const NodeRunOverlay = memo(function NodeRunOverlay({
  nodeId,
  nodeType,
  runtime,
  t,
  flows,
  runStateSync = 'ready',
  hasDownstream = false,
  continuedTitle,
  reviewStatus, nodes, edges, ...pricing
}: NodeRunOverlayProps) {
  const uploadUpdated = runtime?.staleReason === 'upload'
  const staleText = uploadUpdated ? t('uploadUpdated')
    : runtime?.staleReason === 'continuation' && continuedTitle
      ? t('continuationStale', { node: continuedTitle })
      : t('staleUpstreamUpdated')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const dismiss = useCallback(() => { setConfirmOpen(false) }, [])
  const [confirmMode, setConfirmMode] = useState<'single' | 'downstream'>('single')
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState<string | undefined>(undefined)

  const displayStatus = resolveDisplayRunStatus(runtime)
  const isVideo = nodeType === 'video_generation'

  useEffect(() => {
    setConfirmOpen(false)
    setConfirmMode('single')
    setRetryError(undefined)
  }, [nodeId, runtime?.runId, runtime?.status, runtime?.stale])

  useEffect(() => {
    if (!confirmOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setConfirmOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [confirmOpen])

  const active = displayStatus !== undefined && isActiveDisplayStatus(displayStatus)
  const isStale = Boolean(runtime?.stale) && !active

  const isDownloadFailure = displayStatus === 'failed' && runtime?.errorCode === 'HUA_TASK_DOWNLOAD_FAILED'
  const isSaveFailure = displayStatus === 'failed' && runtime?.errorCode === 'HUA_FLOW_STORAGE_FAILED'

  const media = isVideo || nodeType === 'image_generation'
  const refused = media && displayStatus === 'failed' ? rejection(runtime?.errorCode) : undefined
  const personBlocked = isVideo && refused === 'personRejected' && !!runtime?.runId && !runtime.cloudDisplay
  const offerReview = personBlocked && reviewStatus !== 'unsupported'
  const canReview = reviewStatus === 'ready'
  const review = displayStatus === 'queued' && runtime?.modelDisplay?.review
  const showDownstreamButton = isStale && hasDownstream && typeof flows?.runDownstream === 'function'
  const cloud = runtime?.cloudDisplay
  const phase = cloud?.phase
  const blocked = Boolean(cloud?.pause) || phase === 'expired'
  const needsQuote = flows && !blocked && !isDownloadFailure && !isSaveFailure && (isStale || displayStatus === 'unknown'
    || displayStatus === 'skipped' || (displayStatus === 'failed' && (!refused || offerReview)))
  const single = useMemo(() => needsQuote && nodes ? nodes.filter(node => node.id === nodeId) : [], [needsQuote, nodes, nodeId])
  const downstream = useMemo(() => showDownstreamButton && nodes && edges
    ? downstreamNodes(nodeId, nodes, edges) : [], [showDownstreamButton, nodeId, nodes, edges])
  const price = useRunPrice(pricing, single, t)
  const downstreamPrice = useRunPrice(pricing, downstream, t, edges)

  if ((!displayStatus && !isStale) || !runtime) return null

  const hint = cloud?.pause ?? (phase === 'succeeded' || phase === 'cancelled' || phase === 'failed' || phase === 'unknown' ? undefined : phase)
  const modelPaused = generationPause(runtime)
  const paused = Boolean(cloud?.pause) || modelPaused
  const guidance = modelPaused ? t(modelPaused) : hint && t(`cloudHint_${hint}`)
  const label = review ? `${t('reviewProgress')} ${review.ready}/${review.total}` : cloud
    ? `${t('sourceCloud')} · ${modelPaused ? t('statusPaused') : t(`cloud_${cloud.phase}`)}`
    : displayStatus && `${runtime.byok ? t('sourceOwn') + ' · ' : ''}${modelPaused && active ? t('statusPaused') : badgeLabel(displayStatus, t)}`
  const canRetry = !blocked && Boolean(flows) && !runtime.uploadingMedia && runStateSync === 'ready' && !retrying
  const progressValue = active
    ? review ? clampProgress(100 * review.ready / review.total) : (runtime.progress !== undefined ? clampProgress(runtime.progress) : DEFAULT_STAGE_PROGRESS[displayStatus])
    : undefined

  const triggerRetry = async (confirmUnknownFirst: boolean, mode: 'single' | 'downstream' = 'single'): Promise<void> => {
    const estimate = mode === 'downstream' ? downstreamPrice : price
    if (!flows || !canRetry || !estimate.ready()) return
    setRetryError(undefined)
    if (mode === 'single' && isDownloadFailure) {
      if (!flows.retryDownload) {
        setRetryError(localizeGenerationError('HUA_TASK_DOWNLOAD_RECOVERY_UNAVAILABLE', t, isVideo))
        return
      }
      setRetrying(true)
      try {
        await flows.retryDownload({
          nodeId,
          ...(runtime.runId !== undefined ? { runId: runtime.runId } : {}),
        })
      } catch (error) {
        setRetryError(localizeGenerationError(error, t, isVideo))
      } finally {
        setRetrying(false)
      }
      return
    }
    if (mode === 'single' && isSaveFailure) {
      if (!flows.retrySave) {
        setRetryError(localizeGenerationError('HUA_FLOW_STORAGE_FAILED', t, isVideo))
        return
      }
      setRetrying(true)
      try {
        await flows.retrySave({
          nodeId,
          ...(runtime.runId !== undefined ? { runId: runtime.runId } : {}),
        })
      } catch (error) {
        setRetryError(localizeGenerationError(error, t, isVideo))
      } finally {
        setRetrying(false)
      }
      return
    }
    setRetrying(true)
    try {
      if (confirmUnknownFirst) {
        flows.confirmUnknown?.({
          nodeId,
          ...(runtime.runId !== undefined ? { runId: runtime.runId } : {}),
        })
      }
      if (mode === 'downstream' && flows.runDownstream) {
        await flows.runDownstream({ nodeId })
      } else {
        await flows.run({ nodeId, ...(offerReview && runtime.runId && { reviewRetry: runtime.runId }) })
      }
    } catch (error) {
      setRetryError(localizeGenerationError(error, t, isVideo))
    } finally {
      setRetrying(false)
    }
  }

  const handleRetryClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    if (!canRetry) return
    if (offerReview && !canReview && pricing.billing) {
      pricing.billing.openModels()
      return
    }
    if (displayStatus === 'unknown' && !runtime.unknownConfirmed) {
      setConfirmMode('single')
      setConfirmOpen(true)
      return
    }
    void triggerRetry(false, 'single')
  }

  const handleRerunDownstreamClick = (event: React.MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    if (!canRetry || !flows?.runDownstream) return
    if (displayStatus === 'unknown' && !runtime.unknownConfirmed) {
      setConfirmMode('downstream')
      setConfirmOpen(true)
      return
    }
    void triggerRetry(false, 'downstream')
  }

  const handleConfirmUnknownRetry = (event: React.SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault()
    event.stopPropagation()
    setConfirmOpen(false)
    void triggerRetry(true, confirmMode)
  }

  const errorSummary = personBlocked && !offerReview ? t('reviewNotSupported') : offerReview ? t(canReview ? 'reviewHint' : 'reviewMissing') : refused ? t(refused === 'personRejected' ? 'editRejectedPerson' : 'editRejectedPrompt') : retryError
    ?? reviewFailureText(runtime.errorCode, runtime.error, t)
    ?? (runtime.errorCode
      ? localizeGenerationError(runtime.errorCode, t, isVideo)
      : runtime.error || t(isVideo ? 'videoFailed' : 'taskError'))

  const skippedSummary = runtime.errorCode
    ? localizeGenerationError(runtime.errorCode, t, isVideo)
    : t('skippedDetail')

  const staleSummary = retryError ?? staleText
  const localOnly = stoppedLocally(runtime)
  const coversNode = media && (active || localOnly || displayStatus === 'failed')
  const showStatusBar = displayStatus !== undefined && displayStatus !== 'succeeded' && (displayStatus !== 'cancelled' || localOnly)

  const unknownDialog = confirmOpen && displayStatus === 'unknown' ? (
    <div
      className={css.unknownDialogBackdrop}
      onClick={event => {
        event.stopPropagation()
        setConfirmOpen(false)
      }}
    >
      <div
        className={css.unknownDialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`unknown-retry-title-${nodeId}`}
        aria-describedby={`unknown-retry-body-${nodeId}`}
        data-testid="unknown-retry-dialog"
        onClick={event => { event.stopPropagation() }}
      >
        <header className={css.unknownDialogTitle}>
          <strong id={`unknown-retry-title-${nodeId}`}>{t('unknownConfirmTitle')}</strong>
          <CloseButton label={t('close')} onClick={dismiss} />
        </header>
        <p id={`unknown-retry-body-${nodeId}`} className={css.unknownDialogBody}>
          {t('unknownConfirmBody')}
        </p>
        <form className={css.unknownDialogActions} onSubmit={handleConfirmUnknownRetry}>
          <Button data-testid="unknown-retry-cancel" onClick={dismiss}>{t('cancel')}</Button>
          <Button
            variant="primary"
            data-testid="unknown-retry-confirm"
            disabled={!canRetry || !(confirmMode === 'downstream' ? downstreamPrice : price).ready()}
            type="submit"
          >
            {t('unknownConfirmAction')}
          </Button>
        </form>
      </div>
    </div>
  ) : null

  return (
    <>
      <div
        className={css.runBadgeAnchor}
        data-node-run-badge="true"
        data-testid="node-run-badge"
        data-run-status={displayStatus}
        data-stale={isStale ? 'true' : undefined}
      >
        {(active || displayStatus === 'failed') && (
          <span className={css.runBadge} data-run-status={displayStatus}>
            <span
              className={active && !paused ? css.runBadgeSpinner : css.runBadgeDot}
              data-run-status={displayStatus}
              aria-hidden="true"
            />
            <span>{label}</span>
          </span>
        )}
        {isStale && (
          <span
            className={css.staleBadge}
            role="status"
            data-testid="node-stale-badge"
            data-stale="true"
            title={staleText}
          >
            <span className={css.staleBadgeDot} aria-hidden="true" />
            <span>{uploadUpdated ? staleText : t('staleBadge')}</span>
          </span>
        )}
      </div>

      {(showStatusBar || isStale) && (
        <div className={css.runOverlayStack}
          data-media-overlay={coversNode ? 'true' : undefined}>
          {showStatusBar && (
            <div
              className={css.runStatusBar}
              role={displayStatus === 'failed' || displayStatus === 'unknown' ? 'alert' : 'status'}
              data-cloud={cloud ? 'true' : undefined}
              data-refused={refused}
              data-node-run-bar="true"
              data-testid="node-run-bar"
              data-run-status={displayStatus}
              onClick={event => { if (!coversNode) event.stopPropagation() }}
            >
              {media && active && !paused && <span aria-hidden="true" className={css.runBadgeSpinner} />}
              {active && (cloud || runtime.byok) && <strong>{label}</strong>}
              {localOnly && <span>{t('pollingStopped')}</span>}
              {active && guidance && <span>{guidance}</span>}
              {media && displayStatus === 'failed' && <>
                {refused ? <IconShieldOutlineRegular size={18} aria-hidden="true" /> : <IconWarningOutlineRegular size={18} aria-hidden="true" />}
                <strong>{cloud ? label : t(refused ?? 'generationFailed')}</strong>
              </>}
              {active && !paused && progressValue !== undefined && (
                <div className={css.runProgressRow}>
                  {(!(cloud || runtime.byok) || runtime.progress !== undefined) && <div className={css.runProgressMeta}>
                    {!(cloud || runtime.byok) && <span className={css.runBarText}>{label}</span>}
                    {runtime.progress !== undefined && (
                      <span className={css.runProgressPercent} data-testid="node-run-progress-percent">
                        {progressValue}%
                      </span>
                    )}
                  </div>}
                  <div
                    className={css.runProgressTrack}
                    role="progressbar"
                    aria-label={label}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progressValue}
                    data-testid="node-run-progress"
                  >
                    <div
                      className={css.runProgressFill}
                      data-run-status={displayStatus}
                      data-indeterminate={!review && runtime.progress === undefined ? 'true' : 'false'}
                      style={{ width: `${progressValue}%` }}
                    />
                  </div>
                </div>
              )}

              {!isStale && <RunEstimate price={price} t={t} />}
              {displayStatus === 'failed' && (
                <div className={css.runBarRow}>
                  <span className={css.runBarText} data-testid="node-run-error-summary" title={retryError ?? guidance ?? errorSummary}>
                    {retryError ?? guidance ?? errorSummary}
                  </span>
                  {flows && !blocked && (!refused || offerReview) && (
                    <button
                      type="button"
                      className={css.runBarAction}
                      data-testid="node-run-retry-button"
                      data-action="retry-run"
                      disabled={!canRetry || !price.ready()}
                      onClick={handleRetryClick}
                    >
                      {t(offerReview ? canReview ? 'reviewRetry' : 'reviewConfigure' : isDownloadFailure ? 'retrieveAgain' : 'retryRun')}
                    </button>
                  )}
                </div>
              )}

              {displayStatus === 'skipped' && (
                <div className={css.runBarRow}>
                  <span className={css.runBarText} data-testid="node-run-skipped-summary" title={skippedSummary}>
                    {skippedSummary}
                  </span>
                  {flows && (
                    <button
                      type="button"
                      className={css.runBarAction}
                      data-testid="node-run-retry-button"
                      data-action="retry-run"
                      disabled={!canRetry || !price.ready()}
                      onClick={handleRetryClick}
                    >
                      {t('retryRun')}
                    </button>
                  )}
                </div>
              )}

              {displayStatus === 'unknown' && (
                <div className={css.runBarRow}>
                  <span className={css.runBarText} data-testid="node-run-unknown-summary" title={retryError ?? guidance ?? t('unknownConfirmBody')}>
                    {retryError ?? guidance ?? t('unknownConfirmBody')}
                  </span>
                  {flows && (
                    <button
                      type="button"
                      className={css.runBarAction}
                      data-testid="node-run-unknown-retry-button"
                      data-action="open-unknown-confirm"
                      disabled={!canRetry || !price.ready()}
                      onClick={handleRetryClick}
                    >
                      {t('retryRun')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {isStale && (
            <div
              className={css.staleStatusBar}
              role="status"
              data-node-stale-bar="true"
              data-testid="node-stale-bar"
              onClick={event => { event.stopPropagation() }}
            >
              <span className={css.staleReason} data-testid="node-stale-reason" title={staleSummary}>
                {staleSummary}
              </span>
              {flows && (
                <div className={css.staleActions}>
                  <span className={css.rerunPrice}>
                    <button
                      type="button"
                      className={css.staleActionPrimary}
                      data-testid="node-stale-rerun-button"
                      data-action="rerun-node"
                      disabled={!canRetry || !price.ready()}
                      onClick={handleRetryClick}
                    >
                      {t('rerunNode')}
                    </button>
                    <RunEstimate price={price} t={t} />
                  </span>
                  {showDownstreamButton && (
                    <span className={css.rerunPrice}>
                      <button
                        type="button"
                        className={css.staleActionSecondary}
                        data-testid="node-stale-rerun-downstream-button"
                        data-action="rerun-downstream"
                        disabled={!canRetry || !downstreamPrice.ready()}
                        onClick={handleRerunDownstreamClick}
                      >
                        {t('rerunDownstream')}
                      </button>
                      <RunEstimate price={downstreamPrice} t={t} />
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {unknownDialog && (typeof document !== 'undefined' ? createPortal(unknownDialog, document.body) : unknownDialog)}
    </>
  )
})
