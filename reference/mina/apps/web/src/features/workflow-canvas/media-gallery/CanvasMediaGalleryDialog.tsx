import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import type {
  WorkflowMediaGalleryExportRequest,
  WorkflowMediaGalleryExportItem,
  WorkflowMediaGalleryNode,
  WorkflowMediaGalleryResource,
  WorkflowNodeTaskHistoryResponse,
} from '@mina/contracts/modules/workflows'
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'
import { AlertCircle, ArrowDownToLine, Clapperboard, ChevronDown, ChevronRight, Image as ImageIcon, Loader2, LocateFixed, RefreshCw, Upload } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { ScrollArea } from '@mina/ui/components/scroll-area'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'

import { useMessages } from '../../../app/i18n-provider'
import { workflowKeys } from '../api/workflow-keys'
import { exportWorkflowMediaGallery, getWorkflowMediaGalleryManifest, listNodeTasks } from '../api/workflow-queries'
import { historyThumbnailResource } from '../media/history-thumbnail'
import { primarySelectableResources } from '../utils/media-view'
import { CanvasMediaGalleryCard } from './CanvasMediaGalleryCard'
import { galleryExportItem, gallerySelectionKey } from './media-gallery-model'

type GalleryMode = 'all' | 'history'
type GalleryCategory = 'all' | 'image_generation' | 'video_generation' | 'local_upload'
type GalleryMediaResource = WorkflowMediaGalleryResource['resource']

const isGalleryMediaResource = (resource: NodeOutputResource): resource is GalleryMediaResource =>
  resource.kind === 'image' || resource.kind === 'video'

interface CanvasMediaGalleryDialogProps {
  onLocateNode(nodeId: string): void
  onOpenChange(open: boolean): void
  open: boolean
  workflowId: string
}

const galleryBodyClass = 'grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] overflow-hidden'
const nodeSectionClass = 'grid gap-4 border-b border-border-subtle py-5 last:border-0'
const cardGridClass = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
const quietStateClass = 'grid min-h-32 place-items-center gap-2 rounded-md border border-dashed border-border bg-muted/50 px-5 py-8 text-center text-sm text-muted-foreground'

function GalleryHistory({
  currentTaskId,
  excludedItems,
  node,
  dialogOpen,
  onLocateNode,
  onToggleSelection,
  open,
  selectedItems,
  selectedNode,
  selectionDisabled,
  workflowId,
}: {
  currentTaskId?: string | undefined
  dialogOpen: boolean
  excludedItems: Map<string, WorkflowMediaGalleryExportItem>
  node: WorkflowMediaGalleryNode
  onLocateNode(nodeId: string): void
  onToggleSelection(item: WorkflowMediaGalleryExportItem, selected: boolean): void
  open: boolean
  selectedItems: Map<string, WorkflowMediaGalleryExportItem>
  selectedNode: boolean
  selectionDisabled: boolean
  workflowId: string
}) {
  const m = useMessages()
  const history = useInfiniteQuery<WorkflowNodeTaskHistoryResponse, Error, { pages: WorkflowNodeTaskHistoryResponse[]; pageParams: Array<string | undefined> }, ReturnType<typeof workflowKeys.nodeTasks>, string | undefined>({
    enabled: dialogOpen && open && node.historyCount > 0,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    initialPageParam: undefined,
    queryFn: async ({ pageParam }) => listNodeTasks(workflowId, node.nodeId, {
      ...(pageParam ? { cursor: pageParam } : {}),
    }),
    queryKey: workflowKeys.nodeTasks(workflowId, node.nodeId),
  })

  if (!open || node.historyCount === 0) return null

  if (history.isPending) {
    return <div className="flex min-h-20 items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 aria-hidden="true" className="size-4 animate-spin" />{m.workflow_canvas_media_gallery_loading()}</div>
  }

  if (history.isError) {
    return (
      <div className={quietStateClass}>
        <AlertCircle aria-hidden="true" className="size-4" />
        <span>{m.workflow_canvas_media_gallery_load_error()}</span>
        <Button onClick={() => void history.refetch()} size="sm" type="button" variant="outline"><RefreshCw aria-hidden="true" />{m.workflow_canvas_media_gallery_retry()}</Button>
      </div>
    )
  }

  const items: WorkflowMediaGalleryResource[] = (history.data?.pages.flatMap((page) => page.items) ?? [])
    .filter((entry) => entry.task.id !== currentTaskId)
    .flatMap((entry) => primarySelectableResources(entry.task.output).filter(isGalleryMediaResource).map((resource) => {
      const posterResource = resource.kind === 'video' ? historyThumbnailResource(entry.task.output, resource) : undefined
      const poster = posterResource && isGalleryMediaResource(posterResource) ? posterResource : undefined
      return {
        taskId: entry.task.id,
        createdAt: entry.task.createdAt,
        resource,
        ...(poster ? { poster } : {}),
        isCurrent: false,
      }
    }))

  return (
    <div className="grid gap-3">
      {items.length ? (
        <div className={cardGridClass}>
          {items.map((item) => {
            const exportItem = item.taskId && item.resource.mediaObjectId
              ? { nodeId: node.nodeId, taskId: item.taskId, resourceId: item.resource.id, mediaObjectId: item.resource.mediaObjectId }
              : undefined
            const key = exportItem ? gallerySelectionKey(exportItem) : `${node.nodeId}:${item.taskId}:${item.resource.id}`
            return (
              <CanvasMediaGalleryCard
                item={item}
                key={key}
                nodeId={node.nodeId}
                nodeTitle={node.title}
                onLocateNode={onLocateNode}
                onToggleSelection={onToggleSelection}
                selectionDisabled={selectionDisabled}
                selected={Boolean(exportItem && (selectedNode && !excludedItems.has(gallerySelectionKey(exportItem)) || selectedItems.has(gallerySelectionKey(exportItem))))}
              />
            )
          })}
        </div>
      ) : (
        <p className="py-3 text-sm text-muted-foreground">{m.workflow_canvas_media_gallery_no_history()}</p>
      )}
      {history.hasNextPage ? (
        <Button className="w-full" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()} type="button" variant="outline">
          {history.isFetchingNextPage ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ChevronDown aria-hidden="true" />}
          {m.workflow_canvas_media_gallery_load_more()}
        </Button>
      ) : null}
    </div>
  )
}

function GalleryNodeSection({
  excludedItems,
  historyOnly,
  node,
  dialogOpen,
  onLocateNode,
  onToggleNode,
  onToggleSelection,
  selectedItems,
  selectedNode,
  selectionDisabled,
  workflowId,
}: {
  excludedItems: Map<string, WorkflowMediaGalleryExportItem>
  historyOnly: boolean
  dialogOpen: boolean
  node: WorkflowMediaGalleryNode
  onLocateNode(nodeId: string): void
  onToggleNode(selected: boolean): void
  onToggleSelection(item: WorkflowMediaGalleryExportItem, selected: boolean): void
  selectedItems: Map<string, WorkflowMediaGalleryExportItem>
  selectedNode: boolean
  selectionDisabled: boolean
  workflowId: string
}) {
  const m = useMessages()
  const [historyOpen, setHistoryOpen] = useState(false)
  useEffect(() => setHistoryOpen(historyOnly), [historyOnly])
  const currentTaskId = node.current.find((item) => item.taskId)?.taskId
  const currentResources = historyOnly ? [] : node.current
  const isSelected = (item: WorkflowMediaGalleryResource): boolean => {
    const exportItem = galleryExportItem(node.nodeId, item)
    if (!exportItem) return false
    const key = gallerySelectionKey(exportItem)
    return selectedNode ? !excludedItems.has(key) : selectedItems.has(key)
  }

  return (
    <section className={nodeSectionClass} id={`media-gallery-node-${node.nodeId}`}>
      <div className="flex min-w-0 items-center justify-between gap-3 rounded-md bg-muted/45 px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex min-w-0 items-baseline gap-2">
            <h3 className="truncate text-sm font-semibold text-foreground">{node.title}</h3>
            <span className="shrink-0 text-xs text-muted-foreground">{node.nodeType === 'local_upload' ? m.workflow_canvas_media_gallery_upload() : m.workflow_canvas_media_gallery_history_count({ count: node.historyCount })}</span>
          </div>
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
            <Checkbox
              aria-label={`${m.workflow_canvas_nodes()}: ${node.title}`}
              checked={selectedNode}
              disabled={selectionDisabled && !selectedNode}
              onCheckedChange={(checked) => onToggleNode(checked === true)}
            />
            <span className="hidden sm:inline">{m.workflow_canvas_nodes()}</span>
          </label>
        </div>
        <Button aria-label={`${m.workflow_canvas_media_gallery_locate_node()}: ${node.title}`} className="shrink-0" onClick={() => onLocateNode(node.nodeId)} size="sm" type="button" variant="ghost">
          <LocateFixed aria-hidden="true" />
          <span className="hidden sm:inline">{m.workflow_canvas_media_gallery_locate_node()}</span>
        </Button>
      </div>

      {currentResources.length ? (
        <div className="grid gap-2">
          {!historyOnly ? <h4 className="text-xs font-medium text-muted-foreground">{m.workflow_canvas_media_gallery_current()}</h4> : null}
          <div className={cardGridClass}>
            {currentResources.map((item) => (
              <CanvasMediaGalleryCard
                item={item}
                key={`${node.nodeId}:${item.taskId ?? item.resource.mediaObjectId ?? item.resource.id}`}
                nodeId={node.nodeId}
                nodeTitle={node.title}
                onLocateNode={onLocateNode}
                onToggleSelection={onToggleSelection}
                selectionDisabled={selectionDisabled}
                selected={isSelected(item)}
              />
            ))}
          </div>
        </div>
      ) : !historyOnly && node.nodeType !== 'local_upload' ? (
        <p className="text-sm text-muted-foreground">{m.workflow_canvas_media_gallery_no_current()}</p>
      ) : null}

      {node.historyCount > 0 ? (
        <div className="grid gap-3">
          <Button
            aria-expanded={historyOpen}
            className="w-fit justify-start border border-border-subtle bg-muted/45 px-2.5 text-sm text-foreground-secondary hover:bg-accent hover:text-foreground"
            onClick={() => setHistoryOpen((value) => !value)}
            type="button"
            variant="ghost"
          >
            {historyOpen ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
            {m.workflow_canvas_media_gallery_history()}
            <span className="text-xs text-muted-foreground">{node.historyCount}</span>
          </Button>
          <GalleryHistory
            currentTaskId={currentTaskId}
            dialogOpen={dialogOpen}
            excludedItems={excludedItems}
            node={node}
            onLocateNode={onLocateNode}
            onToggleSelection={onToggleSelection}
            open={historyOpen}
            selectedItems={selectedItems}
            selectedNode={selectedNode}
            selectionDisabled={selectionDisabled}
            workflowId={workflowId}
          />
        </div>
      ) : historyOnly ? (
        <p className="text-sm text-muted-foreground">{m.workflow_canvas_media_gallery_no_history()}</p>
      ) : null}
    </section>
  )
}

export function CanvasMediaGalleryDialog({ onLocateNode, onOpenChange, open, workflowId }: CanvasMediaGalleryDialogProps) {
  const m = useMessages()
  const [mode, setMode] = useState<GalleryMode>('all')
  const [category, setCategory] = useState<GalleryCategory>('all')
  const [selectedItems, setSelectedItems] = useState<Map<string, WorkflowMediaGalleryExportItem>>(() => new Map())
  const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(() => new Set())
  const [excludedItems, setExcludedItems] = useState<Map<string, WorkflowMediaGalleryExportItem>>(() => new Map())
  const manifest = useQuery({
    enabled: open && Boolean(workflowId),
    queryFn: ({ signal }) => getWorkflowMediaGalleryManifest(workflowId, signal),
    queryKey: workflowKeys.mediaGallery(workflowId),
  })
  const download = useMutation({
    mutationFn: async (input: WorkflowMediaGalleryExportRequest) => {
      const fileHandle = await requestGalleryFileHandle()
      if (fileHandle === 'cancelled') return
      const response = await exportWorkflowMediaGallery(workflowId, input)
      await saveGalleryArchive(response, fileHandle)
    },
  })

  const selectedCount = selectedItems.size + selectedNodeIds.size
  const orderedNodes = useMemo(() => manifest.data?.nodes ?? [], [manifest.data?.nodes])
  const hasMedia = orderedNodes.some((node) => node.current.length > 0 || node.historyCount > 0)
  const visibleNodes = useMemo(() => orderedNodes.filter((node) =>
    (category === 'all' || node.nodeType === category) &&
    (mode === 'all' ? node.current.length > 0 || node.historyCount > 0 : node.historyCount > 0),
  ), [category, mode, orderedNodes])
  const toggleSelection = useCallback((item: WorkflowMediaGalleryExportItem, selected: boolean) => {
    const key = gallerySelectionKey(item)
    if (selectedNodeIds.has(item.nodeId)) {
      setExcludedItems((current) => {
        const next = new Map(current)
        if (selected) next.delete(key)
        else next.set(key, item)
        return next
      })
      return
    }
    setSelectedItems((current) => {
      const next = new Map(current)
      if (selected) {
        if (next.size >= 500 && !next.has(key)) return current
        next.set(key, item)
      } else {
        next.delete(key)
      }
      return next
    })
  }, [selectedNodeIds])
  const toggleNodeSelection = useCallback((nodeId: string, selected: boolean) => {
    setSelectedNodeIds((current) => {
      const next = new Set(current)
      if (selected) next.add(nodeId)
      else next.delete(nodeId)
      return next
    })
    setSelectedItems((current) => {
      const next = new Map(current)
      for (const [key, item] of next) if (item.nodeId === nodeId) next.delete(key)
      return next
    })
    setExcludedItems((current) => {
      const next = new Map(current)
      for (const [key, item] of next) if (item.nodeId === nodeId) next.delete(key)
      return next
    })
  }, [])
  useEffect(() => {
    setSelectedItems(new Map())
    setSelectedNodeIds(new Set())
    setExcludedItems(new Map())
    setMode('all')
    setCategory('all')
  }, [workflowId])
  const downloadAll = () => download.mutate({ scope: 'all' })
  const downloadSelected = () => download.mutate({
    scope: 'selected',
    items: [...selectedItems.values()],
    nodeIds: [...selectedNodeIds],
    excludedItems: [...excludedItems.values()],
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={m.workflow_canvas_media_gallery_close()} className="flex h-[min(88dvh,900px)] max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl">
        <DialogHeader className="flex-none gap-1 border-b border-border px-5 py-4 pr-12 sm:px-6">
          <div className="flex items-center gap-2">
            <DialogTitle className="text-base font-semibold tracking-tight">{m.workflow_canvas_media_gallery()}</DialogTitle>
          </div>
          <DialogDescription className="sr-only">{m.workflow_canvas_media_gallery_description()}</DialogDescription>
        </DialogHeader>

        <div className={galleryBodyClass}>
          <div className="grid gap-2.5 border-b border-border-subtle px-5 py-2.5 sm:px-6">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <ToggleGroup
                  aria-label={m.workflow_canvas_media_gallery()}
                  className="min-w-0 gap-0.5 rounded-md bg-muted p-0.5"
                  onValueChange={(value) => { if (value) setMode(value as GalleryMode) }}
                  size="sm"
                  type="single"
                  value={mode}
                >
                  <ToggleGroupItem value="all" className="h-7 px-2.5 text-xs font-medium text-muted-foreground data-[state=on]:bg-raised data-[state=on]:text-foreground">{m.workflow_canvas_media_gallery_all()}</ToggleGroupItem>
                  <ToggleGroupItem value="history" className="h-7 px-2.5 text-xs font-medium text-muted-foreground data-[state=on]:bg-raised data-[state=on]:text-foreground">{m.workflow_canvas_media_gallery_all_history()}</ToggleGroupItem>
                </ToggleGroup>
                <div className="min-w-0 overflow-x-auto">
                  <ToggleGroup
                    aria-label={m.workflow_canvas_nodes()}
                    className="w-max gap-0.5 rounded-md bg-muted p-0.5"
                    onValueChange={(value) => { if (value) setCategory(value as GalleryCategory) }}
                    size="sm"
                    type="single"
                    value={category}
                  >
                    <ToggleGroupItem value="all" className="h-7 px-2.5 text-xs font-medium text-muted-foreground data-[state=on]:bg-raised data-[state=on]:text-foreground">{m.workflow_canvas_media_gallery_all()}</ToggleGroupItem>
                    <ToggleGroupItem value="image_generation" className="h-7 gap-1.5 px-2.5 text-xs font-medium text-muted-foreground data-[state=on]:bg-raised data-[state=on]:text-foreground"><ImageIcon aria-hidden="true" className="size-3.5" />{m.workflow_canvas_image()}</ToggleGroupItem>
                    <ToggleGroupItem value="video_generation" className="h-7 gap-1.5 px-2.5 text-xs font-medium text-muted-foreground data-[state=on]:bg-raised data-[state=on]:text-foreground"><Clapperboard aria-hidden="true" className="size-3.5" />{m.workflow_canvas_video()}</ToggleGroupItem>
                    <ToggleGroupItem value="local_upload" className="h-7 gap-1.5 px-2.5 text-xs font-medium text-muted-foreground data-[state=on]:bg-raised data-[state=on]:text-foreground"><Upload aria-hidden="true" className="size-3.5" />{m.workflow_canvas_local_upload_node()}</ToggleGroupItem>
                  </ToggleGroup>
                </div>
              </div>
              <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{m.workflow_canvas_media_gallery_selection_limit()}</span>
            </div>
          </div>

          <ScrollArea className="min-h-0">
            <div className="px-5 pb-5 sm:px-6">
              {manifest.isPending ? (
                <div className={quietStateClass}><Loader2 aria-hidden="true" className="size-4 animate-spin" />{m.workflow_canvas_media_gallery_loading()}</div>
              ) : manifest.isError ? (
                <div className={quietStateClass}>
                  <AlertCircle aria-hidden="true" className="size-4" />
                  <span>{m.workflow_canvas_media_gallery_load_error()}</span>
                  <Button onClick={() => void manifest.refetch()} size="sm" type="button" variant="outline"><RefreshCw aria-hidden="true" />{m.workflow_canvas_media_gallery_retry()}</Button>
                </div>
              ) : orderedNodes.length === 0 || !hasMedia || visibleNodes.length === 0 ? (
                <div className="grid min-h-[40dvh] place-items-center">
                  <div className="grid justify-items-center gap-2 text-center">
                    <span className="grid size-11 place-items-center rounded-full border border-border bg-muted text-muted-foreground"><ArrowDownToLine aria-hidden="true" className="size-5" /></span>
                    <p className="text-sm font-medium text-foreground-secondary">{m.workflow_canvas_media_gallery_empty()}</p>
                  </div>
                </div>
              ) : (
                visibleNodes.map((node) => (
                  <GalleryNodeSection
                    dialogOpen={open}
                    excludedItems={excludedItems}
                    historyOnly={mode === 'history'}
                    key={node.nodeId}
                    node={node}
                    onLocateNode={onLocateNode}
                    onToggleNode={(selected) => toggleNodeSelection(node.nodeId, selected)}
                    onToggleSelection={toggleSelection}
                    selectionDisabled={selectedCount >= 500}
                    selectedItems={selectedItems}
                    selectedNode={selectedNodeIds.has(node.nodeId)}
                    workflowId={workflowId}
                  />
                ))
              )}
            </div>
          </ScrollArea>
        </div>

        <div className="flex flex-none flex-col-reverse gap-2 border-t border-border bg-muted/40 px-5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>{selectedCount ? (
              <>
                {m.workflow_canvas_media_gallery_selected({ count: selectedCount })}
              </>
            ) : m.workflow_canvas_media_gallery_selection_hint()}</span>
            {selectedCount ? <Button className="h-auto p-0 text-xs" onClick={() => { setSelectedItems(new Map()); setSelectedNodeIds(new Set()); setExcludedItems(new Map()) }} type="button" variant="link">{m.workflow_canvas_media_gallery_clear_selection()}</Button> : null}
          </div>
          <div className="flex items-center justify-end gap-2">
            {download.isError ? <span className="mr-auto text-xs text-destructive sm:mr-2">{m.workflow_canvas_media_gallery_export_error()}</span> : null}
            <Button disabled={!manifest.data || !hasMedia || download.isPending} onClick={downloadAll} type="button" variant="outline">
              {download.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ArrowDownToLine aria-hidden="true" />}
              {m.workflow_canvas_media_gallery_select_all()}
            </Button>
            <Button disabled={selectedCount === 0 || download.isPending} onClick={downloadSelected} type="button">
              {download.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ArrowDownToLine aria-hidden="true" />}
              {m.workflow_canvas_media_gallery_download_selected()}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

type GalleryFileHandle = {
  createWritable(): Promise<WritableStream<Uint8Array>>
}

const requestGalleryFileHandle = async (): Promise<GalleryFileHandle | 'cancelled' | undefined> => {
  const fileWindow = window as Window & {
    showSaveFilePicker?: (options: { suggestedName: string; types: Array<{ description: string; accept: Record<string, string[]> }> }) => Promise<GalleryFileHandle>
  }
  if (!fileWindow.showSaveFilePicker) return undefined
  try {
    return await fileWindow.showSaveFilePicker({
      suggestedName: 'canvas-media.zip',
      types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }],
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled'
    throw error
  }
}

const saveGalleryArchive = async (response: Response, fileHandle: GalleryFileHandle | undefined): Promise<void> => {
  if (!response.ok) {
    const error = await response.json().catch(() => null) as { error?: { message?: string } } | null
    throw new Error(error?.error?.message ?? `Download failed (${response.status})`)
  }

  const disposition = response.headers.get('Content-Disposition') ?? ''
  const filenameMatch = /filename="?([^";]+)"?/i.exec(disposition)
  const filename = filenameMatch?.[1] ?? 'canvas-media.zip'
  if (fileHandle && response.body) {
    await response.body.pipeTo(await fileHandle.createWritable())
    return
  }

  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
