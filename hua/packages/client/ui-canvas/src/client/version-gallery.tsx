/** Horizontal history of generation outputs and uploads below a canvas node. */
import { VideoPoster } from '@hua/ui-kit/client'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import type { LocalUploadMedia, NodeMediaView, SelectedOutput } from '@hua/contracts'
import type { MediaObjectId, NodeId } from '@hua/ids'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import type { CanvasMediaVariant, CanvasTranslate } from './node-registry.ts'
import { buildNodeVersionGallery, formatVersionLabel, type NodeVersionGalleryItem } from './version-gallery-model.ts'
import css from './surface.module.css'

/** Props for {@link VersionGallery}. */
export interface VersionGalleryProps {
  readonly nodeId: NodeId
  readonly nodeTitle: string
  readonly kind: 'image' | 'video'
  readonly mediaView: NodeMediaView
  readonly urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  readonly t: CanvasTranslate
  readonly onSelectOutput?: ((selected: SelectedOutput | null) => Promise<void> | void) | undefined
  readonly onOpenMedia?: ((request: MediaViewerOpenRequest) => boolean) | undefined
}

const initialRect = { width: 320, height: 48 }

/** Keep the selected thumbnail visible when a new batch arrives or history changes. */
export function VersionGallery(props: VersionGalleryProps) {
  const { mediaView, kind, onSelectOutput } = props
  const model = useMemo(() => buildNodeVersionGallery(mediaView, kind), [mediaView, kind])
  const select = useCallback((item: NodeVersionGalleryItem) =>
    onSelectOutput?.({ taskId: item.taskId, index: item.index }), [onSelectOutput])
  return <Gallery<NodeVersionGalleryItem> {...props} items={model.items} effectiveKey={model.effectiveKey}
    select={onSelectOutput && select} />
}

type SharedProps = Pick<VersionGalleryProps, 'nodeId' | 'nodeTitle' | 't' | 'urlFor'>
type Thumbnail = Pick<NodeVersionGalleryItem, 'key' | 'mediaId' | 'versionNumber' | 'index' | 'batchSize'> & { kind: LocalUploadMedia['kind'] }

/** Upload versions are numbered chronologically and shown newest first, as for generated media. */
export function UploadGallery({ versions, selected, onSelect, ...props }: SharedProps & {
  versions: readonly LocalUploadMedia[]
  selected: number
  onSelect?: ((nodeId: NodeId, index: number) => Promise<void>) | undefined
}) {
  const items = useMemo(() => versions.map(({ mediaObjectId, kind }, index) => ({
    key: `upload:${index}`, mediaId: mediaObjectId, kind, index, batchSize: 1, versionNumber: index + 1,
  })).reverse(), [versions])
  const select = useCallback((item: Thumbnail) => onSelect?.(props.nodeId, item.index), [onSelect, props.nodeId])
  return <Gallery {...props} items={items} effectiveKey={`upload:${selected}`}
    select={onSelect && select} />
}

type GalleryProps<T extends Thumbnail> = SharedProps & {
  items: readonly T[]
  effectiveKey: string | undefined
  select: ((item: T) => Promise<void> | void) | undefined
}

function Gallery<T extends Thumbnail>(props: GalleryProps<T>) {
  const current = props.items.find(item => item.key === props.effectiveKey)
  if (!current) return null
  return <>
    <span className={css.versionLabel} data-node-version={current.versionNumber}>{formatVersionLabel(current)}</span>
    {props.items.length > 1 && props.select && <OutputStrip key={props.nodeId} {...props} />}
  </>
}

function OutputStrip<T extends Thumbnail>({ items, effectiveKey, urlFor, t, select, nodeTitle }: GalleryProps<T>) {
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle')
  const [broken, setBroken] = useState<ReadonlySet<MediaObjectId>>(() => new Set())
  const scroll = useRef<HTMLDivElement>(null)
  const strip = useVirtualizer({
    horizontal: true,
    count: items.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 85,
    overscan: 4,
    initialRect,
    observeElementRect: (instance, cb) => observeElementRect(instance, rect => { cb(rect.width ? rect : initialRect) }),
  })
  const active = items.findIndex(item => item.key === effectiveKey)
  useLayoutEffect(() => {
    if (active >= 0 && scroll.current?.clientWidth) strip.scrollToIndex(active, { align: 'auto' })
  }, [strip, active, effectiveKey])

  async function choose(item: T) {
    setState('pending')
    try {
      await select?.(item)
      setState('idle')
    } catch {
      setState('failed')
    }
  }

  return <div className={`nodrag nopan nowheel ${css.outputStrip}`} data-testid="node-version-gallery"
    role="group" aria-label={`${nodeTitle} · ${t('versions')}`}>
    <div ref={scroll} className={css.outputScroll}>
      <div style={{ width: strip.getTotalSize(), height: 48, position: 'relative' }}>
        {strip.getVirtualItems().map(({ index, start }) => {
          const item = items[index]
          if (!item) return null
          const { mediaId } = item
          return <button key={item.key} style={{ left: start + 4 }} type="button" disabled={state === 'pending'}
            data-testid={`version-select-${item.key}`} aria-pressed={index === active}
            aria-label={`${t('selectVersion')} ${formatVersionLabel(item)}`}
            onClick={event => { event.stopPropagation(); void choose(item) }}>
            {item.kind === 'video' && <VideoPoster src={urlFor(mediaId, 'thumb')} alt={formatVersionLabel(item)} />}
            {item.kind !== 'video' && (item.kind === 'audio' || broken.has(mediaId)
              ? <span aria-hidden="true">{formatVersionLabel(item)}</span>
              : <img src={urlFor(mediaId, 'thumb')} alt="" loading="lazy" draggable={false}
                  onError={() => { setBroken(current => new Set(current).add(mediaId)) }} />)}
          </button>
        })}
      </div>
    </div>
    {state === 'failed' && <span role="alert">{t('versionSelectFailed')}</span>}
  </div>
}
