import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { WorkspacePromotionCrop } from '@mina/contracts/modules/workspace-promotions'
import { Loader2, Minus, Plus, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Slider } from '@mina/ui/components/slider'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { clampCrop, imagePlacement, initialCrop, maxZoom, panCrop, PROMOTION_ASPECT, renderPromotionCrop, zoomCrop, zoomOf, type ImageSize } from '../../domain/promotion-crop'

const FRAME_SHARE = 0.82
const KEY_STEP_PX = 8

export interface PromotionCropResult { crop: WorkspacePromotionCrop; output: Blob }

export function PromotionCropDialog({ source, initial, themeLabel, onCancel, onConfirm }: {
  source: Blob | undefined
  initial?: WorkspacePromotionCrop | undefined
  themeLabel: string
  onCancel(): void
  onConfirm(result: PromotionCropResult): void
}) {
  const { messages: m } = useI18n()
  const [url, setUrl] = useState<string>()
  const [image, setImage] = useState<ImageSize>()
  const [crop, setCrop] = useState<WorkspacePromotionCrop>()
  const [viewportWidth, setViewportWidth] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [busy, setBusy] = useState(false)
  const [viewportNode, setViewportNode] = useState<HTMLDivElement | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())

  useEffect(() => {
    setImage(undefined)
    setCrop(undefined)
    if (!source) { setUrl(undefined); return }
    const next = URL.createObjectURL(source)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [source])

  useEffect(() => {
    if (!viewportNode) return
    const observer = new ResizeObserver(([entry]) => {
      setViewportWidth(entry!.contentRect.width)
      setViewportHeight(entry!.contentRect.height)
    })
    observer.observe(viewportNode)
    return () => observer.disconnect()
  }, [viewportNode])

  const frameWidth = Math.min(viewportWidth * FRAME_SHARE, viewportHeight * PROMOTION_ASPECT * FRAME_SHARE)
  const frameAt = (viewportWidth - frameWidth) / 2
  const frameHeight = frameWidth / PROMOTION_ASPECT
  const frameTop = (viewportHeight - frameHeight) / 2
  const placement = image && crop && frameWidth ? imagePlacement(image, crop, frameWidth, frameAt, frameTop) : undefined

  const onLoad = (event: React.SyntheticEvent<HTMLImageElement>) => {
    const size = { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }
    setImage(size)
    setCrop(initial ? clampCrop(size, initial) : initialCrop(size))
  }
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const previous = pointers.current.get(event.pointerId)
    if (!previous || !image || !frameWidth) return
    const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)?.[1]
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (other) {
      const before = Math.hypot(previous.x - other.x, previous.y - other.y)
      const after = Math.hypot(event.clientX - other.x, event.clientY - other.y)
      if (before > 0) setCrop(current => current ? zoomCrop(image, current, zoomOf(image, current) * after / before) : current)
      return
    }
    setCrop(current => current ? panCrop(image, current, event.clientX - previous.x, event.clientY - previous.y, frameWidth) : current)
  }
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => { pointers.current.delete(event.pointerId) }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!image || !crop || !frameWidth) return
    const step = event.shiftKey ? KEY_STEP_PX * 5 : KEY_STEP_PX
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }
    const move = moves[event.key]
    if (move) setCrop(current => current ? panCrop(image, current, move[0], move[1], frameWidth) : current)
    else if (event.key === '+' || event.key === '=') setCrop(current => current ? zoomCrop(image, current, zoomOf(image, current) * 1.1) : current)
    else if (event.key === '-') setCrop(current => current ? zoomCrop(image, current, zoomOf(image, current) / 1.1) : current)
    else return
    event.preventDefault()
  }
  const zoomBy = (factor: number) => { if (image && crop) setCrop(zoomCrop(image, crop, zoomOf(image, crop) * factor)) }
  const reset = () => { if (image) setCrop(initial ? clampCrop(image, initial) : initialCrop(image)) }
  const confirm = async () => {
    if (!source || !crop) return
    setBusy(true)
    try {
      const rounded = {
        x: Math.round(crop.x),
        y: Math.round(crop.y),
        width: Math.round(crop.width),
        height: Math.round(crop.width / PROMOTION_ASPECT),
      }
      onConfirm({ crop: rounded, output: await renderPromotionCrop(source, rounded) })
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return <Dialog open={Boolean(source)} onOpenChange={open => { if (!open && !busy) onCancel() }}>
    <DialogContent closeLabel={m.workspace_promo_close()} className="grid max-h-[calc(100dvh-1rem)] w-[min(56rem,calc(100%-1rem))] grid-rows-[auto_minmax(0,1fr)_auto] gap-3 overflow-hidden p-4 sm:max-w-none">
      <DialogHeader className="min-w-0 pr-8">
        <DialogTitle>{m.workspace_promo_crop_title()} · {themeLabel}</DialogTitle>
        <DialogDescription className="leading-5">{m.workspace_promo_crop_hint()}</DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_5.5rem] items-center gap-3 overflow-y-auto sm:grid-cols-[minmax(0,1fr)_12rem] sm:overflow-hidden">
        <div className="grid min-w-0 gap-2">
          <div className="grid min-w-0 place-items-center">
            <div ref={setViewportNode} role="group" tabIndex={0} aria-label={m.workspace_promo_crop_area()}
            className="relative aspect-[4/3] w-full max-w-[50dvh] cursor-grab touch-none overflow-hidden rounded-md bg-muted select-none focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none active:cursor-grabbing"
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onKeyDown={onKeyDown}>
            {url ? <img src={url} alt="" draggable={false} onLoad={onLoad} className="pointer-events-none absolute max-w-none"
              style={placement ? { left: placement.left, top: placement.top, width: placement.width, height: placement.height } : { visibility: 'hidden' }} /> : null}
            {frameWidth ? <>
              <div aria-hidden="true" className="pointer-events-none absolute bg-overlay" style={{ insetInline: 0, top: 0, height: frameTop }} />
              <div aria-hidden="true" className="pointer-events-none absolute bg-overlay" style={{ insetInline: 0, bottom: 0, height: frameTop }} />
              <div aria-hidden="true" className="pointer-events-none absolute bg-overlay" style={{ left: 0, top: frameTop, width: frameAt, height: frameHeight }} />
              <div aria-hidden="true" className="pointer-events-none absolute bg-overlay" style={{ right: 0, top: frameTop, width: frameAt, height: frameHeight }} />
              <div aria-hidden="true" className="pointer-events-none absolute rounded-sm border border-background/90"
                style={{ left: frameAt, top: frameTop, width: frameWidth, height: frameHeight }} />
            </> : null}
            {!placement ? <div className="absolute inset-0 grid place-items-center"><Loader2 aria-hidden="true" className="size-5 animate-spin text-muted-foreground" /></div> : null}
            </div>
          </div>
          <div className="flex min-w-0 items-center gap-1">
            <Button size="icon-sm" variant="ghost" aria-label={m.community_zoom_out()} disabled={!crop} onClick={() => zoomBy(1 / 1.2)}><Minus aria-hidden="true" /></Button>
            <Slider aria-label={m.community_zoom()} className="min-w-0 flex-1" min={1} max={image ? maxZoom(image) : 1} step={0.01} disabled={!crop}
              value={[image && crop ? zoomOf(image, crop) : 1]} onValueChange={([value]) => { if (image && crop && value) setCrop(zoomCrop(image, crop, value)) }} />
            <Button size="icon-sm" variant="ghost" aria-label={m.community_zoom_in()} disabled={!crop} onClick={() => zoomBy(1.2)}><Plus aria-hidden="true" /></Button>
            <Button size="sm" variant="ghost" className="px-1.5" disabled={!crop} onClick={reset}><RotateCcw aria-hidden="true" />{m.community_crop_reset()}</Button>
          </div>
        </div>
        <div className="grid min-w-0 content-center justify-items-center gap-2">
          <span className="max-w-full text-center text-xs leading-4 text-muted-foreground">{m.workspace_promo_crop_preview()}</span>
          {url && image && crop ? <CropPreview url={url} image={image} crop={crop} /> : <div className="aspect-[4/3] w-full overflow-hidden rounded-md border border-border bg-muted" />}
        </div>
      </div>
      <DialogFooter className="mx-0 mb-0 shrink-0 flex-row justify-end rounded-none border-border bg-background p-0 pt-3 sm:flex-row">
        <Button variant="ghost" disabled={busy} onClick={onCancel}>{m.community_cancel()}</Button>
        <Button disabled={!crop || busy} onClick={() => void confirm()}>{busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.workspace_promo_crop_confirm()}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

function CropPreview({ url, image, crop }: { url: string; image: ImageSize; crop: WorkspacePromotionCrop }) {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!node) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width))
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  const placement = width ? imagePlacement(image, crop, width) : undefined
  return <div ref={setNode} className="relative aspect-[4/3] w-full overflow-hidden rounded-md border border-border bg-muted">
    {placement ? <img src={url} alt="" className="pointer-events-none absolute max-w-none" style={{ left: placement.left, top: placement.top, width: placement.width, height: placement.height }} /> : null}
  </div>
}
