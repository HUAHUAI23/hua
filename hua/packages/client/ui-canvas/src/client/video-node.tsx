import { memo, useEffect, useState } from 'react'
import { Position } from '@xyflow/react'
import { isSettledGenTaskStatus, type CanvasNode, type NodeMediaView } from '@hua/contracts'
import type { MediaObjectId } from '@hua/ids'
import type { CanvasNodeUiProps, HandleSpec, NodeUiDefinition } from './node-registry.ts'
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

/** Canvas card for video_generation nodes showing poster, duration, model, prompt summary and Agent badge. */
export const VideoGenerationCard = memo(function VideoGenerationCard({
  node,
  selected,
  urlFor,
  t,
  runtime,
  hasAttributionBadge,
  onOpenMedia,
}: CanvasNodeUiProps) {
  const [posterFailed, setPosterFailed] = useState(false)
  const data = node.data.nodeType === 'video_generation' ? node.data : null
  const mediaId = data ? resolveVideoMediaId(data.mediaView) : undefined
  const posterUrl = mediaId ? urlFor(mediaId, 'poster') : undefined

  useEffect(() => {
    setPosterFailed(false)
  }, [posterUrl])

  if (!data) return null

  const durationLabel = formatVideoDuration(data.params, runtime?.durationMs)
  const promptSummary = summarizePrompt(data.prompt)
  const isError = runtime?.status === 'failed' || Boolean(runtime?.error)
  const busyStatus = runtime?.status !== undefined && !isSettledGenTaskStatus(runtime.status)
    ? runtime.status
    : undefined
  const state = isError ? 'error' : posterUrl ? 'ready' : 'empty'
  const isAgent = node.createdBy === 'agent'
  const versionCount = data.mediaView.versions.length

  return (
    <article
      className={`${css.card} ${css.videoCard}`}
      data-node-type="video_generation"
      data-selected={selected ? 'true' : 'false'}
      data-state={state}
      data-agent={isAgent ? 'true' : 'false'}
    >
      <header className={css.videoHeader}>
        <strong className={css.videoTitle} title={data.title}>{data.title}</strong>
        {isAgent && !hasAttributionBadge && (
          <span className={css.staticAgentBadge} data-testid="video-agent-badge">
            {t('agentBadge')}
          </span>
        )}
      </header>

      <div className={css.videoPosterFrame}>
        {posterUrl && !posterFailed ? (
          onOpenMedia && mediaId ? (
            <button
              type="button"
              className={css.thumbButton}
              aria-haspopup="dialog"
              aria-label={data.title}
              onClick={event => {
                event.stopPropagation()
                onOpenMedia({
                  items: [{
                    mediaId,
                    kind: 'video',
                    title: data.title,
                    posterSrc: posterUrl,
                    ...(runtime?.durationMs !== undefined ? { durationMs: runtime.durationMs } : {}),
                  }],
                  index: 0,
                  source: 'canvas',
                })
              }}
            >
              <img
                className={css.videoPoster}
                src={posterUrl}
                alt={data.title}
                loading="lazy"
                decoding="async"
                draggable={false}
                onError={() => { setPosterFailed(true) }}
              />
            </button>
          ) : (
            <img
              className={css.videoPoster}
              src={posterUrl}
              alt={data.title}
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={() => { setPosterFailed(true) }}
            />
          )
        ) : (
          <div className={css.videoPlaceholder} data-testid="video-poster-placeholder">
            <span>
              {posterFailed
                ? t('videoPosterUnavailable')
                : isError
                  ? t('videoFailed')
                  : t('videoEmpty')}
            </span>
          </div>
        )}
        {durationLabel && (
          <span className={css.durationBadge} data-testid="video-duration-badge">
            {durationLabel}
          </span>
        )}
        {versionCount > 0 && (
          <span className={css.versionBadge} data-testid="video-version-badge">
            {t('versions')} {versionCount}
          </span>
        )}
      </div>

      <div className={css.videoMeta}>
        <span className={css.videoModel} data-testid="video-model-name">
          {data.model ?? t('noModelSelected')}
        </span>
      </div>

      <p className={promptSummary ? css.videoPrompt : css.videoPromptEmpty} data-testid="video-prompt-summary">
        {promptSummary ?? t('videoPromptEmpty')}
      </p>

      {isError && (
        <div className={css.videoError} role="alert">
          {runtime?.error || t('videoFailed')}
        </div>
      )}
      {!isError && busyStatus && (
        <div className={css.videoStatus} role="status">
          {t(busyStatus)}
        </div>
      )}
    </article>
  )
})

const VIDEO_HANDLES: HandleSpec[] = [
  { id: 'firstFrame', type: 'target', position: Position.Left, slot: 'firstFrame' },
  { id: 'lastFrame', type: 'target', position: Position.Left, slot: 'lastFrame' },
  { id: 'referenceImages', type: 'target', position: Position.Left, slot: 'referenceImages' },
  { id: 'referenceVideos', type: 'target', position: Position.Left, slot: 'referenceVideos' },
  { id: 'referenceAudios', type: 'target', position: Position.Left, slot: 'referenceAudios' },
  { id: 'output', type: 'source', position: Position.Right },
]

/** Built-in NodeUiDefinition for video_generation canvas nodes. */
export const videoNodeDefinition: NodeUiDefinition = {
  type: 'video_generation',
  render: VideoGenerationCard,
  defaultSize: { w: 300, h: 268 },
  handles: () => VIDEO_HANDLES,
}
