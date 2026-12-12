import { ArrowLeftRight } from 'lucide-react'
import type { MediaSlotName } from '@mina/contracts/modules/media'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { MediaSlotList, MediaSlotTabs } from '../../components/media-slots/MediaSlotList'
import { MediaSlotItem } from '../../components/media-slots/MediaSlotItem'
import { mediaSlotsForNodeType } from '../../domain/media-slot-policy'
import { supportsVideoInputMode } from '../../domain/video-input-policy'
import type { ClientModelSpec } from '../../forms/registry/client-model-registry'
import { useCanvasCanEdit } from '../../store/canvas-permissions-store'
import { useMediaTaskForm } from '../media-task-form'

const referenceSlots: MediaSlotName[] = ['referenceImages', 'referenceVideos', 'referenceAudios']
const tabClassName = 'mina-wc-slot-tab inline-flex min-h-8 flex-none items-center rounded-sm border-0 bg-transparent px-2 text-xs font-medium text-muted-foreground hover:bg-accent aria-pressed:bg-background aria-pressed:text-foreground disabled:opacity-50'

/** Mode and category controls stay in the existing single media toolbar. */
export function VideoInputTabs({ modelSpec }: { modelSpec: ClientModelSpec }) {
  const m = useMessages()
  const canEdit = useCanvasCanEdit()
  const { videoInput, composerId, mediaSlots } = useMediaTaskForm()
  if (!videoInput) return null
  const capabilities = modelSpec.mediaCapabilities
  return <div className="flex min-w-0 items-center gap-1 overflow-x-auto rounded-md bg-muted p-0.5" data-mina-canvas-ignore="true">
    <div aria-label={m.workflow_canvas_media_slot()} className="flex flex-none items-center gap-1" role="group">
      {(['frames', 'references'] as const).filter(mode => supportsVideoInputMode(capabilities, mode) || mode === videoInput.binding.mode).map(mode => (
        <button aria-pressed={videoInput.binding.mode === mode} className={tabClassName} disabled={!canEdit || !supportsVideoInputMode(capabilities, mode)}
          key={mode} onClick={() => videoInput.setMode(mode)} type="button">
          {mode === 'frames' ? capabilities.lastFrame ? m.workflow_canvas_video_frames_mode() : m.workflow_canvas_first_frame() : m.workflow_canvas_video_references_mode()}
        </button>
      ))}
    </div>
    {videoInput.binding.mode === 'references' ? <div className="min-w-0 border-l border-border pl-1">
      <MediaSlotTabs allowedSlots={referenceSlots} composerId={composerId} mediaSlots={mediaSlots} modelSpec={modelSpec} nodeType="video_generation" variant="attachment" />
    </div> : null}
  </div>
}

export function VideoInputMedia({ modelSpec, variant, onExpand }: {
  modelSpec: ClientModelSpec
  variant: 'attachment' | 'collapsed'
  onExpand?: (() => void) | undefined
}) {
  const m = useMessages()
  const canEdit = useCanvasCanEdit()
  const { videoInput, composerId, mediaSlots, mediaActions } = useMediaTaskForm()
  if (!videoInput) return null
  const activeIds = new Set(Object.values(mediaSlots).flat().map(item => item.id))
  const unused = Object.values(videoInput.retainedSlots).flat().filter(item => !activeIds.has(item.id))
  const descriptors = mediaSlotsForNodeType('video_generation', modelSpec.mediaCapabilities, m)
  const renderList = (slots: MediaSlotName[]) => <MediaSlotList allowedSlots={slots} composerId={composerId}
    mediaSlots={mediaSlots} modelSpec={modelSpec} nodeType="video_generation" actions={mediaActions} showTabs={false}
    variant={variant} />

  return <div className="pointer-events-auto grid w-max max-w-full gap-2" onPointerDown={onExpand}>
    {videoInput.binding.mode === 'frames' && variant !== 'collapsed' ? <div className="relative flex items-start gap-3">
      {descriptors.filter(descriptor => descriptor.slot === 'firstFrame' || descriptor.slot === 'lastFrame').map(descriptor => (
        <div className="grid gap-1.5" data-frame-slot={descriptor.slot} key={descriptor.slot}>
          <span className="text-xs text-muted-foreground">{descriptor.label}</span>
          {renderList([descriptor.slot])}
        </div>
      ))}
      {mediaSlots.firstFrame?.[0] && mediaSlots.lastFrame?.[0] ? <button aria-label={m.workflow_canvas_video_swap_frames()}
        className="absolute -top-1 right-0 grid size-6 place-items-center rounded-sm text-muted-foreground hover:bg-accent disabled:opacity-50" disabled={!canEdit}
        onClick={() => videoInput.setFrame('firstFrame', mediaSlots.lastFrame![0]!.id)} type="button"><ArrowLeftRight size={14} /></button> : null}
    </div> : renderList(videoInput.binding.mode === 'references' ? referenceSlots : ['firstFrame', 'lastFrame'])}
    {unused.length ? <details className={cn('max-w-full text-xs text-muted-foreground', variant === 'collapsed' && 'hidden')}>
      <summary className="w-fit cursor-pointer py-1">{m.workflow_canvas_video_other_media({ count: unused.length })}</summary>
      <div aria-label={m.workflow_canvas_video_unused_media()} className="flex max-w-full gap-3 overflow-x-auto p-2">
        {unused.map(item => <div className="grid flex-none gap-1" key={item.id}>
          <MediaSlotItem item={item} onRemove={() => mediaActions.onRemove(item.slot, item.id)} showIndex={false} showRemove={canEdit} />
          {(item.slot === 'firstFrame' || item.slot === 'lastFrame' || item.slot === 'referenceImages') && videoInput.binding.mode === 'frames'
            ? <div className="grid gap-0.5">
              {(['firstFrame', 'lastFrame'] as const).filter(slot => Boolean(modelSpec.mediaCapabilities[slot])).map(slot => (
                <button className="rounded-sm px-1 py-1 text-left hover:bg-accent disabled:opacity-50" disabled={!canEdit} key={slot}
                  onClick={() => videoInput.setFrame(slot, item.id)} type="button">
                  {slot === 'firstFrame' ? m.workflow_canvas_video_use_first_frame() : m.workflow_canvas_video_use_last_frame()}
                </button>
              ))}
            </div> : null}
        </div>)}
      </div>
    </details> : null}
  </div>
}
