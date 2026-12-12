import { Maximize2, Minus, Plus } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'

import type { WebMessages } from '../../lib/i18n-messages'
import { MediaImage } from './MediaImage'
import { imageSourceKey, type ImageMediaSource } from './media-source'
import { constrainImageTransform, fitImageTransform, maxImageZoom, zoomImageAt, type ImageViewSize } from './image-view-transform'

interface ZoomableMediaImageProps {
  alt: string
  messages: WebMessages
  source: ImageMediaSource
}

export function ZoomableMediaImage(props: ZoomableMediaImageProps) {
  return <ImageViewport key={imageSourceKey(props.source)} {...props} />
}

function ImageViewport({ alt, messages: m, source }: ZoomableMediaImageProps) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const imageSize = useRef<ImageViewSize>({ width: 0, height: 0 })
  const viewportSize = useRef<ImageViewSize>({ width: 0, height: 0 })
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null)
  const [transform, setTransform] = useState(fitImageTransform)
  const [loaded, setLoaded] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [zoomInput, setZoomInput] = useState('100')
  const zoomPercent = Math.round(transform.scale * 100)

  useEffect(() => { setZoomInput(String(zoomPercent)) }, [zoomPercent])

  const zoom = useCallback((factor: number, point = { x: 0, y: 0 }) => {
    setTransform(current => zoomImageAt(current, current.scale * factor, point, viewportSize.current, imageSize.current))
  }, [])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const observer = new ResizeObserver(() => {
      viewportSize.current = { width: viewport.clientWidth, height: viewport.clientHeight }
      setTransform(current => constrainImageTransform(current, viewportSize.current, imageSize.current))
    })
    observer.observe(viewport)
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const rect = viewport.getBoundingClientRect()
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1)
      zoom(Math.exp(-Math.max(-100, Math.min(100, delta)) * 0.002), {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2,
      })
    }
    viewport.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      observer.disconnect()
      viewport.removeEventListener('wheel', onWheel)
    }
  }, [zoom])

  const commitZoomInput = (input: string) => {
    const percent = Number(input.trim().replace(/%$/, ''))
    if (!Number.isFinite(percent) || !input.trim()) {
      setZoomInput(String(zoomPercent))
      return
    }
    const scale = Math.max(1, Math.min(maxImageZoom, percent / 100))
    setTransform(current => zoomImageAt(current, scale, { x: 0, y: 0 }, viewportSize.current, imageSize.current))
    setZoomInput(String(Math.round(scale * 100)))
  }

  return (
    <div className="grid size-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)_auto] overflow-hidden">
      <div
        ref={viewportRef}
        className="grid size-full min-h-0 touch-none select-none place-items-center overflow-hidden"
        style={{ cursor: transform.scale > 1 ? dragging ? 'grabbing' : 'grab' : 'zoom-in' }}
        onDoubleClick={event => {
          const rect = event.currentTarget.getBoundingClientRect()
          if (transform.scale > 1) setTransform(fitImageTransform)
          else zoom(2, { x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 })
        }}
        onPointerDown={event => {
          if (event.button !== 0 || transform.scale <= 1 || drag.current) return
          event.preventDefault()
          event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
          setDragging(true)
        }}
        onPointerMove={event => {
          const previous = drag.current
          if (!previous || previous.pointerId !== event.pointerId) return
          const dx = event.clientX - previous.x
          const dy = event.clientY - previous.y
          drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
          setTransform(current => constrainImageTransform({ ...current, x: current.x + dx, y: current.y + dy }, viewportSize.current, imageSize.current))
        }}
        onPointerUp={event => {
          if (drag.current?.pointerId === event.pointerId) event.currentTarget.releasePointerCapture(event.pointerId)
        }}
        onLostPointerCapture={() => { drag.current = null; setDragging(false) }}
        onPointerCancel={() => { drag.current = null; setDragging(false) }}
      >
        <MediaImage
          alt={alt}
          className="block size-full min-h-0 min-w-0 object-contain"
          decoding="async"
          draggable={false}
          fallback={<div className="grid min-h-40 place-items-center px-4 text-center text-sm text-foreground-quaternary">{m.workflow_canvas_preview_unavailable()}</div>}
          onLoad={event => {
            imageSize.current = { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }
            setLoaded(true)
          }}
          onError={() => setLoaded(false)}
          source={source}
          style={{ transform: `translate(${transform.x}px, ${transform.y}px) scale(${transform.scale})` }}
        />
      </div>
      <footer className="flex min-w-0 items-center justify-center gap-3 border-t border-border px-3 py-2 md:justify-between">
        <p className="hidden min-w-0 truncate text-xs text-muted-foreground md:block">{transform.scale > 1 ? m.workflow_canvas_image_pan_hint() : m.workflow_canvas_image_zoom_hint()}</p>
        <div className="flex shrink-0 items-center gap-1">
          <HoverTooltip label={m.workflow_canvas_zoom_out()}>
            <Button aria-label={m.workflow_canvas_zoom_out()} disabled={!loaded || transform.scale <= 1} onClick={() => zoom(1 / 1.25)} size="icon" type="button" variant="ghost"><Minus aria-hidden="true" /></Button>
          </HoverTooltip>
          <HoverTooltip label={m.workflow_canvas_image_zoom_percent_hint()}>
            <div className="relative w-20">
              <Input aria-label={m.workflow_canvas_zoom_percent()} className="pr-6 text-center text-xs tabular-nums" disabled={!loaded} inputMode="decimal" value={zoomInput}
                onChange={event => setZoomInput(event.currentTarget.value)} onBlur={event => commitZoomInput(event.currentTarget.value)}
                onKeyDown={event => {
                  event.stopPropagation()
                  if (event.key === 'Enter') event.currentTarget.blur()
                  if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.value = String(zoomPercent); setZoomInput(String(zoomPercent)); event.currentTarget.blur() }
                }} />
              <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-xs text-muted-foreground">%</span>
            </div>
          </HoverTooltip>
          <HoverTooltip label={m.workflow_canvas_zoom_in()}>
            <Button aria-label={m.workflow_canvas_zoom_in()} disabled={!loaded || transform.scale >= maxImageZoom} onClick={() => zoom(1.25)} size="icon" type="button" variant="ghost"><Plus aria-hidden="true" /></Button>
          </HoverTooltip>
          <Button className="ml-2" disabled={!loaded || transform.scale === 1} onClick={() => setTransform(fitImageTransform)} type="button" variant="ghost"><Maximize2 aria-hidden="true" />{m.workflow_canvas_fit_image()}</Button>
        </div>
      </footer>
    </div>
  )
}
