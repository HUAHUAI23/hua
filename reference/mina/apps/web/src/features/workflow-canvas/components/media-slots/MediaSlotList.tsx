import { type ClipboardEvent, type DragEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { MediaSlotName, NodeMediaSlotItem } from '@mina/contracts/modules/media'
import type { NodeMediaSlots } from '@mina/contracts/modules/media'
import type { WorkflowNodeType } from '@mina/contracts/modules/canvas'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import {
  type MediaSlotDescriptor,
  mediaSlotsForNodeType,
} from '../../domain/media-slot-policy'
import { slotRendererRegistry, type SlotRendererActions } from '../../composer/slot-renderer-registry'
import type { ClientModelSpec } from '../../forms/registry/client-model-registry'
import { useCanvasUiStore } from '../../store/canvas-ui-store'

interface MediaSlotListProps {
  allowedSlots?: readonly MediaSlotName[] | undefined
  actions?: SlotRendererActions | undefined
  composerId: string
  forceExpanded?: boolean | undefined
  mediaSlots: NodeMediaSlots
  modelSpec?: ClientModelSpec | undefined
  nodeType: Extract<WorkflowNodeType, 'image_generation' | 'video_generation'>
  onAddAssets?: SlotRendererActions['onAddAssets']
  onAddUpload?: ((slot: MediaSlotName, file: File, options?: { position?: 'end' | 'start' }) => void) | undefined
  onChange?: ((item: NodeMediaSlotItem) => void) | undefined
  onRemove?: ((slot: MediaSlotName, slotItemId: string) => void) | undefined
  onReplaceUpload?: ((slot: MediaSlotName, slotItemId: string, file: File) => void) | undefined
  onReorder?: ((slot: MediaSlotName, orderedIds: string[]) => void) | undefined
  showTabs?: boolean | undefined
  uploading?: boolean | undefined
  variant?: 'attachment' | 'block' | 'collapsed'
}

const firstPastedFile = (event: ClipboardEvent<HTMLElement>): File | undefined => {
  for (const item of Array.from(event.clipboardData.items)) {
    if (item.kind === 'file') {
      const file = item.getAsFile()
      if (file) {
        return file
      }
    }
  }
  return undefined
}

const firstDroppedFile = (event: DragEvent<HTMLElement>): File | undefined =>
  Array.from(event.dataTransfer.files).find((file) => file.type.startsWith('image/') || file.type.startsWith('video/') || file.type.startsWith('audio/'))

const slotItemCount = (mediaSlots: NodeMediaSlots | undefined, slot: MediaSlotName): number =>
  mediaSlots?.[slot]?.length ?? 0

const slotHasRoom = (mediaSlots: NodeMediaSlots | undefined, descriptor: MediaSlotDescriptor): boolean =>
  descriptor.maxItems === undefined || slotItemCount(mediaSlots, descriptor.slot) < descriptor.maxItems

const slotListClassName = 'mina-wc-slot-list nodrag nowheel nopan grid min-w-0 items-start gap-2 outline-0'
const attachmentSlotListClassName = 'w-max max-w-full overflow-visible pointer-events-auto'
const collapsedSlotListClassName = 'w-auto overflow-visible pointer-events-auto [--composer-media-width:46px]'
const slotTabsClassName = 'mina-wc-slot-tabs flex min-w-0 items-center gap-1.5 overflow-x-auto pb-0.5'
const attachmentSlotTabsClassName = 'pointer-events-auto w-full flex-wrap overflow-visible rounded-md bg-muted p-0.5'
const slotTabClassName = 'mina-wc-slot-tab group inline-flex min-h-7 flex-none items-center gap-1.5 rounded-sm border-0 bg-transparent px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground aria-selected:bg-accent aria-selected:text-foreground'
const attachmentSlotTabClassName = 'min-h-8 px-2 text-xs aria-selected:bg-raised'
const slotCountClassName = 'flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-surface-container-high px-1.5 text-micro text-muted-foreground group-aria-selected:bg-foreground group-aria-selected:text-background'

const preferredActiveSlot = (
  descriptors: readonly MediaSlotDescriptor[],
  mediaSlots: NodeMediaSlots | undefined,
  currentSlot: MediaSlotName | undefined,
  fallbackSlot: MediaSlotName | undefined,
): MediaSlotName | undefined => {
  if (currentSlot && descriptors.some((descriptor) => descriptor.slot === currentSlot)) {
    return currentSlot
  }
  const firstFilledSlot = descriptors.find((descriptor) => slotItemCount(mediaSlots, descriptor.slot) > 0)?.slot
  return firstFilledSlot ?? fallbackSlot
}

type MediaSlotSelectionProps = Pick<MediaSlotListProps, 'composerId' | 'mediaSlots' | 'modelSpec' | 'nodeType' | 'allowedSlots'>

function useMediaSlotSelection({ composerId, mediaSlots, modelSpec, nodeType, allowedSlots }: MediaSlotSelectionProps) {
  const m = useMessages()
  const slotPolicy = mediaSlotsForNodeType(nodeType, modelSpec?.mediaCapabilities, m).filter(descriptor => !allowedSlots || allowedSlots.includes(descriptor.slot))
  const defaultSlot = slotPolicy[0]?.slot
  const selectedSlot = useCanvasUiStore((state) => state.selectedSlotByComposerId[composerId])
  const activeSlot = preferredActiveSlot(slotPolicy, mediaSlots, selectedSlot, defaultSlot)
  return { slotPolicy, activeDescriptor: slotPolicy.find((descriptor) => descriptor.slot === activeSlot) ?? slotPolicy[0] }
}

export function MediaSlotTabs({ variant = 'block', ...selection }: MediaSlotSelectionProps & Pick<MediaSlotListProps, 'variant'>) {
  const m = useMessages()
  const { activeDescriptor, slotPolicy } = useMediaSlotSelection(selection)
  const setSelectedSlot = useCanvasUiStore((state) => state.setComposerSelectedSlot)
  if (slotPolicy.length <= 1 || variant === 'collapsed') return null

  return <div
    className={cn(slotTabsClassName, variant === 'attachment' && attachmentSlotTabsClassName)}
    data-mina-canvas-ignore="true"
    role="tablist"
    aria-label={m.workflow_canvas_media_slot()}
  >
    {slotPolicy.map((descriptor) => (
      <button
        aria-selected={descriptor.slot === activeDescriptor?.slot}
        className={cn(slotTabClassName, variant === 'attachment' && attachmentSlotTabClassName)}
        key={descriptor.slot}
        onClick={() => setSelectedSlot(selection.composerId, descriptor.slot)}
        role="tab"
        type="button"
      >
        <span>{descriptor.label}</span>
        <strong className={slotCountClassName}>{slotItemCount(selection.mediaSlots, descriptor.slot)}</strong>
      </button>
    ))}
  </div>
}

export function MediaSlotList({
  allowedSlots,
  actions: actionsProp,
  composerId,
  forceExpanded,
  mediaSlots,
  modelSpec,
  nodeType,
  onAddAssets,
  onAddUpload,
  onChange,
  onRemove,
  onReplaceUpload,
  onReorder,
  showTabs = true,
  uploading,
  variant = 'block',
}: MediaSlotListProps) {
  const { activeDescriptor } = useMediaSlotSelection({ composerId, mediaSlots, modelSpec, nodeType, allowedSlots })
  const [expandedSlot, setExpandedSlot] = useState<MediaSlotName | undefined>()
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const collapseTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const clearCollapseTimer = () => {
    clearTimeout(collapseTimerRef.current)
    collapseTimerRef.current = undefined
  }
  useEffect(() => clearCollapseTimer, [])
  const uploadDescriptor = activeDescriptor && (slotHasRoom(mediaSlots, activeDescriptor)
    || activeDescriptor.slot === 'firstFrame' || activeDescriptor.slot === 'lastFrame') ? activeDescriptor : undefined
  const actions = useMemo<SlotRendererActions>(
    () => actionsProp ?? {
      ...(uploading !== undefined ? { uploading } : {}),
      onAddAssets,
      onAddUpload: onAddUpload ?? (() => undefined),
      onChange: onChange ?? (() => undefined),
      onRemove: onRemove ?? (() => undefined),
      onReplaceUpload: onReplaceUpload ?? (() => undefined),
      onReorder: onReorder ?? (() => undefined),
    },
    [actionsProp, onAddAssets, onAddUpload, onChange, onRemove, onReplaceUpload, onReorder, uploading],
  )
  if (!activeDescriptor) {
    return null
  }
  const renderer = slotRendererRegistry.resolve({ descriptor: activeDescriptor, nodeType })
  const SlotRenderer = renderer.Component

  return (
    <div
      className={cn(
        slotListClassName,
        variant === 'attachment' && attachmentSlotListClassName,
        variant === 'collapsed' && collapsedSlotListClassName,
      )}
      data-mina-canvas-ignore="true"
      data-expanded={expandedSlot ? 'true' : undefined}
      data-variant={variant}
      tabIndex={0}
      onMouseEnter={() => {
        clearCollapseTimer()
        setHovered(true)
      }}
      onMouseLeave={() => {
        clearCollapseTimer()
        collapseTimerRef.current = setTimeout(() => setHovered(false), 120)
      }}
      onFocusCapture={(event) => {
        if (event.target instanceof HTMLElement && event.target.matches(':focus-visible')) {
          setFocused(true)
        }
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocused(false)
          // A modal can remove the hovered element without dispatching mouseleave.
          // Reconcile pointer state when focus returns to the prompt or another control.
          setHovered(event.currentTarget.matches(':hover'))
        }
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
      onDrop={(event) => {
        const file = firstDroppedFile(event)
        if (!file || !uploadDescriptor || !file.type.startsWith(`${uploadDescriptor.kind}/`)) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        actions.onAddUpload(uploadDescriptor.slot, file, { position: 'start' })
      }}
      onPaste={(event) => {
        const file = firstPastedFile(event)
        if (!file || !uploadDescriptor || !file.type.startsWith(`${uploadDescriptor.kind}/`)) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        actions.onAddUpload(uploadDescriptor.slot, file, { position: 'start' })
      }}
    >
      {showTabs ? <MediaSlotTabs composerId={composerId} mediaSlots={mediaSlots} modelSpec={modelSpec} nodeType={nodeType} variant={variant} /> : null}
      <div className={cn('min-w-0', variant === 'attachment' && '-m-2 overflow-x-auto rounded-md bg-background p-2')}>
        <SlotRenderer
          actions={actions}
          descriptor={activeDescriptor}
          forceExpanded={forceExpanded || hovered || focused}
          items={mediaSlots[activeDescriptor.slot] ?? []}
          key={activeDescriptor.slot}
          nodeType={nodeType}
          onExpandedChange={(expanded) => setExpandedSlot(expanded ? activeDescriptor.slot : undefined)}
          variant={variant}
        />
      </div>
    </div>
  )
}
