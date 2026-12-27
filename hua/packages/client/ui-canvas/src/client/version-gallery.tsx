/** Horizontal history of generation outputs below a canvas node. */
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import type { NodeMediaView, SelectedOutput } from '@hua/contracts'
import type { MediaObjectId, NodeId } from '@hua/ids'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import type { CanvasMediaVariant, CanvasTranslate } from './node-registry.ts'
import { buildNodeVersionGallery, formatVersionLabel } from './version-gallery-model.ts'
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
  const { mediaView, kind } = props
  const model = useMemo(() => buildNodeVersionGallery(mediaView, kind), [mediaView, kind])
  const current = model.items.find(item => item.key === model.effectiveKey)
  if (!current) return null
  return <>
    <span className={css.versionLabel} data-node-version={current.versionNumber}>{formatVersionLabel(current)}</span>
    {model.items.length > 1 && props.onSelectOutput && <OutputStrip key={props.nodeId} {...props} model={model} />}
  </>
}

function OutputStrip({ model, urlFor, t, onSelectOutput, nodeTitle }: VersionGalleryProps & {
  model: ReturnType<typeof buildNodeVersionGallery>
}) {
  const [state, setState] = useState<'idle' | 'pending' | 'failed'>('idle')
  const [broken, setBroken] = useState<ReadonlySet<MediaObjectId>>(() => new Set())
  const scroll = useRef<HTMLDivElement>(null)
  const strip = useVirtualizer({
    horizontal: true,
    count: model.items.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 85,
    overscan: 4,
    initialRect,
    observeElementRect: (instance, cb) => observeElementRect(instance, rect => { cb(rect.width ? rect : initialRect) }),
  })
  const active = model.items.findIndex(item => item.key === model.effectiveKey)
  useLayoutEffect(() => {
    if (active >= 0 && scroll.current?.clientWidth) strip.scrollToIndex(active, { align: 'auto' })
  }, [strip, active, model.effectiveKey])

  async function select(selected: SelectedOutput) {
    setState('pending')
    try {
      await onSelectOutput?.(selected)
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
          const item = model.items[index]
          if (!item) return null
          const { mediaId, taskId } = item
          return <button key={item.key} style={{ left: start + 4 }} type="button" disabled={state === 'pending'}
            data-testid={`version-select-${item.key}`} aria-pressed={index === active}
            aria-label={`${t('selectVersion')} ${formatVersionLabel(item)}`}
            onClick={event => { event.stopPropagation(); void select({ taskId, index: item.index }) }}>
            {broken.has(mediaId)
              ? <span aria-hidden="true">{formatVersionLabel(item)}</span>
              : <img src={urlFor(mediaId, 'thumb')} alt="" loading="lazy" draggable={false}
                  onError={() => { setBroken(current => new Set(current).add(mediaId)) }} />}
          </button>
        })}
      </div>
    </div>
    {state === 'failed' && <span role="alert">{t('versionSelectFailed')}</span>}
  </div>
}
