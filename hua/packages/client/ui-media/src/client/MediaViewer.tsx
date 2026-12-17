import { useCallback, useEffect, useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ImageViewer } from './ImageViewer.tsx'
import { VideoPlayer } from './VideoPlayer.tsx'
import {
  clampIndex,
  resolveOriginalUrl,
  type MediaViewerItem,
  type MediaViewerSource,
} from './media-url.ts'
import css from './media.module.css'

/** Active state tracked by the frame-wide media viewer overlay. */
export interface MediaViewerState {
  readonly items: readonly MediaViewerItem[]
  readonly index: number
  readonly source?: MediaViewerSource
}

/** Reactive store injected into the `shell.overlay` media viewer entry. */
export interface MediaOverlayStore {
  getState(): MediaViewerState | null
  subscribe(listener: (state: MediaViewerState | null) => void): () => void
  setIndex(index: number): void
  close(): void
}

/** Props for {@link MediaViewerOverlay}. */
export type MediaViewerOverlayProps = PropsRuntime<'shell.overlay'> & PropsLocale<'huaMedia'> & InjectFace<{ store: MediaOverlayStore }>

/**
 * `shell.overlay` entry that mounts {@link MediaViewer} whenever a canvas thumbnail or conversation card opens media.
 * @param props - Slot runtime props, `huaMedia` translator, and injected overlay store.
 * @returns Rendered modal overlay or `null` when closed.
 */
export function MediaViewerOverlay({ store, t }: MediaViewerOverlayProps) {
  const [state, setState] = useState<MediaViewerState | null>(() => store.getState())
  useEffect(() => {
    setState(store.getState())
    return store.subscribe(setState)
  }, [store])

  const handleIndexChange = useCallback((index: number) => {
    store.setIndex(index)
  }, [store])
  const handleClose = useCallback(() => {
    store.close()
  }, [store])

  if (!state) return null
  return (
    <MediaViewer
      items={state.items}
      index={state.index}
      {...(state.source !== undefined && { source: state.source })}
      t={t}
      onIndexChange={handleIndexChange}
      onClose={handleClose}
    />
  )
}

/** Props for {@link MediaViewer}. */
export interface MediaViewerProps {
  /** Ordered media items to display. */
  readonly items: readonly MediaViewerItem[]
  /** Zero-based index of the currently active item. */
  readonly index: number
  /** Originating surface label (`canvas`, `card`, or `gallery`). */
  readonly source?: MediaViewerSource
  /** Localized string lookup bound to `huaMedia`. */
  readonly t: PropsLocale<'huaMedia'>['t']
  /** Change the active item index. */
  readonly onIndexChange: (index: number) => void
  /** Close the viewer. */
  readonly onClose: () => void
}

const SOURCE_LABELS = {
  canvas: 'sourceCanvas',
  card: 'sourceCard',
  gallery: 'sourceGallery',
} as const

function isArrowKeyOwnedByControl(node: EventTarget | null): boolean {
  if (!(node instanceof HTMLElement)) return false
  if (node.isContentEditable) return true
  const tag = node.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return node.getAttribute('role') === 'slider' || node.closest('[role="slider"]') !== null
}

/**
 * Modal media viewer supporting original-resolution images, Range-streamed videos, keyboard navigation, and empty states.
 * @param props - Active items, index, source, locale helper, and navigation callbacks.
 * @returns Rendered modal viewer overlay.
 */
export function MediaViewer({
  items,
  index,
  source,
  t,
  onIndexChange,
  onClose,
}: MediaViewerProps) {
  const safeIndex = clampIndex(index, items.length)
  const active = items[safeIndex]
  const canPrev = items.length > 1 && safeIndex > 0
  const canNext = items.length > 1 && safeIndex < items.length - 1

  const goPrev = useCallback(() => {
    if (canPrev) onIndexChange(safeIndex - 1)
  }, [canPrev, onIndexChange, safeIndex])

  const goNext = useCallback(() => {
    if (canNext) onIndexChange(safeIndex + 1)
  }, [canNext, onIndexChange, safeIndex])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (isArrowKeyOwnedByControl(event.target) || isArrowKeyOwnedByControl(document.activeElement)) {
        return
      }
      if (event.key === 'ArrowLeft') {
        if (canPrev) {
          event.preventDefault()
          onIndexChange(safeIndex - 1)
        }
      } else if (event.key === 'ArrowRight') {
        if (canNext) {
          event.preventDefault()
          onIndexChange(safeIndex + 1)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [canNext, canPrev, onClose, onIndexChange, safeIndex])

  const title = active?.title?.trim() || t('untitled')
  const itemKey = active ? `${safeIndex}:${active.kind}:${active.mediaId ?? resolveOriginalUrl(active)}` : 'empty'

  return (
    <div
      className={css.backdrop}
      role="dialog"
      aria-modal="true"
      aria-label={t('viewerLabel')}
      data-testid="hua-media-viewer"
      data-source={source ?? 'gallery'}
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <header className={css.header}>
        <div className={css.titleGroup}>
          <h2 className={css.title}>{active ? title : t('viewerLabel')}</h2>
          {source && <span className={css.badge}>{t(SOURCE_LABELS[source])}</span>}
          {items.length > 1 && (
            <span className={css.badge} data-testid="hua-media-counter">
              {t('counter').replace('{current}', String(safeIndex + 1)).replace('{total}', String(items.length))}
            </span>
          )}
        </div>
        <div className={css.headerActions}>
          <button type="button" className={css.button} onClick={onClose}>
            {t('close')}
          </button>
        </div>
      </header>

      <div
        className={css.stage}
        onClick={event => {
          if (event.target === event.currentTarget) onClose()
        }}
      >
        {items.length > 1 && (
          <button
            type="button"
            className={`${css.navButton} ${css.navPrev}`}
            aria-label={t('previous')}
            disabled={!canPrev}
            onClick={goPrev}
          >
            ‹
          </button>
        )}

        {!active ? (
          <div className={css.statusPanel} role="status">
            <p className={css.statusText}>{t('empty')}</p>
          </div>
        ) : active.kind === 'video' ? (
          <VideoPlayer key={itemKey} item={active} t={t} />
        ) : (
          <ImageViewer key={itemKey} item={active} t={t} />
        )}

        {items.length > 1 && (
          <button
            type="button"
            className={`${css.navButton} ${css.navNext}`}
            aria-label={t('next')}
            disabled={!canNext}
            onClick={goNext}
          >
            ›
          </button>
        )}
      </div>
    </div>
  )
}
