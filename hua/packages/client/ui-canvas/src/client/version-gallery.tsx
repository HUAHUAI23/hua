/**
 * Virtualized multi-version output gallery for image_generation and video_generation node inspectors.
 * Only loads lightweight thumbnails in the list and opens full media in `@hua/ui-media` on demand.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import type { NodeMediaView, SelectedOutput } from '@hua/contracts'
import type { MediaObjectId, NodeId } from '@hua/ids'
import type { MediaViewerOpenRequest } from '@hua/ui-media/client'
import type { CanvasMediaVariant, CanvasTranslate } from './node-registry.ts'
import {
  buildNodeVersionGallery,
  buildVersionViewerRequest,
  formatVersionLabel,
  type NodeVersionGalleryItem,
} from './version-gallery-model.ts'
import css from './surface.module.css'

const ROW_ESTIMATE_PX = 88
const VIRTUAL_INITIAL_RECT = { width: 280, height: 320 } as const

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

interface VersionGalleryRowProps {
  readonly item: NodeVersionGalleryItem
  readonly itemIndex: number
  readonly nodeTitle: string
  readonly thumbUrl: string
  readonly t: CanvasTranslate
  readonly pending: boolean
  readonly canSelect: boolean
  readonly canOpenMedia: boolean
  readonly onSelect: (item: NodeVersionGalleryItem) => void
  readonly onOpenIndex: (index: number) => void
}

const VersionGalleryRow = memo(function VersionGalleryRow({
  item,
  itemIndex,
  nodeTitle,
  thumbUrl,
  t,
  pending,
  canSelect,
  canOpenMedia,
  onSelect,
  onOpenIndex,
}: VersionGalleryRowProps) {
  const [thumbFailed, setThumbFailed] = useState(false)

  useEffect(() => {
    setThumbFailed(false)
  }, [thumbUrl])

  const versionLabel = formatVersionLabel(item)
  const kindLabel = item.kind === 'video' ? t('videoOutput') : t('imageOutput')
  const effectiveLabel = item.isManuallySelected
    ? t('effectiveBadgeManual')
    : item.isEffective
      ? t('effectiveBadgeAuto')
      : undefined
  const selectionMode = item.isManuallySelected ? 'manual' : item.isEffective ? 'auto' : 'inactive'

  const thumbPreview = !thumbFailed ? (
    <img
      className={css.versionThumbImg}
      src={thumbUrl}
      alt={`${nodeTitle} · ${versionLabel}`}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => { setThumbFailed(true) }}
    />
  ) : (
    <span className={css.versionThumbFallback} data-testid={`version-thumb-fallback-${item.key}`}>
      {t('thumbUnavailable')}
    </span>
  )

  return (
    <article
      className={css.versionCard}
      data-testid={`version-item-${item.key}`}
      data-version-key={item.key}
      data-effective={item.isEffective ? 'true' : 'false'}
      data-selection-mode={selectionMode}
    >
      <div className={css.versionThumbWrap}>
        {canOpenMedia ? (
          <button
            type="button"
            className={css.versionThumbButton}
            data-testid={`version-open-${item.key}`}
            aria-haspopup="dialog"
            aria-label={`${t('openInViewer')}: ${nodeTitle} · ${versionLabel}`}
            onClick={() => { onOpenIndex(itemIndex) }}
          >
            {thumbPreview}
            {item.kind === 'video' && (
              <span className={css.versionPlayBadge} aria-hidden="true">▶</span>
            )}
          </button>
        ) : (
          <div className={css.versionThumbStatic}>
            {thumbPreview}
            {item.kind === 'video' && (
              <span className={css.versionPlayBadge} aria-hidden="true">▶</span>
            )}
          </div>
        )}
      </div>

      <div className={css.versionMeta}>
        <div className={css.versionTitleRow}>
          <span className={css.versionLabel}>{versionLabel}</span>
          <span className={css.versionKind}>{kindLabel}</span>
        </div>

        {effectiveLabel && (
          <span
            className={item.isManuallySelected ? css.versionEffectiveManual : css.versionEffectiveAuto}
            data-testid={`version-effective-badge-${item.key}`}
          >
            {effectiveLabel}
          </span>
        )}

        <div className={css.versionCardActions}>
          <button
            type="button"
            className={item.isManuallySelected ? css.versionSelectActive : css.versionSelectButton}
            data-testid={`version-select-${item.key}`}
            aria-pressed={item.isManuallySelected}
            disabled={!canSelect || pending || item.isManuallySelected}
            onClick={() => { onSelect(item) }}
          >
            {item.isManuallySelected ? t('effectiveManual') : t('selectVersion')}
          </button>
          {canOpenMedia && (
            <button
              type="button"
              className={css.versionOpenTextButton}
              data-testid={`version-viewer-${item.key}`}
              onClick={() => { onOpenIndex(itemIndex) }}
            >
              {t('openInViewer')}
            </button>
          )}
        </div>
      </div>
    </article>
  )
})

/**
 * Virtualized multi-version output gallery rendered in generation node inspectors.
 * Displays effective output mode (manual vs auto-latest), switches selected output via Host command,
 * and opens full-resolution images or videos in `@hua/ui-media`.
 * @param props - Node identity, committed mediaView, URL helper, translator, and Host/viewer callbacks.
 * @returns Version gallery section element.
 */
export function VersionGallery({
  nodeId,
  nodeTitle,
  kind,
  mediaView,
  urlFor,
  t,
  onSelectOutput,
  onOpenMedia,
}: VersionGalleryProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const activeNodeIdRef = useRef<NodeId | undefined>(nodeId)
  activeNodeIdRef.current = nodeId
  const [expanded, setExpanded] = useState(false)
  const [selectingKey, setSelectingKey] = useState<string | null>(null)
  const [selectError, setSelectError] = useState<string | undefined>(undefined)

  useEffect(() => () => {
    activeNodeIdRef.current = undefined
  }, [])

  useEffect(() => {
    setSelectingKey(null)
    setSelectError(undefined)
  }, [nodeId])

  const model = useMemo(
    () => buildNodeVersionGallery(mediaView, kind),
    [kind, mediaView],
  )

  const virtualizer = useVirtualizer({
    count: model.items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_ESTIMATE_PX,
    overscan: 4,
    initialRect: VIRTUAL_INITIAL_RECT,
    observeElementRect: (instance, cb) => observeElementRect(instance, rect => {
      cb(rect.height > 0 ? rect : VIRTUAL_INITIAL_RECT)
    }),
  })

  const runSelect = useCallback(async (key: string, selected: SelectedOutput | null) => {
    if (!onSelectOutput || selectingKey !== null) return
    const targetNodeId = nodeId
    setSelectError(undefined)
    setSelectingKey(key)
    try {
      await onSelectOutput(selected)
    } catch {
      if (activeNodeIdRef.current === targetNodeId) {
        setSelectError(t('versionSelectFailed'))
      }
    } finally {
      if (activeNodeIdRef.current === targetNodeId) {
        setSelectingKey(null)
      }
    }
  }, [nodeId, onSelectOutput, selectingKey, t])

  const handleSelectItem = useCallback((item: NodeVersionGalleryItem) => {
    void runSelect(item.key, { taskId: item.taskId, index: item.index })
  }, [runSelect])

  const handleFollowLatest = useCallback(() => {
    void runSelect('auto_latest', null)
  }, [runSelect])

  const handleOpenIndex = useCallback((index: number) => {
    onOpenMedia?.(buildVersionViewerRequest(model.items, index, nodeTitle, urlFor))
  }, [model.items, nodeTitle, onOpenMedia, urlFor])

  const virtualItems = virtualizer.getVirtualItems()

  return (
    <section
      className={css.versionGallery}
      aria-label={t('versionGallery')}
      data-testid="node-version-gallery"
      data-effective-mode={model.mode}
      data-version-count={model.versionCount}
      data-expanded={expanded}
    >
      <header className={css.versionGalleryHeader}>
        <div className={css.versionGalleryTitleRow}>
          <button className={css.versionToggle} type="button" aria-expanded={expanded}
            onClick={() => { setExpanded(value => !value) }}>
            {t('versionGallery')} ({model.items.length})
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <path d="M3 6l5 5 5-5" />
            </svg>
          </button>
          <strong className={css.versionGalleryTitle}>
            {t('versionGallery')}
            {model.items.length > 0 && ` (${model.items.length})`}
          </strong>
          {model.mode !== 'none' && (
            <span
              className={model.mode === 'manual' ? css.versionModeManual : css.versionModeAuto}
              data-testid="version-effective-mode"
            >
              {model.mode === 'manual' ? t('effectiveManual') : t('effectiveAuto')}
            </span>
          )}
        </div>
        {model.mode === 'manual' && onSelectOutput && (
          <button
            type="button"
            className={css.versionFollowLatest}
            data-testid="version-follow-latest"
            disabled={selectingKey !== null}
            onClick={handleFollowLatest}
          >
            {t('followLatest')}
          </button>
        )}
      </header>

      {selectError && (
        <p className={css.inspectorAlert} role="alert" data-testid="version-select-error">
          {selectError}
        </p>
      )}

      {model.items.length === 0 ? (
        <p className={css.versionEmpty} data-testid="version-gallery-empty">
          {t('versionEmpty')}
        </p>
      ) : (
        <div
          ref={scrollRef}
          className={css.versionScrollViewport}
          data-testid="version-gallery-viewport"
          role="list"
        >
          <div
            className={css.versionVirtualInner}
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualItems.map(virtualRow => {
              const item = model.items[virtualRow.index]
              if (!item) return null
              const thumbUrl = urlFor(item.mediaId, 'thumb')
              return (
                <div
                  key={item.key}
                  role="listitem"
                  className={css.versionVirtualRow}
                  style={{
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <VersionGalleryRow
                    item={item}
                    itemIndex={virtualRow.index}
                    nodeTitle={nodeTitle}
                    thumbUrl={thumbUrl}
                    t={t}
                    pending={selectingKey !== null}
                    canSelect={Boolean(onSelectOutput)}
                    canOpenMedia={Boolean(onOpenMedia)}
                    onSelect={handleSelectItem}
                    onOpenIndex={handleOpenIndex}
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
