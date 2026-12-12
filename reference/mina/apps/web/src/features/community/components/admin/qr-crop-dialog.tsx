import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { CommunityCrop } from '@mina/contracts/modules/community'
import { Loader2, Minus, Plus, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Slider } from '@mina/ui/components/slider'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { clampCrop, imagePlacement, initialCrop, maxZoom, panCrop, renderCrop, zoomCrop, zoomOf, type ImageSize } from '../../domain/qr-crop'
import { CommunityQrTile } from '../community-qr-tile'

/** The frame's share of the viewport: the dimmed margin shows what is being left out. */
const FRAME_SHARE = 0.76
const KEY_STEP_PX = 8

export interface QrCropResult { crop: CommunityCrop; qr: Blob }

/**
 * Cutting the code out of a shared poster: the square frame stays put and the image moves under
 * it — dragged, zoomed with the slider, the wheel or two fingers, or moved with the keyboard. The
 * preview beside it is the tile visitors will see.
 */
export function QrCropDialog({ source, initial, onCancel, onConfirm }: {
  /** The image to cut from; the dialog is open while one is given. */
  source: Blob | undefined
  /** Where an earlier cut of the same image was. */
  initial?: CommunityCrop | undefined
  onCancel(): void
  onConfirm(result: QrCropResult): void
}) {
  const { messages: m } = useI18n()
  const [url, setUrl] = useState<string>()
  const [image, setImage] = useState<ImageSize>()
  const [crop, setCrop] = useState<CommunityCrop>()
  const [viewport, setViewport] = useState(0)
  const [busy, setBusy] = useState(false)
  // A callback ref: the dialog mounts its content a render later, and the observers must follow it.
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

  // The viewport follows the dialog's width; the frame is a fixed share of it.
  useEffect(() => {
    if (!viewportNode) return
    const observer = new ResizeObserver(([entry]) => setViewport(entry!.contentRect.width))
    observer.observe(viewportNode)
    return () => observer.disconnect()
  }, [viewportNode])

  // Wheel zoom needs a non-passive listener to keep the dialog from scrolling instead.
  useEffect(() => {
    const node = viewportNode
    if (!node || !image) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      setCrop(current => current ? zoomCrop(image, current, zoomOf(image, current) * Math.exp(-event.deltaY * 0.0015)) : current)
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [viewportNode, image])

  const frame = viewport * FRAME_SHARE
  const frameAt = (viewport - frame) / 2
  const placement = image && crop && frame ? imagePlacement(image, crop, frame, frameAt) : undefined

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
    if (!previous || !image || !frame) return
    const others = [...pointers.current.entries()].filter(([id]) => id !== event.pointerId).map(([, point]) => point)
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (others.length === 1) {
      // Two fingers: the change in their distance is the zoom.
      const other = others[0]!
      const before = Math.hypot(previous.x - other.x, previous.y - other.y)
      const after = Math.hypot(event.clientX - other.x, event.clientY - other.y)
      if (before > 0) setCrop(current => current ? zoomCrop(image, current, zoomOf(image, current) * (after / before)) : current)
      return
    }
    setCrop(current => current ? panCrop(image, current, event.clientX - previous.x, event.clientY - previous.y, frame) : current)
  }
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => { pointers.current.delete(event.pointerId) }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!image || !crop || !frame) return
    const step = event.shiftKey ? KEY_STEP_PX * 5 : KEY_STEP_PX
    const moves: Record<string, [number, number]> = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }
    const move = moves[event.key]
    if (move) setCrop(panCrop(image, crop, move[0], move[1], frame))
    else if (event.key === '+' || event.key === '=') setCrop(zoomCrop(image, crop, zoomOf(image, crop) * 1.1))
    else if (event.key === '-') setCrop(zoomCrop(image, crop, zoomOf(image, crop) / 1.1))
    else return
    event.preventDefault()
  }

  const zoomBy = (factor: number) => { if (image && crop) setCrop(zoomCrop(image, crop, zoomOf(image, crop) * factor)) }
  const reset = () => { if (image) setCrop(initial ? clampCrop(image, initial) : initialCrop(image)) }

  const confirm = async () => {
    if (!source || !crop) return
    setBusy(true)
    try {
      const rounded = { x: Math.round(crop.x), y: Math.round(crop.y), size: Math.round(crop.size) }
      onConfirm({ crop: rounded, qr: await renderCrop(source, rounded) })
    } catch (error) {
      toast.error(getErrorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return <Dialog open={Boolean(source)} onOpenChange={open => { if (!open && !busy) onCancel() }}>
    <DialogContent closeLabel={m.community_close()} className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{m.community_crop_title()}</DialogTitle>
        <DialogDescription>{m.community_crop_hint()}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_9rem]">
        <div className="grid gap-3">
          <div ref={setViewportNode} role="group" tabIndex={0} aria-label={m.community_crop_area()} aria-roledescription={m.community_crop_area_role()}
            className="relative aspect-square w-full cursor-grab touch-none overflow-hidden rounded-md bg-muted select-none focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none active:cursor-grabbing"
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onKeyDown={onKeyDown}>
            {url ? <img src={url} alt="" draggable={false} onLoad={onLoad} className="pointer-events-none absolute max-w-none"
              style={placement ? { left: placement.left, top: placement.top, width: placement.width, height: placement.height } : { visibility: 'hidden' }} /> : null}
            {/* The dimmed margin is drawn by the frame's spread shadow: one element, no seams. */}
            {frame ? <div aria-hidden="true" className="pointer-events-none absolute rounded-sm border border-white/80 shadow-[0_0_0_100vmax_rgb(0_0_0/0.55)]"
              style={{ left: frameAt, top: frameAt, width: frame, height: frame }} /> : null}
            {!placement ? <div className="absolute inset-0 grid place-items-center"><Loader2 aria-hidden="true" className="size-5 animate-spin text-muted-foreground" /></div> : null}
          </div>
          <div className="flex items-center gap-2">
            <Button size="icon-sm" variant="ghost" aria-label={m.community_zoom_out()} disabled={!crop} onClick={() => zoomBy(1 / 1.2)}><Minus aria-hidden="true" /></Button>
            <Slider aria-label={m.community_zoom()} className="flex-1" min={1} max={image ? maxZoom(image) : 1} step={0.01} disabled={!crop}
              value={[image && crop ? zoomOf(image, crop) : 1]} onValueChange={([value]) => { if (image && crop && value) setCrop(zoomCrop(image, crop, value)) }} />
            <Button size="icon-sm" variant="ghost" aria-label={m.community_zoom_in()} disabled={!crop} onClick={() => zoomBy(1.2)}><Plus aria-hidden="true" /></Button>
            <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={!crop} onClick={reset}><RotateCcw aria-hidden="true" />{m.community_crop_reset()}</Button>
          </div>
        </div>
        <div className="grid content-start gap-2 max-sm:w-32">
          <span className="text-xs text-muted-foreground">{m.community_crop_preview()}</span>
          <CommunityQrTile>
            {url && image && crop ? <PreviewImage url={url} image={image} crop={crop} /> : null}
          </CommunityQrTile>
        </div>
      </div>
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>{m.community_cancel()}</Button>
        <Button disabled={!crop || busy} onClick={() => void confirm()}>{busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.community_crop_confirm()}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

/** The cut at preview size: the same image placed so the square fills the tile. */
function PreviewImage({ url, image, crop }: { url: string; image: ImageSize; crop: CommunityCrop }) {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const [size, setSize] = useState(0)
  useEffect(() => {
    if (!node) return
    const observer = new ResizeObserver(([entry]) => setSize(entry!.contentRect.width))
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  const placement = size ? imagePlacement(image, crop, size) : undefined
  return <div ref={setNode} className="relative size-full">
    {placement ? <img src={url} alt="" className="absolute max-w-none" style={{ left: placement.left, top: placement.top, width: placement.width, height: placement.height }} /> : null}
  </div>
}
