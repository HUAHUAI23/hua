import { Clapperboard, Image as ImageIcon, LocateFixed, Play } from 'lucide-react'
import type { WorkflowMediaGalleryResource } from '@mina/contracts/modules/workflows'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'

import { MediaImage } from '../../../components/media/MediaImage'
import { useMessages } from '../../../app/i18n-provider'
import { useFullscreenMediaViewerStore } from '../media/fullscreen-media-viewer-store'
import { galleryExportItem } from './media-gallery-model'

interface CanvasMediaGalleryCardProps {
  nodeId: string
  nodeTitle: string
  item: WorkflowMediaGalleryResource
  selected: boolean
  selectionDisabled?: boolean
  onToggleSelection(item: NonNullable<ReturnType<typeof galleryExportItem>>, selected: boolean): void
  onLocateNode(nodeId: string): void
}

export function CanvasMediaGalleryCard({ item, nodeId, nodeTitle, onLocateNode, onToggleSelection, selected, selectionDisabled = false }: CanvasMediaGalleryCardProps) {
  const m = useMessages()
  const poster = item.poster?.kind === 'image'
    ? item.poster
    : item.resource.kind === 'image'
      ? item.resource
      : undefined
  const exportRef = galleryExportItem(nodeId, item)
  const label = item.resource.kind === 'video' ? m.workflow_canvas_video() : m.workflow_canvas_image()

  return (
    <article className="group relative min-w-0 overflow-hidden rounded-md border border-border bg-background transition-colors hover:border-input">
      <Button
        aria-label={`${nodeTitle} · ${label}`}
        className="relative block h-auto w-full overflow-hidden rounded-none border-0 bg-transparent p-0 text-left hover:bg-transparent"
        onClick={() => useFullscreenMediaViewerStore.getState().open({
          nodeId,
          poster: item.poster,
          resource: item.resource,
          title: nodeTitle,
        })}
        type="button"
        variant="ghost"
      >
        <div className="relative aspect-[16/10] w-full overflow-hidden bg-muted">
          {poster ? (
            <MediaImage
              alt=""
              className="size-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
              decoding="async"
              loading="lazy"
              source={{ type: 'media', media: poster }}
            />
          ) : (
            <div className="grid size-full place-items-center text-muted-foreground">
              {item.resource.kind === 'video' ? <Clapperboard aria-hidden="true" size={22} /> : <ImageIcon aria-hidden="true" size={22} />}
            </div>
          )}
          {item.resource.kind === 'video' ? (
            <span className="absolute inset-0 grid place-items-center text-background">
              <span className="grid size-8 place-items-center rounded-full bg-foreground/75">
                <Play aria-hidden="true" className="ml-0.5 size-3.5 fill-current" />
              </span>
            </span>
          ) : null}
          {item.isCurrent ? (
            <span className="absolute bottom-2 left-2 rounded-sm bg-background/90 px-1.5 py-0.5 text-micro font-medium text-foreground shadow-sm">
              {m.workflow_canvas_media_gallery_current()}
            </span>
          ) : null}
        </div>
      </Button>
      <Button
        aria-label={`${m.workflow_canvas_media_gallery_locate_node()}: ${nodeTitle}`}
        className="absolute left-2 top-2 z-10 size-7 border border-border bg-background/95 p-0 text-foreground-secondary shadow-sm hover:bg-background hover:text-foreground"
        onClick={(event) => {
          event.stopPropagation()
          onLocateNode(nodeId)
        }}
        size="icon"
        title={m.workflow_canvas_media_gallery_locate_node()}
        type="button"
        variant="ghost"
      >
        <LocateFixed aria-hidden="true" className="size-3.5" />
      </Button>
      <Checkbox
        aria-label={m.workflow_canvas_select_output({ label, index: item.resource.index + 1 })}
        checked={selected}
        className="absolute right-2 top-2 z-10 border-border bg-background/95 shadow-sm"
        disabled={!exportRef || selectionDisabled && !selected}
        onCheckedChange={(checked) => exportRef && onToggleSelection(exportRef, checked === true)}
      />
    </article>
  )
}
