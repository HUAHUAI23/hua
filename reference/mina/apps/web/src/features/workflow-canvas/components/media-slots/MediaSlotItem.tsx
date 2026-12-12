import { FileAudio, FileText, ImageOff, Link2, LoaderCircle, Video, X } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import type { NodeMediaSlotItem as NodeMediaSlotItemType } from '@mina/contracts/modules/media'
import { isActiveTaskStatus, type NodeOutputResource } from '@mina/contracts/modules/tasks'
import { cn } from '@mina/ui/lib/utils'

import { MediaImage } from '../../../../components/media/MediaImage'
import { MediaVideo } from '../../../../components/media/MediaVideo'
import { useMessages } from '../../../../app/i18n-provider'
import { getMediaObject } from '../../api/media-queries'
import { getTask } from '../../api/workflow-queries'
import { mediaKeys, taskKeys } from '../../api/workflow-keys'
import { useCanvasNode } from '../../store/selectors'
import { resolveNodeOutputTaskView } from '../../media/resolve-node-task-view'
import { focusCanvasNode } from '../../react-flow/canvas-viewport-focus'
import { resolveNodeTaskStatus } from '../../media/node-task-status'
import { useNodeRuntimeStore } from '../../store/node-runtime-store'
import { frameOfShownVideo, resolveMediaViewResource, videoPosterResource } from '../../utils/media-view'

interface MediaSlotItemProps {
  dragHandleProps?: Record<string, unknown> | undefined
  isFirst?: boolean
  item: NodeMediaSlotItemType
  onRemove(): void
  showIndex?: boolean | undefined
  showRemove?: boolean | undefined
}

const isNodeOutput = (
  source: NodeMediaSlotItemType['source'],
): source is Extract<NodeMediaSlotItemType['source'], { type: 'node_output' }> => source.type === 'node_output'

const mediaFallback = (kind: 'audio' | 'file' | 'image' | 'video' | undefined) => {
  if (kind === 'video') return <Video size={14} />
  if (kind === 'audio') return <FileAudio size={14} />
  if (kind === 'file') return <FileText size={14} />
  return <Link2 size={14} />
}

const slotItemClassName = 'mina-wc-slot-item group relative block w-(--composer-media-width) select-none rounded-md bg-transparent touch-none hover:z-30 active:cursor-grabbing cursor-grab nodrag nowheel nopan'
const slotThumbClassName = 'mina-wc-slot-thumb relative flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-md bg-surface-container-high text-foreground-quaternary shadow-sm ring-1 ring-background'
const missingSlotThumbClassName = 'ring-destructive/45'
const slotIndexClassName = 'mina-wc-slot-index absolute top-1 left-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-foreground/75 px-1 text-micro font-semibold text-background'
const slotCloseClassName = 'mina-wc-slot-close pointer-events-none absolute -top-1.5 -right-1.5 z-40 flex size-4.5 cursor-pointer items-center justify-center rounded-full bg-foreground p-0 text-background opacity-0 hover:bg-foreground-secondary group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [&_svg]:size-2.5 [&_svg]:stroke-[2.5px]'
const slotImageClassName = 'size-full object-cover'
const slotLoadingClassName = 'animate-spin text-muted-foreground'
const slotDurationClassName = 'mina-wc-slot-duration pointer-events-none absolute right-1 bottom-1 rounded-sm bg-foreground/75 px-1 text-micro font-medium tabular-nums text-background'

const formatDuration = (seconds: number): string => {
  const total = Math.max(1, Math.round(seconds))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function MediaSlotItem({
  dragHandleProps,
  isFirst,
  item,
  onRemove,
  showIndex = true,
  showRemove = true,
}: MediaSlotItemProps) {
  const m = useMessages()
  const nodeOutputSource = isNodeOutput(item.source) ? item.source : undefined
  const sourceNode = useCanvasNode(nodeOutputSource?.nodeId ?? '')
  const sourceMediaView =
    sourceNode?.data.nodeType === 'image_generation' || sourceNode?.data.nodeType === 'video_generation'
      ? sourceNode.data.mediaView
      : undefined
  const sourceRuntime = useNodeRuntimeStore((state) => (nodeOutputSource ? state.byNodeId[nodeOutputSource.nodeId] : undefined))
  // What a run reads from the source node: its pin, else its latest output (docs/design/agent-plaza/37 §1).
  const sourceTaskView = resolveNodeOutputTaskView(sourceMediaView, sourceRuntime)
  // A source that selects a still of the shown video (a continuation's last frame) previews that still.
  const frameRole = nodeOutputSource?.resolve === 'current_media' ? nodeOutputSource.selector?.role : undefined
  const sourceTaskId = sourceTaskView.taskId
  const mediaObjectId = item.source.type === 'media_object' ? item.source.mediaObjectId : undefined
  const mediaQuery = useQuery({
    enabled: Boolean(mediaObjectId),
    queryFn: () => getMediaObject(mediaObjectId ?? ''),
    queryKey: mediaObjectId ? mediaKeys.detail(mediaObjectId) : mediaKeys.detail('pending'),
    staleTime: 30_000,
  })
  const taskQuery = useQuery({
    enabled: Boolean(sourceTaskId),
    queryFn: () => getTask(sourceTaskId ?? ''),
    queryKey: sourceTaskId ? taskKeys.detail(sourceTaskId) : taskKeys.detail('pending'),
    staleTime: 10_000,
  })
  const shownResource = resolveMediaViewResource(taskQuery.data?.item.output, sourceTaskView.isPinned ? sourceMediaView : undefined)
  const upstreamResource = frameRole === 'first_frame' || frameRole === 'last_frame' || frameRole === 'video_cover'
    ? frameOfShownVideo(taskQuery.data?.item.output, shownResource, frameRole)
    : shownResource
  const tailFrame = frameRole === 'last_frame' && nodeOutputSource ? {
    nodeId: nodeOutputSource.nodeId,
    title: sourceNode?.data.title ?? '',
    pinned: sourceTaskView.isPinned,
    offsetSeconds: typeof upstreamResource?.metadata?.tailOffsetSeconds === 'number' ? upstreamResource.metadata.tailOffsetSeconds : undefined,
    skipped: Array.isArray(upstreamResource?.metadata?.tailSkipped) ? upstreamResource.metadata.tailSkipped as string[] : [],
  } : undefined
  const skipText = (reason: string) => reason === 'fade_dark' ? m.workflow_canvas_tail_skip_fade() : reason === 'flash_bright' ? m.workflow_canvas_tail_skip_flash()
    : reason === 'blur' ? m.workflow_canvas_tail_skip_blur() : m.workflow_canvas_tail_skip_flat()
  const tailTitle = tailFrame ? [
    m.workflow_canvas_tail_frame_of({ node: tailFrame.title }),
    tailFrame.pinned ? m.workflow_canvas_tail_frame_pinned() : m.workflow_canvas_tail_frame_following(),
    tailFrame.offsetSeconds ? m.workflow_canvas_tail_frame_offset({ seconds: tailFrame.offsetSeconds.toFixed(1), reasons: tailFrame.skipped.map(skipText).join('、') }) : '',
  ].filter(Boolean).join(' · ') : undefined
  const upstreamStatus = resolveNodeTaskStatus({
    factsStatus: sourceRuntime?.status,
    serverStatus: taskQuery.data?.item.status,
  })
  const isUpstreamPending =
    item.source.type === 'node_output' &&
    Boolean(sourceTaskId) &&
    !upstreamResource &&
    (taskQuery.isLoading || isActiveTaskStatus(upstreamStatus))
  // A pinned media object that no longer resolves is a file the owner deleted:
  // the slot keeps its place and says so, because the reference is still valid
  // and restoring the file from storage settings brings the preview back.
  const isDeletedMedia = Boolean(mediaObjectId) && mediaQuery.isError
  const hasUpstreamMedia =
    !isDeletedMedia
    && (item.source.type !== 'node_output'
      || Boolean(sourceTaskId && (upstreamResource || isUpstreamPending || !taskQuery.isFetched)))
  const localPreviewSource =
    item.source.type === 'external_url' && item.source.kind === 'image'
      ? item.source
      : mediaQuery.data?.item.kind === 'image'
        ? { mediaObjectId: mediaQuery.data.item.id, url: mediaQuery.data.item.url }
        : upstreamResource?.kind === 'image'
          ? upstreamResource
          : undefined
  // The composer only mounts for the selected node, so a reference video costs one metadata
  // request here; it is never played. A generated upstream video shows its poster instead.
  const videoPoster = upstreamResource?.kind === 'video' ? videoPosterResource(taskQuery.data?.item.output, upstreamResource) : undefined
  const imageSource = localPreviewSource ?? videoPoster
  const videoPreviewSource: NodeOutputResource | undefined = imageSource ? undefined
    : item.source.type === 'external_url' && item.source.kind === 'video'
      ? { id: item.id, index: 0, kind: 'video', role: 'reference_video', url: item.source.url }
      : mediaQuery.data?.item.kind === 'video'
        ? { id: mediaQuery.data.item.id, index: 0, kind: 'video', mediaObjectId: mediaQuery.data.item.id, role: 'reference_video', url: mediaQuery.data.item.url }
        : upstreamResource?.kind === 'video' ? upstreamResource : undefined
  const mediaKind =
    item.source.type === 'external_url' ? item.source.kind : mediaQuery.data?.item.kind ?? upstreamResource?.kind
  const durationSeconds = mediaKind === 'video' || mediaKind === 'audio' ? mediaQuery.data?.item.durationSeconds : undefined

  return (
    <article
      {...dragHandleProps}
      className={slotItemClassName}
      data-first={isFirst ? 'true' : undefined}
      data-loading={isUpstreamPending ? 'true' : undefined}
      data-mina-canvas-ignore="true"
      data-missing={hasUpstreamMedia ? undefined : 'true'}
      title={isDeletedMedia ? m.workflow_canvas_media_deleted() : tailTitle ?? m.workflow_canvas_drag_to_reorder()}
    >
      <div className={cn(slotThumbClassName, !hasUpstreamMedia && missingSlotThumbClassName)}>
        {imageSource ? (
          <MediaImage
            alt=""
            className={slotImageClassName}
            draggable={false}
            fallback={mediaFallback(mediaKind)}
            source={{ type: 'media', media: imageSource }}
          />
        ) : videoPreviewSource ? (
          <MediaVideo
            aria-hidden="true"
            className={cn(slotImageClassName, 'pointer-events-none')}
            disablePictureInPicture
            fallback={mediaFallback('video')}
            muted
            playsInline
            preload="metadata"
            resource={videoPreviewSource}
            tabIndex={-1}
          />
        ) : isUpstreamPending ? (
          <LoaderCircle className={slotLoadingClassName} size={14} />
        ) : hasUpstreamMedia ? (
          mediaFallback(mediaKind)
        ) : (
          <ImageOff size={14} />
        )}
        {durationSeconds ? <span className={slotDurationClassName}>{formatDuration(durationSeconds)}</span> : null}
        {showIndex ? <span className={slotIndexClassName}>{item.order + 1}</span> : null}
        {tailFrame ? (
          <button
            aria-label={m.workflow_canvas_tail_frame_locate()}
            className="absolute inset-x-1 bottom-1 truncate rounded-sm bg-foreground/75 px-1 text-left text-micro font-medium text-background hover:bg-foreground"
            onClick={(event) => { event.stopPropagation(); focusCanvasNode(tailFrame.nodeId) }}
            onPointerDown={(event) => event.stopPropagation()}
            type="button"
          >
            {m.workflow_canvas_tail_frame_badge()}{tailFrame.offsetSeconds ? ` −${tailFrame.offsetSeconds.toFixed(1)}s` : ''}
          </button>
        ) : null}
      </div>
      {showRemove ? (
        <button
          aria-label={m.workflow_canvas_remove()}
          className={slotCloseClassName}
          onClick={(event) => {
            event.stopPropagation()
            onRemove()
          }}
          onPointerDown={(event) => event.stopPropagation()}
          type="button"
        >
          <X aria-hidden="true" size={10} />
        </button>
      ) : null}
    </article>
  )
}
