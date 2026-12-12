import { memo } from 'react'
import type { NodeMediaViewState } from '@mina/contracts/modules/canvas'
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'
import { Clapperboard } from 'lucide-react'

import { MediaImage } from '../../../../../components/media/MediaImage'
import { useMessages } from '../../../../../app/i18n-provider'

interface MediaOutputStripProps {
  mediaView?: NodeMediaViewState | undefined
  onSelect(resource: NodeOutputResource): void
  resources: NodeOutputResource[]
}

export const MediaOutputStrip = memo(function MediaOutputStrip({ mediaView, onSelect, resources }: MediaOutputStripProps) {
  const m = useMessages()

  if (resources.length <= 1) {
    return null
  }
  return (
    <div className="nodrag nopan pointer-events-auto absolute left-1/2 -bottom-[68px] z-20 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-md border border-border bg-surface-container-low p-2">
      {resources.map((resource) => {
        const active = mediaView?.outputResourceId
          ? mediaView.outputResourceId === resource.id
          : mediaView?.outputIndex === resource.index
        return (
          <button
            aria-label={m.workflow_canvas_select_output_number({ index: resource.index + 1 })}
            className="flex aspect-[16/10] h-12 flex-none items-center justify-center overflow-hidden rounded-md border border-border bg-surface-container-high p-0 text-xs font-semibold text-muted-foreground transition-colors duration-150 hover:border-input hover:text-foreground data-[active=true]:border-foreground data-[active=true]:ring-2 data-[active=true]:ring-foreground"
            data-active={active ? 'true' : undefined}
            key={resource.id}
            onClick={(event) => {
              event.stopPropagation()
              onSelect(resource)
            }}
            type="button"
          >
            {resource.kind === 'image' ? (
              <MediaImage
                alt=""
                className="size-full object-cover"
                loading="lazy"
                source={{ type: 'media', media: resource }}
              />
            ) : resource.kind === 'video' || resource.role === 'generated_video' ? (
              <Clapperboard aria-hidden="true" size={15} />
            ) : (
              <span>{resource.index + 1}</span>
            )}
          </button>
        )
      })}
    </div>
  )
})
