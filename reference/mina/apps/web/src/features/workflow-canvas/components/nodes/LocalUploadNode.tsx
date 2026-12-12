/** Shared local-media source: select/drag the preview, replace explicitly. */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Check, FileUp, Library, Loader2, LogOut, Maximize2, Play, RefreshCw } from 'lucide-react'
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'
import { NodeToolbar, Position, type NodeProps, useUpdateNodeInternals } from '@xyflow/react'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { MediaImage } from '../../../../components/media/MediaImage'
import { MediaVideo } from '../../../../components/media/MediaVideo'
import { formatFullscreenMediaTime } from '../../../../components/media/FullscreenMediaViewer'
import { mediaNodeAspectFromDimensions } from '../../domain/media-node-aspect'
import type { LocalUploadFlowNode } from '../../domain/flow-types'
import { useCanvasStore } from '../../store/canvas-store'
import { useCanvasUiStore } from '../../store/canvas-ui-store'
import { useCanvasCanEdit } from '../../store/canvas-permissions-store'
import { useFullscreenMediaViewerStore } from '../../media/fullscreen-media-viewer-store'
import { formatUploadBytes, startLocalMediaUpload, useLocalMediaUploadStore } from '../../media/local-media-upload'
import { setLocalUploadPickerTarget, useMediaUploadPolicy } from '../../react-flow/use-canvas-media-import'
import { selectWorkflowCanvasNodes } from '../../store/canvas-selection-actions'
import { WorkflowNodeHandles } from './WorkflowNodeHandles'
import { StructuralNodeToolbarButton } from './StructuralNodeToolbarButton'
import { NodeAssetContextMenu } from '../../assets/NodeAssetContextMenu'

const previewClassName = 'mina-wc-media-preview nopan nowheel relative grid w-full flex-none place-items-center overflow-hidden rounded-md border border-border bg-surface-container-high p-0 text-foreground-quaternary transition-colors hover:border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)'
const mediaClassName = 'pointer-events-none absolute inset-0 size-full object-contain'

const LocalUploadNodeView = memo(function LocalUploadNodeView({ data, id, parentId, selected }: NodeProps<LocalUploadFlowNode>) {
  const m = useMessages()
  const canEdit = useCanvasCanEdit()
  const inputRef = useRef<HTMLInputElement>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [previewFailed, setPreviewFailed] = useState(false)
  const updateNodeInternals = useUpdateNodeInternals()
  const pending = useLocalMediaUploadStore(state => state.byNodeId[id])
  const policy = useMediaUploadPolicy()
  const media = data.media
  const uploading = Boolean(pending && pending.status !== 'failed')
  const frame = useMemo(() => mediaNodeAspectFromDimensions(
    media.width ?? (!media.mediaObjectId ? pending?.dimensions.width : undefined),
    media.height ?? (!media.mediaObjectId ? pending?.dimensions.height : undefined),
  ), [media.mediaObjectId, media.width, media.height, pending?.dimensions.width, pending?.dimensions.height])
  const nodeStyle = useMemo(() => ({
    '--mina-wc-media-node-aspect': frame.cssRatio,
    '--mina-wc-media-node-handle-center-y': `${frame.height / 2}px`,
    width: frame.width,
  }) as CSSProperties, [frame])
  const resource = useMemo<NodeOutputResource | undefined>(() => media.mediaObjectId && media.kind ? {
    id: `local:${media.mediaObjectId}`, index: 0, kind: media.kind, mediaObjectId: media.mediaObjectId,
    role: media.kind === 'video' ? 'reference_video' : 'reference_image', url: `mina://media/${media.mediaObjectId}`,
  } : undefined, [media.mediaObjectId, media.kind])
  const title = media.name ?? data.title
  const connected = useCanvasStore(state => state.edges.some(edge => edge.source === id))
  const accept = connected && media.kind ? `${media.kind}/*` : 'image/*,video/*'
  const choose = () => {
    if (!canEdit || uploading) return
    setLocalUploadPickerTarget(id)
    inputRef.current?.click()
  }
  const view = () => {
    if (resource) useFullscreenMediaViewerStore.getState().open({ nodeId: id, resource, title })
  }
  const enter = () => { clearTimeout(hoverTimer.current); setHovered(true) }
  const leave = () => { hoverTimer.current = setTimeout(() => setHovered(false), 180) }

  useEffect(() => () => clearTimeout(hoverTimer.current), [])
  useEffect(() => { setPreviewFailed(false) }, [media.mediaObjectId])
  useEffect(() => {
    updateNodeInternals(id)
    const animationFrame = requestAnimationFrame(() => updateNodeInternals(id))
    return () => cancelAnimationFrame(animationFrame)
  }, [frame.cssRatio, id, media.mediaObjectId, updateNodeInternals])

  // Recover old uploads without dimensions. Persist on the source node so reloads,
  // collaboration, layout and handles all agree, without replacing a newer upload.
  const recoverDimensions = useCallback((width: number, height: number, durationSeconds?: number) => {
    if (!canEdit || !media.mediaObjectId || width <= 0 || height <= 0) return
    const canvas = useCanvasStore.getState()
    const node = canvas.nodes.find(node => node.id === id)
    if (node?.data.nodeType !== 'local_upload' || node.data.config.mediaObjectId !== media.mediaObjectId) return
    const config = node.data.config
    if (config.width && config.height && (config.kind !== 'video' || config.durationSeconds !== undefined)) return
    canvas.setLocalUploadMedia(id, { ...config, width, height,
      ...(durationSeconds !== undefined && Number.isFinite(durationSeconds) && durationSeconds >= 0 ? { durationSeconds } : {}) })
  }, [canEdit, id, media.mediaObjectId])

  const status = pending?.status === 'queued' ? m.workflow_canvas_local_upload_queued()
    : pending?.status === 'processing' ? m.workflow_canvas_local_upload_processing()
    : `${m.workflow_canvas_uploading()}${pending?.percent ? ` ${pending.percent}%` : ''}`
  const info = [media.width && media.height ? `${media.width} × ${media.height}` : undefined,
    media.kind === 'video' && media.durationSeconds !== undefined ? formatFullscreenMediaTime(media.durationSeconds) : undefined,
  ].filter(Boolean).join(' · ')
  const replaceLabel = connected ? m.workflow_canvas_local_upload_replace_connected()
    : media.kind === 'video' ? m.workflow_canvas_local_upload_replace_video() : m.workflow_canvas_local_upload_replace_image()

  return <NodeAssetContextMenu nodeId={id} resource={resource} title={title}>
    {({ save, canSave, saved }) => <article
      className="mina-wc-node mina-wc-media-node relative flex origin-center flex-col overflow-visible bg-transparent p-0"
      style={nodeStyle} onMouseEnter={enter} onMouseLeave={leave}
      onFocusCapture={() => setFocused(true)} onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false)
      }}>
      <WorkflowNodeHandles source={Boolean(resource)} target={false} />
      <input accept={accept} hidden data-mina-canvas-ignore="true" disabled={!canEdit || uploading}
        onChange={event => {
          const file = event.target.files?.[0]
          if (file) {
            setLocalUploadPickerTarget(undefined)
            startLocalMediaUpload(id, file, m, policy.data?.maxBytes)
          }
          event.target.value = ''
        }} ref={inputRef} tabIndex={-1} type="file" />
      <NodeToolbar isVisible={Boolean(resource && (selected || hovered || focused))} position={Position.Top} offset={10}
        className="nodrag nopan nowheel pt-2 pb-3" onMouseEnter={enter} onMouseLeave={leave}
        onFocusCapture={() => setFocused(true)} onBlurCapture={() => setFocused(false)}>
        <div className="flex h-9 items-center gap-1 rounded-md border border-border bg-surface-container-lowest px-1.5 shadow-floating" data-mina-canvas-ignore="true">
          <StructuralNodeToolbarButton icon={Maximize2} label={m.workflow_canvas_view_fullscreen()} onClick={view} />
          <StructuralNodeToolbarButton icon={saved ? Check : Library} label={saved ? m.canvas_assets_saved() : m.canvas_assets_save_menu()} disabled={!canSave} onClick={save} />
          {canEdit ? <StructuralNodeToolbarButton icon={RefreshCw} label={replaceLabel} disabled={uploading} onClick={choose} /> : null}
          {canEdit && parentId ? <StructuralNodeToolbarButton icon={LogOut} label={m.workflow_canvas_detach_from_group()}
            onClick={() => useCanvasStore.getState().detachGraphNodes([id])} /> : null}
        </div>
      </NodeToolbar>
      <div className="relative" onDragOver={event => {
        if (canEdit && !resource && event.dataTransfer.types.includes('Files')) setDragging(true)
      }} onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
      }} onDrop={() => setDragging(false)}>
        <button aria-label={resource ? m.workflow_canvas_local_upload_preview({ name: title }) : m.workflow_canvas_local_upload_choose()}
          aria-busy={uploading} className={cn(previewClassName,
            selected && 'border-foreground ring-2 ring-foreground shadow-none', dragging && 'border-primary ring-2 ring-primary')}
          data-local-media-preview="true"
          onPointerDown={() => selectWorkflowCanvasNodes([id])}
          onClick={event => {
            useCanvasUiStore.getState().closeNodePanel()
            if (!resource) choose()
            else if (event.detail === 0) view()
          }}
          onDoubleClick={event => { if (resource) { event.stopPropagation(); view() } }}
          style={{ aspectRatio: frame.cssRatio }} type="button">
          {resource?.kind === 'image' ? <MediaImage alt={title} className={mediaClassName} decoding="async" draggable={false} loading="lazy"
            onLoad={event => recoverDimensions(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)}
            onError={() => setPreviewFailed(true)} source={{ type: 'media', media: resource }} /> : null}
          {resource?.kind === 'video' ? <MediaVideo className={mediaClassName} muted playsInline preload="metadata" resource={resource}
            onLoadedMetadata={event => recoverDimensions(event.currentTarget.videoWidth, event.currentTarget.videoHeight, event.currentTarget.duration)}
            onError={() => setPreviewFailed(true)} /> : null}
          {!resource && pending ? (pending.file.type.startsWith('video/')
            ? <video className={mediaClassName} muted playsInline preload="metadata" src={pending.previewUrl} />
            : <img alt={pending.file.name} className={mediaClassName} draggable={false} src={pending.previewUrl} />) : null}
          {!resource && !pending ? <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-5 text-center">
            <FileUp aria-hidden className="size-6" /><span className="text-sm font-medium">{m.workflow_canvas_local_upload_empty()}</span>
            <span className="text-xs leading-5">{canEdit ? m.workflow_canvas_local_upload_hint() : m.workflow_canvas_local_upload_readonly()}</span>
            {policy.data ? <span className="text-micro">{m.workflow_canvas_local_upload_limit({ size: formatUploadBytes(policy.data.maxBytes) })}</span> : null}
          </span> : null}
          {previewFailed ? <span className="absolute inset-0 grid place-items-center bg-surface-container-high px-4 text-xs">{m.workflow_canvas_preview_unavailable()}</span> : null}
        </button>
        {resource?.kind === 'video' && !previewFailed ? <HoverTooltip label={m.workflow_canvas_play_video()}>
          <button aria-label={m.workflow_canvas_play_video()} className="nodrag nopan absolute left-1/2 top-1/2 grid size-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80"
            data-mina-canvas-ignore="true" onPointerDown={event => event.stopPropagation()}
            onClick={event => { event.stopPropagation(); view() }} type="button"><Play aria-hidden size={20} /></button>
        </HoverTooltip> : null}
        {uploading ? <div className="pointer-events-none absolute inset-x-2 bottom-2 flex items-center gap-2 rounded-md bg-popover/95 px-3 py-2 text-xs text-foreground shadow-floating" role="status" aria-live="polite">
          <Loader2 aria-hidden className="size-4 animate-spin" /><span>{status}</span>
          {pending ? <span className="truncate text-muted-foreground">{pending.file.name}</span> : null}
        </div> : null}
      </div>
      {resource ? <div className="mt-2 flex min-w-0 items-center gap-2 text-micro text-muted-foreground">
        <HoverTooltip className="min-w-0 flex-1" label={[title, info].filter(Boolean).join(' · ')}><span className="min-w-0 truncate">{title}</span></HoverTooltip>
        <span className="shrink-0 tabular-nums">{info}</span>
      </div> : null}
      {pending?.status === 'failed' ? <div className="nodrag nopan mt-2 flex items-start gap-2 text-xs" data-mina-canvas-ignore="true">
        <span className="min-w-0 flex-1 text-destructive" role="alert">{pending.error}</span>
        {canEdit ? <button type="button" className="shrink-0 text-primary hover:underline"
          onClick={() => startLocalMediaUpload(id, pending.file, m, policy.data?.maxBytes)}>{m.workflow_canvas_agent_retry()}</button> : null}
      </div> : null}
    </article>}
  </NodeAssetContextMenu>
})

export function LocalUploadNode(props: NodeProps<LocalUploadFlowNode>) {
  return <LocalUploadNodeView {...props} />
}
