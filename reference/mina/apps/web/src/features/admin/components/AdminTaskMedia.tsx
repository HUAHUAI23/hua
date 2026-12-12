import { useState } from 'react'
import type { NodeOutputResource, TaskResource } from '@mina/contracts/modules/tasks'
import { AudioLines, ExternalLink, FileQuestion, Film, Image as ImageIcon, Play } from 'lucide-react'

import { Badge } from '@mina/ui/components/badge'
import { cn } from '@mina/ui/lib/utils'

import { FullscreenMediaViewer, type FullscreenMediaViewerItem } from '../../../components/media/FullscreenMediaViewer'
import { MediaImage } from '../../../components/media/MediaImage'
import { MediaVideo } from '../../../components/media/MediaVideo'
import { adminTaskResourceContentUrl } from '../../../lib/media-url'
import type { WebMessages } from '../../../lib/i18n-messages'

/**
 * A task resource as the shared media components expect it, pointed at the
 * task-scoped administration content route rather than at the owner's own
 * media endpoint, which an operator cannot read.
 */
export const adminMediaResource = (taskId: string, resource: {
  id: string
  kind: 'audio' | 'image' | 'video'
  outputIndex?: number | undefined
  role?: NodeOutputResource['role'] | undefined
}): NodeOutputResource => ({
  id: resource.id,
  index: resource.outputIndex ?? 0,
  kind: resource.kind,
  role: resource.role ?? (resource.kind === 'video' ? 'generated_video' : 'generated_image'),
  url: adminTaskResourceContentUrl({ resourceId: resource.id, taskId }),
})

const kindIcon = {
  audio: AudioLines,
  image: ImageIcon,
  video: Film,
} as const

const fallbackClassName = 'grid size-full place-items-center text-foreground-quaternary'

function KindFallback({ kind }: { kind: 'audio' | 'image' | 'video' }) {
  const Icon = kindIcon[kind] ?? FileQuestion
  return (
    <span className={fallbackClassName}>
      <Icon aria-hidden="true" className="size-4" strokeWidth={1.75} />
    </span>
  )
}

/**
 * The table's thumbnail. A video renders its own first frame through
 * `preload="metadata"` rather than streaming, so a page of rows stays cheap.
 */
export function AdminTaskThumbnail({
  className,
  kind,
  resourceId,
  taskId,
}: {
  className?: string
  kind: 'audio' | 'image' | 'video'
  resourceId: string
  taskId: string
}) {
  const resource = adminMediaResource(taskId, { id: resourceId, kind })

  return (
    <span
      className={cn(
        'relative flex size-10 flex-none items-center justify-center overflow-hidden rounded-md bg-surface-container-high',
        className,
      )}
    >
      {kind === 'image' ? (
        <MediaImage
          alt=""
          className="size-full object-cover"
          decoding="async"
          fallback={<KindFallback kind={kind} />}
          // A page is 25 rows; only the ones actually on screen should cost a
          // signed read.
          loading="lazy"
          source={{ media: resource, type: 'media' }}
        />
      ) : kind === 'video' ? (
        <>
          <MediaVideo
            className="size-full object-cover"
            fallback={<KindFallback kind={kind} />}
            muted
            playsInline
            preload="metadata"
            resource={resource}
          />
          <span
            aria-hidden="true"
            className="absolute grid size-5 place-items-center rounded-full bg-foreground/70 text-background"
          >
            <Play className="size-3" />
          </span>
        </>
      ) : (
        <KindFallback kind={kind} />
      )}
    </span>
  )
}

const cardClassName = 'group grid gap-0 overflow-hidden rounded-md border border-border-subtle bg-surface-container-lowest text-left'
const frameClassName = 'relative grid aspect-video w-full place-items-center overflow-hidden bg-surface-container-high'

/**
 * Every media file a run touched, grouped by direction. Outputs come first:
 * an operator opening a task is looking at what it produced, and the inputs are
 * context for that.
 */
export function AdminTaskMediaGrid({
  m,
  resources,
  taskId,
}: {
  m: WebMessages
  resources: TaskResource[]
  taskId: string
}) {
  const [viewerItem, setViewerItem] = useState<FullscreenMediaViewerItem>()
  const outputs = resources.filter((resource) => resource.direction === 'output')
  const inputs = resources.filter((resource) => resource.direction === 'input')

  const group = (label: string, items: TaskResource[]) => items.length === 0 ? null : (
    <div className="grid gap-2">
      <div className="flex items-center gap-2">
        <span className="text-xs font-medium text-foreground-secondary">{label}</span>
        <span className="text-xs text-muted-foreground">{items.length}</span>
      </div>
      {/* Two columns: the sheet is narrow, and a third column turns every
          caption into an ellipsis. */}
      <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0">
        {items.map((resource) => {
          const media = adminMediaResource(taskId, resource)
          const playable = resource.kind === 'image' || resource.kind === 'video'
          return (
            <li className={cardClassName} key={resource.id}>
              <button
                aria-label={m.admin_tasks_detail_media_open()}
                className="block w-full cursor-zoom-in border-0 bg-transparent p-0 focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none disabled:cursor-default"
                disabled={!playable}
                onClick={() => setViewerItem({ resource: media, title: resource.role ?? resource.kind })}
                type="button"
              >
                <span className={frameClassName}>
                  {resource.kind === 'image' ? (
                    <MediaImage
                      alt=""
                      className="size-full object-cover"
                      decoding="async"
                      fallback={<KindFallback kind={resource.kind} />}
                      loading="lazy"
                      source={{ media, type: 'media' }}
                    />
                  ) : resource.kind === 'video' ? (
                    <>
                      <MediaVideo
                        className="size-full object-cover"
                        fallback={<KindFallback kind={resource.kind} />}
                        muted
                        playsInline
                        preload="metadata"
                        resource={media}
                      />
                      <span
                        aria-hidden="true"
                        className="absolute grid size-8 place-items-center rounded-full bg-foreground/70 text-background"
                      >
                        <Play className="size-4" />
                      </span>
                    </>
                  ) : (
                    <KindFallback kind={resource.kind} />
                  )}
                </span>
              </button>
              <span className="grid gap-1 px-2.5 py-2">
                <span className="flex items-center justify-between gap-2">
                  <Badge
                    className="rounded-md border-border bg-surface-container-high text-foreground-secondary"
                    variant="outline"
                  >
                    {resource.direction === 'input'
                      ? m.admin_tasks_detail_input()
                      : m.admin_tasks_detail_output()}
                  </Badge>
                  <a
                    aria-label={m.admin_tasks_detail_media_open()}
                    className="flex size-6 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    href={media.url}
                    rel="noreferrer"
                    target="_blank"
                  >
                    <ExternalLink aria-hidden="true" className="size-3.5" />
                  </a>
                </span>
                <span
                  className="truncate text-xs text-muted-foreground"
                  title={resource.role ? `${resource.kind} · ${resource.role}` : resource.kind}
                >
                  {resource.kind}
                  {resource.role ? ` · ${resource.role}` : ''}
                </span>
                <span className="truncate font-mono text-micro text-foreground-quaternary" title={resource.url}>
                  {resource.url}
                </span>
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )

  return (
    <div className="grid gap-3">
      {group(m.admin_tasks_detail_output(), outputs)}
      {group(m.admin_tasks_detail_input(), inputs)}
      <FullscreenMediaViewer
        item={viewerItem}
        messages={m}
        onOpenChange={(open) => {
          if (!open) {
            setViewerItem(undefined)
          }
        }}
      />
    </div>
  )
}
