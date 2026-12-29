/** 960px non-destructive image crop modal shared by the canvas toolbar, context menu, and fullscreen viewer. */
import { Button, Dialog, Notice } from '@hua/ui-kit/client'
import type { CanvasCropAspect, CanvasCropImageInput, CanvasCropImageResult, CanvasCropRect } from '@hua/canvas/types'
import type { CanvasEdge, CanvasNode, ModelKey } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'
import type { GenerationModelOption } from '../types.ts'
import {
  applyCropPointerDrag,
  CROP_DIALOG_ASPECTS,
  fitAspectCropBox,
  isCropDirty,
  nudgeCropBox,
  resolveVideoModelCropWarnings,
  scaleCropBox,
  type CropDragHandle,
  type ImageBounds,
} from './crop-geometry.ts'
import css from './image-crop.module.css'
import type { CanvasMediaVariant, CanvasTranslate } from './node-registry.ts'

/** Target node and captured source image opened in {@link ImageCropDialog}. */
export interface ImageCropTarget {
  readonly nodeId: NodeId
  readonly mediaId: MediaObjectId
  readonly title: string
}

/** Props for {@link ImageCropDialog}. */
export interface ImageCropDialogProps {
  readonly canvasId: CanvasId
  readonly target: ImageCropTarget
  readonly nodes: readonly CanvasNode[]
  readonly edges: readonly CanvasEdge[]
  readonly models: readonly GenerationModelOption[]
  readonly defaultVideoModelKey?: ModelKey | undefined
  readonly urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  readonly t: CanvasTranslate
  readonly onCrop: (request: CanvasCropImageInput) => Promise<CanvasCropImageResult>
  readonly onClose: () => void
}

interface ActiveDrag {
  readonly pointerId: number
  readonly handle: CropDragHandle
  readonly startClientX: number
  readonly startClientY: number
  readonly startRect: CanvasCropRect
}

const HANDLE_SPECS: readonly { readonly id: Exclude<CropDragHandle, 'move'>; readonly classKey: string }[] = [
  { id: 'nw', classKey: 'handleNw' },
  { id: 'n', classKey: 'handleN' },
  { id: 'ne', classKey: 'handleNe' },
  { id: 'e', classKey: 'handleE' },
  { id: 'se', classKey: 'handleSe' },
  { id: 's', classKey: 'handleS' },
  { id: 'sw', classKey: 'handleSw' },
  { id: 'w', classKey: 'handleW' },
]

function aspectLabel(aspect: CanvasCropAspect, t: CanvasTranslate): string {
  switch (aspect) {
    case 'free': return t('cropRatioFree')
    case 'original': return t('cropRatioOriginal')
    default: return aspect
  }
}

/**
 * Render the 960px image crop dialog with aspect presets, pointer handles, keyboard controls,
 * dirty-discard confirmation, and live video-model minimum-size warnings.
 * @param props - Captured image target, live canvas context, model catalog, and Host crop bridge.
 * @returns Portaled 960px crop dialog.
 */
export function ImageCropDialog({
  canvasId,
  target,
  nodes,
  edges,
  models,
  defaultVideoModelKey,
  urlFor,
  t,
  onCrop,
  onClose,
}: ImageCropDialogProps) {
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [natural, setNatural] = useState<ImageBounds>()
  const [aspect, setAspect] = useState<CanvasCropAspect>('free')
  const [rect, setRect] = useState<CanvasCropRect>()
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const imageBoxRef = useRef<HTMLDivElement>(null)
  const cropFrameRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<ActiveDrag | null>(null)

  const dirty = useMemo(() => isCropDirty(natural, rect, aspect), [aspect, natural, rect])

  const warnings = useMemo(() => {
    if (!rect) return []
    return resolveVideoModelCropWarnings({
      nodeId: target.nodeId,
      rect,
      nodes,
      edges,
      models,
      defaultVideoModelKey,
    })
  }, [defaultVideoModelKey, edges, models, nodes, rect, target.nodeId])

  const selectAspect = useCallback((nextAspect: CanvasCropAspect) => {
    setAspect(nextAspect)
    setSaveError(false)
    if (!natural) return
    if (nextAspect === 'free') return
    const center = rect
      ? { cx: rect.x + rect.width / 2, cy: rect.y + rect.height / 2 }
      : undefined
    setRect(fitAspectCropBox(natural, nextAspect, center))
  }, [natural, rect])

  const resetSelection = useCallback(() => {
    if (!natural) return
    setAspect('free')
    setSaveError(false)
    setRect({ x: 0, y: 0, width: natural.width, height: natural.height })
    cropFrameRef.current?.focus()
  }, [natural])

  const startDrag = useCallback((handle: CropDragHandle, event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !rect || !natural || saving) return
    event.preventDefault()
    event.stopPropagation()
    dragRef.current = {
      pointerId: event.pointerId,
      handle,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startRect: rect,
    }
    const container = imageBoxRef.current
    if (container && typeof container.setPointerCapture === 'function') {
      container.setPointerCapture(event.pointerId)
    }
    cropFrameRef.current?.focus()
  }, [natural, rect, saving])

  const moveDrag = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current
    const container = imageBoxRef.current
    if (!active || active.pointerId !== event.pointerId || !natural || !container) return
    const box = container.getBoundingClientRect()
    if (box.width <= 0 || box.height <= 0) return
    const dx = ((event.clientX - active.startClientX) * natural.width) / box.width
    const dy = ((event.clientY - active.startClientY) * natural.height) / box.height
    setSaveError(false)
    setRect(applyCropPointerDrag(natural, active.startRect, active.handle, dx, dy, aspect))
  }, [aspect, natural])

  const endDrag = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const active = dragRef.current
    if (!active || active.pointerId !== event.pointerId) return
    dragRef.current = null
    if (typeof event.currentTarget.releasePointerCapture === 'function') {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch (_releaseError) {
        // Synthetic pointer events in unit tests do not hold active browser pointer capture.
      }
    }
  }, [])

  const confirmCrop = useCallback(() => {
    if (!rect || !natural || saving || loadState !== 'ready') return
    setSaving(true)
    setSaveError(false)
    void onCrop({
      canvasId,
      nodeId: target.nodeId,
      sourceMediaId: target.mediaId,
      rect,
      aspect,
    }).then(() => {
      onClose()
    }, () => {
      setSaveError(true)
      setSaving(false)
    })
  }, [aspect, canvasId, loadState, natural, onClose, onCrop, rect, saving, target.mediaId, target.nodeId])

  const handleFrameKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (!natural || !rect || saving) return
    const step = event.shiftKey ? 10 : 1
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      setRect(nudgeCropBox(natural, rect, -step, 0))
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      setRect(nudgeCropBox(natural, rect, step, 0))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setRect(nudgeCropBox(natural, rect, 0, -step))
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      setRect(nudgeCropBox(natural, rect, 0, step))
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault()
      setRect(scaleCropBox(natural, rect, 10, aspect))
    } else if (event.key === '-') {
      event.preventDefault()
      setRect(scaleCropBox(natural, rect, -10, aspect))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      confirmCrop()
    }
  }, [aspect, confirmCrop, natural, rect, saving])

  const handlePresetKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const index = CROP_DIALOG_ASPECTS.indexOf(aspect)
    const nextIndex = (index + (event.key === 'ArrowRight' ? 1 : -1) + CROP_DIALOG_ASPECTS.length) % CROP_DIALOG_ASPECTS.length
    const next = CROP_DIALOG_ASPECTS[nextIndex]
    if (!next) return
    selectAspect(next)
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="radio"]')
    buttons[nextIndex]?.focus()
  }, [aspect, selectAspect])

  const leftPct = natural && rect ? (rect.x / natural.width) * 100 : 0
  const topPct = natural && rect ? (rect.y / natural.height) * 100 : 0
  const widthPct = natural && rect ? (rect.width / natural.width) * 100 : 100
  const heightPct = natural && rect ? (rect.height / natural.height) * 100 : 100

  return (
    <Dialog
      title={t('cropImage')}
      description={target.title}
      size="lg"
      dirty={dirty}
      busy={saving}
      testId="canvas-image-crop-dialog"
      t={t}
      onClose={onClose}
      footer={
        <>
          <span className={css.footerHint}>{t('cropKeyboardHint')}</span>
          <Button disabled={saving} onClick={onClose}>{t('cancel')}</Button>
          <Button
            variant="primary"
            data-testid="crop-confirm-button"
            disabled={loadState !== 'ready' || !rect || saving}
            onClick={confirmCrop}
          >
            {t(saving ? 'croppingImage' : 'confirmCrop')}
          </Button>
        </>
      }
    >
      <div className={css.layout}>
        <div className={css.toolbar}>
          <div
            className={css.presets}
            role="radiogroup"
            aria-label={t('cropRatio')}
            onKeyDown={handlePresetKeyDown}
          >
            {CROP_DIALOG_ASPECTS.map(option => {
              const active = option === aspect
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  className={css.presetButton}
                  data-crop-aspect={option}
                  disabled={loadState !== 'ready' || saving}
                  onClick={() => { selectAspect(option) }}
                >
                  {aspectLabel(option, t)}
                </button>
              )
            })}
          </div>
          <div className={css.readoutGroup}>
            {rect && (
              <output className={css.dimensions} data-testid="crop-dimensions">
                {`${rect.width} × ${rect.height} px`}
              </output>
            )}
            {natural && (
              <span className={css.sourceDimensions}>
                {t('cropOriginalDimensions', { width: natural.width, height: natural.height })}
              </span>
            )}
            <Button
              size="sm"
              disabled={!dirty || saving || loadState !== 'ready'}
              onClick={resetSelection}
            >
              {t('cropReset')}
            </Button>
          </div>
        </div>

        <div className={css.stage}>
          {loadState === 'error' ? (
            <p className={css.statusText} role="alert">{t('previewFailed')}</p>
          ) : (
            <div
              ref={imageBoxRef}
              className={css.imageBox}
              data-testid="crop-image-stage"
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              <img
                className={css.sourceImage}
                src={urlFor(target.mediaId, 'original')}
                alt={target.title}
                draggable={false}
                onLoad={event => {
                  const img = event.currentTarget
                  const width = img.naturalWidth
                  const height = img.naturalHeight
                  if (width > 0 && height > 0) {
                    setNatural({ width, height })
                    setRect({ x: 0, y: 0, width, height })
                    setLoadState('ready')
                  } else {
                    setLoadState('error')
                  }
                }}
                onError={() => {
                  setLoadState('error')
                }}
              />
              {loadState === 'ready' && natural && rect && (
                <>
                  <div className={css.scrim} style={{ top: 0, left: 0, right: 0, height: `${topPct}%` }} />
                  <div
                    className={css.scrim}
                    style={{ top: `${topPct + heightPct}%`, left: 0, right: 0, bottom: 0 }}
                  />
                  <div
                    className={css.scrim}
                    style={{ top: `${topPct}%`, left: 0, width: `${leftPct}%`, height: `${heightPct}%` }}
                  />
                  <div
                    className={css.scrim}
                    style={{
                      top: `${topPct}%`,
                      left: `${leftPct + widthPct}%`,
                      right: 0,
                      height: `${heightPct}%`,
                    }}
                  />
                  <div
                    ref={cropFrameRef}
                    role="group"
                    tabIndex={0}
                    data-modal-autofocus=""
                    data-testid="crop-selection-box"
                    aria-label={t('cropSelectionLabel', { width: rect.width, height: rect.height })}
                    className={css.cropFrame}
                    style={{
                      left: `${leftPct}%`,
                      top: `${topPct}%`,
                      width: `${widthPct}%`,
                      height: `${heightPct}%`,
                    }}
                    onPointerDown={event => { startDrag('move', event) }}
                    onKeyDown={handleFrameKeyDown}
                  >
                    <div className={css.gridRow} />
                    <div className={css.gridCol} />
                    {HANDLE_SPECS.map(handle => (
                      <span
                        key={handle.id}
                        aria-hidden="true"
                        data-crop-handle={handle.id}
                        className={`${css.handle} ${css[handle.classKey] ?? ''}`}
                        onPointerDown={event => { startDrag(handle.id, event) }}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
          {loadState === 'loading' && (
            <p className={css.statusText} role="status">{t('cropLoadingImage')}</p>
          )}
        </div>

        {warnings.map(warning => (
          <div key={warning.modelKey} data-testid="crop-video-min-warning">
            <Notice tone="warning">
              {t('cropBelowVideoMin', {
                width: rect?.width ?? 0,
                height: rect?.height ?? 0,
                model: warning.modelName,
                minWidth: warning.minWidth,
                minHeight: warning.minHeight,
              })}
            </Notice>
          </div>
        ))}

        {saveError && (
          <Notice tone="danger">{t('cropSaveFailed')}</Notice>
        )}
      </div>
    </Dialog>
  )
}
