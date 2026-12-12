import { Library, Plus } from 'lucide-react'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { cn } from '@mina/ui/lib/utils'
import {
  DndContext,
  KeyboardSensor,
  MeasuringStrategy,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragCancelEvent,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { MediaSlotName, NodeMediaSlotItem } from '@mina/contracts/modules/media'

import { useMessages } from '../../../../app/i18n-provider'
import { MediaSlotItem } from '../../components/media-slots/MediaSlotItem'
import type { SlotRendererProps } from '../slot-renderer-registry'
import { CanvasAssetPicker } from '../../assets/CanvasAssetPicker'
import { useCanvasCanEdit } from '../../store/canvas-permissions-store'

const idsKey = (ids: readonly string[]): string => ids.join('\u0000')
const COLLAPSED_VISIBLE_COUNT = 2
const DRAG_OUTSIDE_DELETE_MARGIN = 120
const slotSectionClassName = 'mina-wc-slot-section flex min-h-[92px] min-w-0 items-center gap-2'
const attachmentSlotSectionClassName = 'pointer-events-auto relative min-h-[calc(var(--composer-media-width)*4/3)] w-max gap-0'
const slotGridClassName = 'mina-wc-slot-grid nodrag nowheel nopan relative flex min-h-[88px] min-w-0 items-center gap-1.5 overflow-visible py-0.5'
const attachmentSlotGridClassName = 'pointer-events-auto min-h-[calc(var(--composer-media-width)*4/3)] w-max gap-0 p-0'
const reorderItemClassName = 'mina-wc-slot-reorder-item relative flex-none hover:!z-[120] focus-within:!z-[120]'
const attachmentReorderItemClassName = 'pointer-events-auto outline-0 focus-visible:[&_.mina-wc-slot-thumb]:shadow-sm focus-visible:[&_.mina-wc-slot-thumb]:ring-2 focus-visible:[&_.mina-wc-slot-thumb]:ring-ring/40'
const stackAddClassName = 'mina-wc-stack-add pointer-events-auto relative flex aspect-[3/4] min-h-0 w-(--composer-media-width) flex-none cursor-pointer flex-col items-center justify-center gap-2 overflow-hidden rounded-md border border-dashed border-input bg-background text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) disabled:cursor-not-allowed disabled:opacity-45'
const collapsedStackAddClassName = 'absolute bottom-[4px] left-[calc(var(--composer-media-width)_-_10px)] z-10 m-0 aspect-square size-6 min-h-6 rounded-md border-0 bg-surface-container-highest p-0 text-foreground shadow-sm transition-colors hover:bg-foreground-faint focus-within:bg-foreground-faint [&_svg]:size-3.5 [&_svg]:stroke-[2.5px]'
const expandedStackAddClassName = 'ml-2.5 h-auto w-(--composer-media-width) origin-center rounded-md'
const emptyStackAddClassName = 'relative z-[1] m-0 h-auto w-(--composer-media-width) rounded-md bg-surface-container-lowest'
const collapsedEmptyStackAddClassName = 'relative z-[1] m-0 size-9 min-h-9 rounded-md border-0 bg-muted text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&_svg]:size-4'
const disabledStackAddClassName = 'opacity-45'

const itemIdFromUnique = (id: UniqueIdentifier): string => String(id)

const orderedIdsFromVisibleReorder = (
  previousItems: readonly NodeMediaSlotItem[],
  visibleIds: readonly string[],
  nextVisibleIds: readonly string[],
): string[] => {
  const nextVisibleSet = new Set(nextVisibleIds)
  if (nextVisibleIds.length !== visibleIds.length || nextVisibleIds.some((id) => !visibleIds.includes(id))) {
    return previousItems.map((item) => item.id)
  }
  let visibleIndex = 0
  return previousItems.map((item) => (nextVisibleSet.has(item.id) ? nextVisibleIds[visibleIndex++] ?? item.id : item.id))
}

const isPointOutsideElement = (
  element: HTMLElement | undefined,
  point: { x: number; y: number },
  margin: number,
): boolean => {
  if (!element) {
    return false
  }
  const rect = element.getBoundingClientRect()
  return (
    point.x < rect.left - margin ||
    point.x > rect.right + margin ||
    point.y < rect.top - margin ||
    point.y > rect.bottom + margin
  )
}

const pointerOrCenterCollision: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args)
  return pointerCollisions.length > 0 ? pointerCollisions : closestCenter(args)
}

interface DragPoint {
  x: number
  y: number
}

const centerFromDragEvent = (event: DragMoveEvent | DragEndEvent | DragCancelEvent): DragPoint => {
  const activeRect = event.active.rect.current.translated ?? event.active.rect.current.initial
  if (!activeRect) {
    return { x: 0, y: 0 }
  }
  return {
    x: activeRect.left + activeRect.width / 2,
    y: activeRect.top + activeRect.height / 2,
  }
}

const centerFromDragStart = (event: DragStartEvent): DragPoint => {
  const initialRect = event.active.rect.current.initial
  if (!initialRect) {
    return { x: 0, y: 0 }
  }
  return {
    x: initialRect.left + initialRect.width / 2,
    y: initialRect.top + initialRect.height / 2,
  }
}

const orderedVisibleIdsFromDropTarget = (
  visibleIds: readonly string[],
  activeId: string,
  overId: string | undefined,
): string[] => {
  if (!overId || activeId === overId) {
    return [...visibleIds]
  }
  const oldIndex = visibleIds.indexOf(activeId)
  const newIndex = visibleIds.indexOf(overId)
  if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) {
    return [...visibleIds]
  }
  return arrayMove([...visibleIds], oldIndex, newIndex)
}

interface SortableMediaSlotItemProps {
  actions: SlotRendererProps['actions']
  attachment: boolean
  expanded: boolean
  index: number
  item: NodeMediaSlotItem
  itemCount: number
  onKeyboardReorder(nextVisibleIds: string[]): void
  slot: MediaSlotName
  tooltipLabel: string
  visibleIds: readonly string[]
}

function SortableMediaSlotItem({
  actions,
  attachment,
  expanded,
  index,
  item,
  itemCount,
  onKeyboardReorder,
  slot,
  tooltipLabel,
  visibleIds,
}: SortableMediaSlotItemProps) {
  const {
    attributes,
    isDragging,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
  } = useSortable({
    id: item.id,
  })
  // Progressive fan rotation in expanded state, subtle top-left crossed stack when collapsed.
  const isFrame = slot === 'firstFrame' || slot === 'lastFrame'
  const rotate = isFrame ? 0 : expanded
    ? (index % 2 === 0 ? -8 : 6)
    : ([2.8, -5][index] ?? 0)
  const stackTransform = attachment
    ? expanded
      ? 'rotate(var(--slot-stack-rotate, 0deg))'
      : 'translate(calc(var(--slot-stack-index, 0) * -2px), calc(var(--slot-stack-index, 0) * -1px)) rotate(var(--slot-stack-rotate, 0deg))'
    : undefined
  const style = {
    '--slot-stack-index': index,
    '--slot-stack-total': itemCount,
    '--slot-stack-rotate': `${rotate}deg`,
    marginLeft: attachment && index > 0
      ? expanded
        ? 10
        : 'calc(var(--composer-media-width) * -0.96)'
      : undefined,
    opacity: isDragging ? 0.28 : attachment && !expanded ? 'calc(1 - var(--slot-stack-index, 0) * 0.06)' : 1,
    transform: transform
      ? `${CSS.Transform.toString(transform)} rotate(var(--slot-stack-rotate, 0deg))`
      : stackTransform,
    transformOrigin: attachment ? (expanded ? 'center center' : '86% 76%') : undefined,
    willChange: isDragging ? 'transform' : undefined,
    zIndex: isDragging ? 99 : itemCount - index,
  } as CSSProperties
  const dragHandleProps = {
    ...attributes,
    ...listeners,
    ref: setActivatorNodeRef,
  } as Record<string, unknown>

  const content = (
    <div
      className={cn(reorderItemClassName, attachment && attachmentReorderItemClassName)}
      data-dragging={isDragging ? 'true' : undefined}
      ref={setNodeRef}
      style={style}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
          return
        }
        event.preventDefault()
        const activeIndex = visibleIds.indexOf(item.id)
        const nextIndex = activeIndex + (event.key === 'ArrowLeft' ? -1 : 1)
        if (activeIndex < 0 || nextIndex < 0 || nextIndex >= visibleIds.length) {
          return
        }
        onKeyboardReorder(arrayMove([...visibleIds], activeIndex, nextIndex))
      }}
    >
      <MediaSlotItem
        dragHandleProps={dragHandleProps}
        isFirst={index === 0}
        item={item}
        onRemove={() => actions.onRemove(slot, item.id)}
        showIndex={!isFrame && (!attachment || expanded || index === 0)}
      />
    </div>
  )

  const tooltipEnabled = expanded && !isDragging

  return (
    <HoverTooltip disabled={!tooltipEnabled} label={tooltipLabel} portal side="top" sideOffset={8}>
      {content}
    </HoverTooltip>
  )
}

interface DragPreviewProps {
  actions: SlotRendererProps['actions']
  item: NodeMediaSlotItem
  slot: MediaSlotName
}

function DragPreview({ actions, item, slot }: DragPreviewProps) {
  return (
    <div
      className="mina-wc-slot-drag-overlay nodrag nowheel nopan pointer-events-none -rotate-2"
      data-mina-canvas-ignore="true"
      style={{ '--composer-media-width': '60px' } as CSSProperties}
    >
      <MediaSlotItem
        isFirst
        item={item}
        onRemove={() => actions.onRemove(slot, item.id)}
        showRemove={false}
      />
    </div>
  )
}

function DragPreviewPortal({
  actions,
  dragPoint,
  item,
  slot,
}: DragPreviewProps & { dragPoint: DragPoint }) {
  if (typeof document === 'undefined') {
    return null
  }

  return createPortal(
    <div
      className="mina-wc-slot-drag-portal pointer-events-none fixed top-0 left-0 z-[1000] -translate-x-1/2 -translate-y-1/2 cursor-grabbing"
      data-mina-canvas-ignore="true"
      style={{
        left: `${dragPoint.x}px`,
        top: `${dragPoint.y}px`,
      }}
    >
      <DragPreview actions={actions} item={item} slot={slot} />
    </div>,
    document.body,
  )
}

export function MediaStackSlotRenderer({
  actions,
  descriptor,
  forceExpanded = false,
  items,
  onExpandedChange,
  variant = 'block',
}: SlotRendererProps) {
  const m = useMessages()
  const canEdit = useCanvasCanEdit()
  const [assetPickerOpen, setAssetPickerOpen] = useState(false)
  const assetButtonRef = useRef<HTMLButtonElement>(null)
  const [focusedSlot, setFocusedSlot] = useState<MediaSlotName | undefined>()
  const [draggingItemId, setDraggingItemId] = useState<string | undefined>()
  const [dragPoint, setDragPoint] = useState<DragPoint | undefined>()
  const [outsideDropTarget, setOutsideDropTarget] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const slotElementRef = useRef<HTMLElement | undefined>(undefined)
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )
  const { accept, label, slot } = descriptor
  const full = descriptor.maxItems !== undefined && items.length >= descriptor.maxItems
  const showAddActions = !((descriptor.slot === 'firstFrame' || descriptor.slot === 'lastFrame') && full)
  const attachment = variant === 'attachment' || variant === 'collapsed'
  const collapsed = variant === 'collapsed'
  const expanded = forceExpanded || assetPickerOpen || focusedSlot === slot || Boolean(draggingItemId) || (!attachment && items.length <= 4)
  const visibleItems = expanded ? items : items.slice(0, COLLAPSED_VISIBLE_COUNT)
  const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])
  const visibleIds = useMemo(() => visibleItems.map((item) => item.id), [visibleItems])
  const activeItem = draggingItemId ? itemsById.get(draggingItemId) : undefined

  const uploadToSlot = (file: File | undefined) => {
    if (file) {
      actions.onAddUpload(slot, file)
    }
  }
  useEffect(() => {
    onExpandedChange?.(expanded)
  }, [expanded, onExpandedChange])
  const commitVisibleOrder = useCallback((nextVisibleIds: readonly string[]) => {
    if (idsKey(nextVisibleIds) !== idsKey(visibleIds)) {
      actions.onReorder(slot, orderedIdsFromVisibleReorder(items, visibleIds, nextVisibleIds))
    }
  }, [actions, items, slot, visibleIds])
  const updateOutsideState = (event: DragMoveEvent | DragEndEvent | DragCancelEvent) => {
    setOutsideDropTarget(isPointOutsideElement(slotElementRef.current, centerFromDragEvent(event), DRAG_OUTSIDE_DELETE_MARGIN))
  }
  const handleDragStart = (event: DragStartEvent) => {
    setDraggingItemId(itemIdFromUnique(event.active.id))
    setDragPoint(centerFromDragStart(event))
    setOutsideDropTarget(false)
  }
  const handleDragMove = (event: DragMoveEvent) => {
    setDragPoint(centerFromDragEvent(event))
    updateOutsideState(event)
  }
  const handleDragCancel = (event: DragCancelEvent) => {
    updateOutsideState(event)
    setDraggingItemId(undefined)
    setDragPoint(undefined)
    setOutsideDropTarget(false)
  }
  const handleDragEnd = (event: DragEndEvent) => {
    const activeId = itemIdFromUnique(event.active.id)
    const overId = event.over ? itemIdFromUnique(event.over.id) : undefined
    const outside = isPointOutsideElement(slotElementRef.current, centerFromDragEvent(event), DRAG_OUTSIDE_DELETE_MARGIN)
    setDraggingItemId(undefined)
    setDragPoint(undefined)
    setOutsideDropTarget(false)
    if (outside) {
      actions.onRemove(slot, activeId)
      return
    }
    commitVisibleOrder(orderedVisibleIdsFromDropTarget(visibleIds, activeId, overId))
  }

  return (
    <section
      className={cn(slotSectionClassName, attachment && attachmentSlotSectionClassName)}
      data-dragging={draggingItemId ? 'true' : undefined}
      data-expanded={expanded ? 'true' : undefined}
      data-outside-drop={outsideDropTarget ? 'true' : undefined}
      data-variant={variant}
      ref={(element) => {
        slotElementRef.current = element ?? undefined
      }}
      onFocusCapture={(event) => {
        const target = event.target
        if (target instanceof HTMLElement && target.matches(':focus-visible')) {
          setFocusedSlot(slot)
        }
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocusedSlot((current) => (current === slot ? undefined : current))
        }
      }}
    >
      <DndContext
        autoScroll={false}
        collisionDetection={pointerOrCenterCollision}
        measuring={{
          droppable: {
            strategy: MeasuringStrategy.Always,
          },
        }}
        sensors={sensors}
        onDragCancel={handleDragCancel}
        onDragEnd={handleDragEnd}
        onDragMove={handleDragMove}
        onDragStart={handleDragStart}
      >
        <SortableContext items={visibleIds} strategy={horizontalListSortingStrategy}>
          <div
            className={cn(
              slotGridClassName,
              attachment && attachmentSlotGridClassName,
              collapsed && 'h-[62px] max-h-[62px] min-h-[62px]',
              attachment && expanded && !collapsed ? 'py-1.5' : expanded && !collapsed && 'pb-1',
              attachment && outsideDropTarget && 'opacity-[0.64]',
            )}
            data-mina-canvas-ignore="true"
          >
            {visibleItems.map((item, index) => (
              <SortableMediaSlotItem
                actions={actions}
                attachment={attachment}
                expanded={expanded}
                index={index}
                item={item}
                itemCount={visibleItems.length}
                key={item.id}
                onKeyboardReorder={commitVisibleOrder}
                slot={slot}
                tooltipLabel={m.workflow_canvas_slot_item({ index: index + 1 })}
                visibleIds={visibleIds}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>
      {activeItem && dragPoint ? (
        <DragPreviewPortal actions={actions} dragPoint={dragPoint} item={activeItem} slot={slot} />
      ) : null}
      {showAddActions ? <button
        aria-label={m.canvas_assets_upload_file()}
        className={cn(
          stackAddClassName,
          attachment && items.length === 0 && emptyStackAddClassName,
          collapsed && items.length === 0 && collapsedEmptyStackAddClassName,
          attachment && items.length > 0 && !expanded && collapsedStackAddClassName,
          attachment && expanded && expandedStackAddClassName,
          collapsed && items.length > 0 && 'size-7 min-h-7',
          attachment && draggingItemId && 'pointer-events-none opacity-0',
          (actions.uploading || full) && disabledStackAddClassName,
        )}
        data-empty={items.length ? undefined : 'true'}
        data-variant={variant}
        data-uploading={actions.uploading ? 'true' : undefined}
        disabled={!canEdit || actions.uploading || full}
        title={full ? m.workflow_canvas_slot_limit_reached({ label }) : m.canvas_assets_upload_file()}
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          fileInputRef.current?.click()
        }}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <Plus aria-hidden="true" size={18} />
        {!collapsed && (expanded || !items.length) ? <span className="text-micro font-medium">{m.canvas_assets_upload_file()}</span> : null}
      </button> : null}
      {showAddActions && !collapsed && actions.onAddAssets ? <button
        ref={assetButtonRef}
        type="button"
        aria-label={m.canvas_assets_choose()}
        title={full ? m.workflow_canvas_slot_limit_reached({ label }) : m.canvas_assets_choose()}
        className={cn(stackAddClassName, 'ml-2', draggingItemId && 'pointer-events-none opacity-0')}
        disabled={!canEdit || actions.uploading || full}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => { event.stopPropagation(); setAssetPickerOpen(true) }}
      >
        <Library aria-hidden="true" size={18} />
        <span className="text-micro font-medium">{m.canvas_assets_library_card()}</span>
      </button> : null}
      {assetPickerOpen && actions.onAddAssets ? <CanvasAssetPicker
        descriptor={descriptor}
        items={items}
        onAdd={(choices) => actions.onAddAssets?.(slot, choices)}
        onClose={() => setAssetPickerOpen(false)}
        returnFocus={() => {
          if (assetButtonRef.current && !assetButtonRef.current.disabled) assetButtonRef.current.focus()
          else slotElementRef.current?.closest<HTMLElement>('.mina-wc-slot-list')?.focus()
        }}
      /> : null}
      <input
        ref={fileInputRef}
        accept={accept}
        className="hidden"
        disabled={actions.uploading}
        onChange={(event) => {
          uploadToSlot(event.currentTarget.files?.[0])
          event.currentTarget.value = ''
        }}
        type="file"
      />
    </section>
  )
}
