import { memo, useEffect, useRef } from 'react'
import { Film, Play } from 'lucide-react'
import { useNodeId } from '@xyflow/react'
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'

import { MediaImage } from '../../../../../components/media/MediaImage'
import { MediaVideo } from '../../../../../components/media/MediaVideo'
import { useMessages } from '../../../../../app/i18n-provider'
import { useActiveVideoStore } from '../../../media/active-video-store'
import { useFlowRenderStore } from '../../../render/flow-render-store'

interface VideoPosterPreviewProps {
  nodeVisible: boolean
  poster?: NodeOutputResource | undefined
  resource?: NodeOutputResource | undefined
}

const placeholderClassName = 'mina-wc-node-placeholder absolute inset-0 flex items-center justify-center bg-surface-container-high text-xs font-medium text-foreground-quaternary [&_svg]:opacity-70'
const nodeMediaClassName = 'mina-wc-node-media absolute inset-0 size-full object-cover'
export const videoPosterPreviewClassNames = {
  playButton: 'mina-wc-video-play-button nodrag nopan nowheel pointer-events-auto absolute z-10 flex size-9 items-center justify-center rounded-md border-0 bg-foreground/75 p-0 text-background shadow-sm transition-colors duration-150 hover:bg-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
  poster: 'mina-wc-video-poster absolute inset-0 flex size-full items-center justify-center bg-surface-container-high text-xs font-medium text-foreground-quaternary',
}
const posterImageClassName = 'absolute inset-0 size-full object-cover'

interface StopPropagationEvent {
  stopPropagation(): void
}

type PlayVideoNode = (nodeId: string) => void

export const activateVideoPosterPlayback = (
  event: StopPropagationEvent,
  nodeId: string | null | undefined,
  play: PlayVideoNode,
): void => {
  event.stopPropagation()
  if (nodeId) {
    play(nodeId)
  }
}

export const VideoPosterPreview = memo(function VideoPosterPreview({ nodeVisible, poster, resource }: VideoPosterPreviewProps) {
  const m = useMessages()
  const nodeId = useNodeId()
  const activeNodeId = useActiveVideoStore((state) => state.activeNodeId)
  const play = useActiveVideoStore((state) => state.play)
  const stop = useActiveVideoStore((state) => state.stop)
  const viewportMoving = useFlowRenderStore((state) => state.interaction.viewportMoving)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const resourceKey = resource?.id ?? resource?.url
  const mounted = Boolean(nodeId && activeNodeId === nodeId && nodeVisible)

  useEffect(() => {
    if (nodeId) {
      stop(nodeId)
    }
  }, [nodeId, resourceKey, stop])
  useEffect(() => {
    if (nodeId && !nodeVisible) {
      stop(nodeId)
    }
  }, [nodeId, nodeVisible, stop])
  useEffect(() => () => {
    if (nodeId) {
      stop(nodeId)
    }
  }, [nodeId, stop])
  useEffect(() => {
    if (nodeId && viewportMoving && videoRef.current?.paused) {
      stop(nodeId)
    }
  }, [nodeId, stop, viewportMoving])

  if (!resource || resource.kind !== 'video') {
    return <div className={placeholderClassName}>{m.workflow_canvas_no_poster_selected()}</div>
  }
  if (mounted) {
    return (
      <MediaVideo
        autoPlay
        className={nodeMediaClassName}
        controls
        fallback={<div className={placeholderClassName}>{m.workflow_canvas_preview_unavailable()}</div>}
        playsInline
        posterResource={poster}
        preload="metadata"
        ref={videoRef}
        resource={resource}
      />
    )
  }
  return (
    <div className={videoPosterPreviewClassNames.poster}>
      {poster ? (
        <MediaImage
          alt=""
          className={posterImageClassName}
          decoding="async"
          draggable={false}
          fallback={(
            <span className={placeholderClassName}>
              <Film aria-hidden="true" size={28} />
            </span>
          )}
          loading="lazy"
          source={{ type: 'media', media: poster }}
        />
      ) : (
        <span className={placeholderClassName}>
          <Film aria-hidden="true" size={28} />
        </span>
      )}
      <button
        className={videoPosterPreviewClassNames.playButton}
        aria-label={m.workflow_canvas_play_video()}
        onClick={(event) => {
          activateVideoPosterPlayback(event, nodeId, play)
        }}
        onPointerDown={(event) => event.stopPropagation()}
        type="button"
      >
        <Play aria-hidden="true" size={18} />
      </button>
    </div>
  )
})
