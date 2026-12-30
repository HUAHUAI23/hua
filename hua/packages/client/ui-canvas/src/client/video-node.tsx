import { generationPause, useVideoPoster } from '@hua/ui-kit/client'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { type CanvasNode, type NodeMediaView } from '@hua/contracts'
import type { MediaObjectId } from '@hua/ids'
import { IconTriangleRightFillRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { resolveNodeHandles } from './connection-policy.ts'
import { GenerationComposer, localizeGenerationError } from './generation-composer.tsx'
import { downstreamNodes, RunEstimate, useRunPrice } from './run-price.tsx'
import { generationReadiness } from './generation-readiness.ts'
import { type ModelParamValidationResult } from './model-params.ts'
import type { CanvasNodeUiProps, NodeUiDefinition } from './node-registry.ts'
import { isSettledNodeRunStatus, stoppedLocally } from './node-runtime.ts'
import { nodeSizes } from './node-size.ts'
import css from './surface.module.css'

type VideoParams = Extract<CanvasNode['data'], { nodeType: 'video_generation' }>['params']

const PROMPT_SUMMARY_LIMIT = 96

/** Resolve the currently selected output media ID, falling back to the latest version. */
export function resolveVideoMediaId(mediaView: NodeMediaView): MediaObjectId | undefined {
  const { selected, versions } = mediaView
  if (selected) {
    return versions.find(item => item.taskId === selected.taskId)?.mediaIds[selected.index]
  }
  return versions.at(-1)?.mediaIds[0]
}

function parseSeconds(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    const match = /^(\d+(?:\.\d+)?)\s*s?$/i.exec(trimmed)
    if (!match) return undefined
    const parsed = Number(match[1])
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

/** Format duration as M:SS from runtime durationMs or model params. */
export function formatVideoDuration(params: VideoParams, durationMs?: number): string | undefined {
  let totalSeconds: number | undefined
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
    totalSeconds = Math.round(durationMs / 1000)
  } else if (typeof params.durationMs === 'number' && Number.isFinite(params.durationMs) && params.durationMs >= 0) {
    totalSeconds = Math.round(params.durationMs / 1000)
  } else {
    const seconds = parseSeconds(params.duration) ?? parseSeconds(params.durationSeconds)
    if (seconds !== undefined) totalSeconds = Math.round(seconds)
  }
  if (totalSeconds === undefined) return undefined
  const minutes = Math.floor(totalSeconds / 60)
  const remainder = totalSeconds % 60
  return `${minutes}:${String(remainder).padStart(2, '0')}`
}

/** Collapse whitespace and truncate a prompt for canvas card display. */
export function summarizePrompt(prompt: string, maxLength = PROMPT_SUMMARY_LIMIT): string | undefined {
  const normalized = prompt.trim().replace(/\s+/g, ' ')
  if (!normalized) return undefined
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`
}

/** Canvas card for video_generation nodes showing poster, duration and Agent badge. */
export const VideoGenerationCard = memo(function VideoGenerationCard({
  id,
  node,
  selected,
  urlFor,
  t,
  models = [],
  runtime,
  runStateSync = 'ready',
  onRetryRunStateSync,
  onRefreshModels,
  validateParams,
  hasAttributionBadge,
  onOpenMedia,
  flows,
  billing,
  quoteNode,
  continuationPreview,
  continuationBusy,
  continuationStart,
  onLocateNode,
  nodes,
  edges,
}: CanvasNodeUiProps) {
  const [submitting, setSubmitting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [localCancellingRunId, setLocalCancellingRunId] = useState<string | undefined>(undefined)
  const [confirmedUnknownKey, setConfirmedUnknownKey] = useState<string | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const [schemaValidation, setSchemaValidation] = useState<{
    readonly key: string
    readonly result: ModelParamValidationResult
  } | undefined>(undefined)
  const activeNodeIdRef = useRef<typeof id | undefined>(id)
  activeNodeIdRef.current = id
  useEffect(() => () => {
    activeNodeIdRef.current = undefined
  }, [])
  const data = node.data.nodeType === 'video_generation' ? node.data : null
  const mediaId = data ? resolveVideoMediaId(data.mediaView) : undefined
  const posterUrl = mediaId ? urlFor(mediaId, 'poster') : undefined
  const poster = useVideoPoster(posterUrl)
  const tailFrameUrl = continuationPreview?.mediaId
    ? urlFor(continuationPreview.mediaId, 'tail_frame')
    : undefined

  const tailFrame = useVideoPoster(tailFrameUrl)
  const tailFrameFailed = tailFrame.status === 'fallback'

  useEffect(() => {
    setConfirmedUnknownKey(undefined)
    setSchemaValidation(undefined)
  }, [id])

  const paramsSignature = useMemo(() => JSON.stringify(data?.params ?? {}), [data?.params])
  const selectedModelOption = useMemo(
    () => (data?.model ? models.find(item => item.kind === 'video' && item.key === data.model) : undefined),
    [data?.model, models],
  )
  const schemaValidationKey = selectedModelOption && data ? `${selectedModelOption.key}:${paramsSignature}` : undefined

  useEffect(() => {
    if (!validateParams || !selectedModelOption || !data || !schemaValidationKey) {
      setSchemaValidation(undefined)
      return
    }
    let cancelled = false
    void Promise.resolve(validateParams(selectedModelOption.key, data.params))
      .then(result => {
        if (!cancelled) {
          setSchemaValidation({ key: schemaValidationKey, result })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSchemaValidation(undefined)
        }
      })
    return () => {
      cancelled = true
    }
  }, [validateParams, selectedModelOption, data, schemaValidationKey])

  const activeSchemaValidation = schemaValidation && schemaValidation.key === schemaValidationKey
    ? schemaValidation.result
    : null

  useEffect(() => {
    if (localCancellingRunId) {
      if (runtime?.runId === localCancellingRunId && runtime.status !== undefined && isSettledNodeRunStatus(runtime.status)) {
        setLocalCancellingRunId(undefined)
      } else if (runtime?.runId && runtime.runId !== localCancellingRunId && runtime.status !== undefined && !isSettledNodeRunStatus(runtime.status)) {
        setLocalCancellingRunId(undefined)
      }
    }
  }, [localCancellingRunId, runtime?.runId, runtime?.status])

  const readiness = useMemo(
    () => generationReadiness(node, models, activeSchemaValidation, nodes, edges),
    [activeSchemaValidation, node, models, nodes, edges],
  )

  const continuationMissing = continuationPreview && !continuationPreview.mediaId
  const canRunTogether = continuationMissing && !continuationBusy && flows?.runDownstream && continuationStart
  const chain = useMemo(() => canRunTogether && nodes && edges
    ? downstreamNodes(canRunTogether, nodes, edges, id) : [], [canRunTogether, nodes, edges, id])
  const price = useRunPrice({ billing, quoteNode }, chain, t, edges)
  if (!data || !readiness) return null

  const durationLabel = formatVideoDuration(data.params, runtime?.durationMs)
  const isError = Boolean(actionError) || runtime?.status === 'failed' || (!stoppedLocally(runtime) && Boolean(runtime?.error || runtime?.errorCode))
  const runtimeSettled = runtime?.status !== undefined && isSettledNodeRunStatus(runtime.status)
  const activeRunId = runtime?.runId
  const runtimeCancelling = runtime?.cancelling === true && !runtimeSettled
  const localCancelling = localCancellingRunId !== undefined
    && localCancellingRunId === activeRunId
    && !(runtime?.runId === localCancellingRunId && runtimeSettled)
  const isCancelling = cancelling || runtimeCancelling || localCancelling
  const modelPaused = generationPause(runtime)
  const busyStatus = isCancelling
    ? 'cancelling'
    : submitting || runtime?.submitting
      ? 'submitting'
      : runtime?.status !== undefined && !isSettledNodeRunStatus(runtime.status)
        ? runtime.status
        : undefined
  const state = isError ? 'error' : posterUrl ? 'ready' : 'empty'
  const isAgent = node.createdBy === 'agent'
  const runStateReady = runStateSync === 'ready'
  const unknownRunKey = runtime?.status === 'unknown' ? `${id}:${runtime.runId ?? 'unknown'}` : undefined
  const isUnknownUnconfirmed = Boolean(
    !busyStatus && unknownRunKey && !runtime?.unknownConfirmed && confirmedUnknownKey !== unknownRunKey,
  )
  const canSubmitChain = (!billing || chain.length > 0) && price.ready() && Boolean(flows) && !runtime?.uploadingMedia && runStateReady && !busyStatus && !isUnknownUnconfirmed && readiness.canRun
  const missingConnection = Boolean(flows) && Boolean(readiness.selectedModel) && !readiness.hasConnection
  const invalidParams = Boolean(flows) && Boolean(readiness.selectedModel) && readiness.hasConnection && (!readiness.paramsValid || readiness.mediaIssue)

  const errorMessage = actionError
    ?? (runtime?.errorCode ? localizeGenerationError(runtime.errorCode, t, true) : runtime?.error)
    ?? t('videoFailed')

  const handleConfirmUnknown = () => {
    if (!unknownRunKey) return
    setActionError(undefined)
    setConfirmedUnknownKey(unknownRunKey)
    flows?.confirmUnknown?.({
      nodeId: id,
      ...(runtime?.runId !== undefined ? { runId: runtime.runId } : {}),
    })
  }

  const handleRunTogether = async () => {
    if (!flows?.runDownstream || !continuationStart || !canSubmitChain || !price.ready()) return
    setActionError(undefined)
    setSubmitting(true)
    try {
      await flows.runDownstream({ nodeId: continuationStart, until: id })
    } catch (error) {
      if (activeNodeIdRef.current === id) setActionError(localizeGenerationError(error, t, true))
    } finally {
      if (activeNodeIdRef.current === id) setSubmitting(false)
    }
  }

  const handleQuickCancel = async () => {
    if (!flows || !activeRunId || isCancelling) return
    const targetId = id
    const runIdToCancel = activeRunId
    setActionError(undefined)
    setCancelling(true)
    try {
      await flows.cancel(runIdToCancel)
      if (activeNodeIdRef.current === targetId) {
        setLocalCancellingRunId(runIdToCancel)
      }
    } catch (error) {
      if (activeNodeIdRef.current === targetId) {
        setActionError(localizeGenerationError(error, t, true))
      }
    } finally {
      if (activeNodeIdRef.current === targetId) {
        setCancelling(false)
      }
    }
  }

  const posterContent = () => {
    if (!posterUrl || !mediaId) {
      return <div className={css.videoPlaceholder} data-testid="video-poster-placeholder">
        <span>{t(isError ? 'videoFailed' : 'videoEmpty')}</span>
      </div>
    }
    if (poster.status === 'fallback') {
      return <video className={css.videoPoster} src={urlFor(mediaId, 'original')} muted playsInline preload="auto"
        aria-label={data.title} />
    }
    return <>
      <img key={poster.key} className={css.videoPoster} src={posterUrl} alt={data.title}
        loading="lazy" decoding="async" draggable={false} data-loading={poster.status !== 'ready'}
        onLoad={poster.onLoad} onError={poster.onError} />
      {poster.status !== 'ready' && <span role="status" className={css.posterLoading}>{t('videoPosterLoading')}</span>}
    </>
  }

  const continuationTitle = continuationPreview?.sourceTitle ?? ''
  const continuationLabel = continuationPreview ? t('continuationOf', { node: continuationTitle }) : undefined
  const continuationThumb = tailFrameUrl && !tailFrameFailed ? (
    <img
      key={tailFrame.key}
      className={css.continuationThumb}
      src={tailFrameUrl}
      alt={continuationLabel ?? t('continuationTailFrame')}
      loading="lazy"
      decoding="async"
      draggable={false}
      onLoad={tailFrame.onLoad}
      onError={tailFrame.onError}
    />
  ) : (
    <div className={css.continuationThumbPlaceholder} data-testid="video-continuation-placeholder">
      <span>{tailFrameFailed ? '!' : '—'}</span>
    </div>
  )

  return (
    <article
      className={`${css.card} ${css.mediaCard}`}
      data-node-type="video_generation"
      data-selected={selected ? 'true' : 'false'}
      aria-label={data.title}
      data-state={state}
      data-agent={isAgent ? 'true' : 'false'}
      data-has-continuation={continuationPreview ? 'true' : 'false'}
    >
      {isAgent && !hasAttributionBadge && (
        <span className={css.staticAgentBadge} data-testid="video-agent-badge">{t('agentBadge')}</span>
      )}

      {continuationPreview && continuationLabel && (
        <div
          className={css.continuationPreview}
          data-testid="video-continuation-preview"
          data-continuation-source={continuationPreview.sourceNodeId}
          data-continuation-state={tailFrameUrl && !tailFrameFailed ? 'ready' : tailFrameFailed ? 'error' : 'waiting'}
        >
          <div className={css.continuationThumbFrame}>
            {onOpenMedia && continuationPreview.mediaId !== undefined && tailFrameUrl && !tailFrameFailed ? (
              (() => {
                const tailMediaId = continuationPreview.mediaId
                return (
                  <button
                    type="button"
                    className={css.continuationThumbButton}
                    aria-haspopup="dialog"
                    aria-label={continuationLabel}
                    onClick={event => {
                      event.stopPropagation()
                      onOpenMedia({
                        items: [{
                          mediaId: tailMediaId,
                          kind: 'image',
                          title: continuationLabel,
                          src: tailFrameUrl,
                        }],
                        index: 0,
                        source: 'canvas',
                      })
                    }}
                  >
                    {continuationThumb}
                  </button>
                )
              })()
            ) : continuationThumb}
          </div>
          <div className={css.continuationMeta}>
            {canRunTogether && <RunEstimate price={price} t={t} />}
            {canRunTogether ? (
              <button type="button" className={`nodrag nopan ${css.continuationAction}`} data-testid="video-continuation-run-together"
                title={t('continuationNoSource', { node: continuationTitle })} disabled={!canSubmitChain}
                onClick={event => {
                  event.stopPropagation()
                  void handleRunTogether()
                }}>
                {t('continuationRunTogether', { node: continuationTitle })}
              </button>
            ) : (
              <button type="button" className={`nodrag nopan ${css.continuationAction}`} data-testid="video-continuation-label"
                title={continuationBusy ? t('continuationWaitingHint', { node: continuationTitle }) : continuationLabel}
                disabled={!onLocateNode}
                onClick={event => {
                  event.stopPropagation()
                  onLocateNode?.(continuationPreview.sourceNodeId)
                }}>
                {continuationBusy ? t('continuationWaiting', { node: continuationTitle }) : continuationLabel}
              </button>
            )}
            {(tailFrameFailed || (continuationMissing && !continuationBusy && !canRunTogether)) && (
              <span className={css.continuationHint} data-testid="video-continuation-hint">
                {tailFrameFailed ? t('continuationTailFrameUnavailable') : t('continuationWaitingUpstream')}
              </span>
            )}
          </div>
        </div>
      )}

      <div className={css.videoPosterFrame}>
        {posterContent()}
        {/* Only the play button opens the viewer: a click elsewhere on the picture selects the node. */}
        {onOpenMedia && mediaId && (
          <button
            type="button"
            className={`nodrag nopan ${css.play} ${css.playButton}`}
            aria-haspopup="dialog"
            aria-label={data.title}
            onPointerDown={event => { event.stopPropagation() }}
            onClick={event => {
              event.stopPropagation()
              onOpenMedia({
                items: [{
                  mediaId,
                  kind: 'video',
                  title: data.title,
                  ...(posterUrl && poster.status === 'ready' ? { posterSrc: posterUrl } : {}),
                  ...(runtime?.durationMs !== undefined ? { durationMs: runtime.durationMs } : {}),
                }],
                index: 0,
                source: 'canvas',
              })
            }}
          >
            <IconTriangleRightFillRegular size={18} aria-hidden="true" />
          </button>
        )}
        {durationLabel && (
          <span className={css.durationBadge} data-testid="video-duration-badge">
            {durationLabel}
          </span>
        )}
      </div>

      <div className={css.videoActions}>
      {isUnknownUnconfirmed && (
        <div className={css.videoError} role="alert" data-testid="video-card-unknown-warning">
          {t('unknownRetryWarning')}
        </div>
      )}
      {isError && (
        <div className={css.videoError} role="alert" data-runtime-error={!actionError}>
          {errorMessage}
        </div>
      )}
      {!isError && !busyStatus && readiness.modelUnavailable && !mediaId && (
        <div className={css.videoError} role="alert" data-testid="video-card-model-unavailable">
          {t('modelUnavailable')}
        </div>
      )}
      {!isError && !busyStatus && missingConnection && (
        <div className={css.videoError} role="alert" data-testid="video-card-no-connection">
          {t('noConnection')}
        </div>
      )}
      {!isError && !busyStatus && missingConnection && onRefreshModels && (
        <button
          type="button"
          className={css.videoCancelButton}
          data-testid="video-card-recheck-connection"
          onClick={event => {
            event.stopPropagation()
            onRefreshModels()
          }}
        >
          {t('recheckConnection')}
        </button>
      )}
      {runStateSync === 'syncing' && !busyStatus && (
        <div className={css.videoStatus} role="status" data-testid="video-card-run-state-syncing">
          {t('syncingRunState')}
        </div>
      )}
      {runStateSync === 'failed' && (
        <div className={css.videoError} role="alert" data-testid="video-card-run-state-sync-failed">
          <span>{t('runStateSyncFailed')}</span>
          {onRetryRunStateSync && (
            <button
              type="button"
              className={css.videoCancelButton}
              data-testid="video-card-retry-run-state-sync"
              onClick={event => {
                event.stopPropagation()
                onRetryRunStateSync()
              }}
            >
              {t('retrySync')}
            </button>
          )}
        </div>
      )}
      {!isError && !busyStatus && invalidParams && (
        <div className={css.videoError} role="alert" data-testid="video-card-invalid-params">
          {t(readiness.mediaIssue ?? 'invalidParams').replace('{seconds}', String(readiness.selectedModel?.capabilities?.referenceDurationSeconds))}
        </div>
      )}
      {!isError && busyStatus && (
        <div className={css.videoStatus} role="status">
          {t(modelPaused ?? busyStatus)}
        </div>
      )}
      {flows && (busyStatus || isUnknownUnconfirmed) && (
        <div className={css.videoFooter}>
          {busyStatus ? (
            <button
              type="button"
              className={css.videoCancelButton}
              data-testid="video-card-cancel-button"
              disabled={!activeRunId || isCancelling || modelPaused === 'modelPendingReceipt' || modelPaused === 'modelCloudDownload'}
              onClick={event => {
                event.stopPropagation()
                void handleQuickCancel()
              }}
            >
              {t(modelPaused === 'modelAccepted' ? 'stopTracking' : 'cancel')}
            </button>
          ) : (
            <button
              type="button"
              className={css.videoCancelButton}
              data-testid="video-card-confirm-unknown-button"
              onClick={event => {
                event.stopPropagation()
                handleConfirmUnknown()
              }}
            >
              {t('confirmUnknownRetry')}
            </button>
          )}
        </div>
      )}
      </div>
    </article>
  )
})

/** Built-in NodeUiDefinition for video_generation canvas nodes. */
export const videoNodeDefinition: NodeUiDefinition = {
  type: 'video_generation',
  render: VideoGenerationCard,
  composer: GenerationComposer,
  defaultSize: nodeSizes.video_generation,
  handles: resolveNodeHandles,
}
