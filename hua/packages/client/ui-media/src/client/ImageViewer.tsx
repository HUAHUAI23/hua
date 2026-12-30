import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  formatBytes,
  MAX_ZOOM,
  MIN_ZOOM,
  resolveOriginalUrl,
  ZOOM_STEP,
  type MediaViewerItem,
} from './media-url.ts'
import css from './media.module.css'

/** Props for {@link ImageViewer}. */
export interface ImageViewerProps {
  /** Image item to display at original resolution. */
  readonly item: MediaViewerItem
  /** Localized string lookup bound to `huaMedia`. */
  readonly t: PropsLocale<'huaMedia'>['t']
  /** Optional viewer close callback invoked before launching an external editor dialog. */
  readonly onClose?: (() => void) | undefined
}

interface PanOffset {
  readonly x: number
  readonly y: number
}

interface DragOrigin {
  readonly pointerId: number
  readonly startX: number
  readonly startY: number
  readonly originX: number
  readonly originY: number
}

/**
 * Full-resolution image viewer with on-demand same-origin loading, zoom/pan controls, metadata, and retry.
 * @param props - Image item and locale helper.
 * @returns Rendered image stage and footer controls.
 */
export function ImageViewer({ item, t, onClose }: ImageViewerProps) {
  const url = resolveOriginalUrl(item)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(url ? 'loading' : 'error')
  const [attempt, setAttempt] = useState(0)
  const viewport = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState<{ width: number; height: number }>()
  const [view, setView] = useState<{ scale?: number; pan: PanOffset }>({ pan: { x: 0, y: 0 } })
  const [dragging, setDragging] = useState(false)
  const [natural, setNatural] = useState<{ width: number; height: number } | undefined>(undefined)
  const dragRef = useRef<DragOrigin | null>(null)

  useLayoutEffect(() => {
    const element = viewport.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setAvailable(entry.contentRect)
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])

  const fit = natural && available && available.width && available.height
    ? Math.min(1, available.width / natural.width, available.height / natural.height)
    : 1
  const minimum = Math.min(MIN_ZOOM, fit)
  const zoom = view.scale ?? fit
  const { pan } = view

  const adjust = useCallback((delta: number, x = 0, y = 0) => {
    setView(current => {
      const before = current.scale ?? fit
      const scale = Math.max(minimum, Math.min(MAX_ZOOM, before + delta))
      const ratio = scale / before
      return { scale, pan: { x: x + (current.pan.x - x) * ratio, y: y + (current.pan.y - y) * ratio } }
    })
  }, [fit, minimum])

  useLayoutEffect(() => {
    const element = viewport.current
    if (!element || status !== 'ready') return
    const wheel = (event: WheelEvent) => {
      if (!event.deltaY) return
      event.preventDefault()
      const { left, top, width, height } = element.getBoundingClientRect()
      adjust(event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP, event.clientX - left - width / 2, event.clientY - top - height / 2)
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => { element.removeEventListener('wheel', wheel) }
  }, [adjust, status])

  const handleRetry = useCallback(() => {
    if (!url) return
    setStatus('loading')
    setAttempt(count => count + 1)
  }, [url])

  const handlePointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || status !== 'ready') return
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
    }
    setDragging(true)
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId)
    }
  }, [pan.x, pan.y, status])

  const handlePointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    setView(current => ({ ...current, pan: {
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    } }))
  }, [])

  const stopDragging = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    setDragging(false)
    if (typeof event.currentTarget.releasePointerCapture === 'function') {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }, [])

  const width = natural?.width ?? item.width
  const height = natural?.height ?? item.height
  const sizeLabel = formatBytes(item.bytes)
  const alt = item.title?.trim() || t('untitled')

  return <>
    <div
      className={css.imageViewport}
      data-testid="hua-media-image-viewport"
      data-dragging={dragging}
      ref={viewport}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={stopDragging}
      onPointerCancel={stopDragging}
    >
      {url && status !== 'error' && (
        <img
          key={attempt}
          className={css.image}
          src={url}
          alt={alt}
          data-hidden={status !== 'ready'}
          style={{ transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` }}
          onLoad={event => {
            const img = event.currentTarget
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setNatural({ width: img.naturalWidth, height: img.naturalHeight })
            }
            setStatus('ready')
          }}
          onError={() => {
            setStatus('error')
          }}
        />
      )}
      {status === 'loading' && (
        <div className={css.statusPanel} role="status">
          <p className={css.statusText}>{t('loadingImage')}</p>
        </div>
      )}
      {status === 'error' && (
        <div className={css.statusPanel} role="alert">
          <p className={css.statusText}>{t('loadError')}</p>
          {url && (
            <button type="button" className={css.primaryButton} onClick={handleRetry}>
              {t('retry')}
            </button>
          )}
        </div>
      )}
    </div>
    <footer className={css.footer}>
      <ul className={css.metaList} data-testid="hua-media-meta">
        {width !== undefined && height !== undefined && (
          <li>{t('dimensions').replace('{width}', String(width)).replace('{height}', String(height))}</li>
        )}
        {item.mime && <li>{item.mime}</li>}
        {sizeLabel && <li>{sizeLabel}</li>}
      </ul>
      <div className={css.toolbar}>
        <button
          type="button"
          className={css.button}
          aria-label={t('zoomOut')}
          disabled={status !== 'ready' || zoom <= minimum}
          onClick={() => { adjust(-ZOOM_STEP) }}
        >
          −
        </button>
        <output className={css.timeDisplay} data-testid="hua-media-zoom">
          {Math.round(zoom * 100)}%
        </output>
        <button
          type="button"
          className={css.button}
          aria-label={t('zoomIn')}
          disabled={status !== 'ready' || zoom >= MAX_ZOOM}
          onClick={() => { adjust(ZOOM_STEP) }}
        >
          +
        </button>
        <button
          type="button"
          className={css.button}
          disabled={view.scale === undefined && pan.x === 0 && pan.y === 0}
          onClick={() => { setView({ pan: { x: 0, y: 0 } }) }}
        >
          {t('zoomReset')}
        </button>
        <button type="button" className={css.button} disabled={status !== 'ready'}
          onClick={() => { setView({ scale: 1, pan: { x: 0, y: 0 } }) }}>
          {t('actualSize')}
        </button>
        {item.onCrop && (
          <button
            type="button"
            className={css.button}
            data-testid="hua-media-crop"
            disabled={status !== 'ready'}
            onClick={() => {
              onClose?.()
              item.onCrop?.()
            }}
          >
            {t('crop')}
          </button>
        )}
        {item.onAnnotate && (
          <button
            type="button"
            className={css.button}
            data-testid="hua-media-annotate"
            disabled={status !== 'ready'}
            onClick={() => {
              onClose?.()
              item.onAnnotate?.()
            }}
          >
            {t('annotate')}
          </button>
        )}
      </div>
    </footer>
  </>
}
