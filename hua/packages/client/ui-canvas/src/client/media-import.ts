import { LocalUploadMediaSchema, type LocalUploadMedia } from '@hua/contracts'
import type { MediaObjectId } from '@hua/ids'
import { useEffect, useRef, useState, type HTMLAttributes } from 'react'
import { CANVAS_UPLOAD_PATH } from '../types.ts'
import { nodeSize } from './node-size.ts'

const storyImageType = 'application/x-hua-story-image'
const storyImage = LocalUploadMediaSchema.pick({ mediaObjectId: true, name: true })

const columns = 3
const columnGap = 240
const rowGap = 64

type ReferenceErrorKey = 'mediaWriteFailed' | 'duplicateReference' | 'referenceBusy' | 'unsupportedReferenceImages' | 'framesWithReferences' | 'connectionSlotLimit'
type Point = { x: number; y: number }

function ownsFiles(target: EventTarget | null) {
  return target instanceof Element && !target.closest(
    'input, textarea, select, [contenteditable], [role="textbox"], [role="menu"], .react-flow__panel, aside, [data-canvas-dock]',
  ) && (target.matches('[data-canvas-surface]') || target.closest('.react-flow__pane, .react-flow__node, .react-flow__edge'))
}

/** Keep file gestures scoped to the active canvas. A cancelled picker creates no draft. */
export function useMediaImport(
  canvasId: string, disabled: boolean, pointAt: (x?: number, y?: number) => Point | undefined,
  create: (media: LocalUploadMedia, topLeft: Point) => Promise<boolean>,
  focus: () => void,
  defaultSize?: { w: number; h: number },
  attach?: (target: string, media: MediaObjectId) => ReferenceErrorKey | undefined,
) {
  const picker = useRef<HTMLInputElement>(null)
  const anchor = useRef<Point | undefined>(undefined)
  const active = useRef<AbortController | undefined>(undefined)
  const latest = useRef({ attach, disabled })
  latest.current = { attach, disabled }
  type Failure = ReferenceErrorKey | 'mediaImportFailed' | 'mediaUnavailable' | 'mediaFfmpegUnavailable'
  const [state, setState] = useState<'idle' | 'uploading' | Failure>('idle')
  useEffect(() => {
    setState('idle')
    anchor.current = undefined
    return () => {
      active.current?.abort()
      active.current = undefined
    }
  }, [canvasId])

  async function ingest(files: File[], point = anchor.current ?? pointAt(), audioOnly = false, replace?: (media: LocalUploadMedia) => Promise<void>) {
    if (disabled || active.current || !point || !files.length) return
    focus()
    const controller = new AbortController()
    active.current = controller
    setState('uploading')
    let failure: Failure | undefined
    let row: { left: number; top: number; x: number; bottom: number; count: number } | undefined
    for (const file of files) {
      if (controller.signal.aborted) return
      try {
        if (!file.size || (file.type && !/^(image|video|audio)\//.test(file.type))) {
          failure ??= 'mediaImportFailed'
          continue
        }
        const response = await fetch(CANVAS_UPLOAD_PATH, { method: 'POST', body: file, signal: controller.signal })
        if (!response.ok) {
          const body: unknown = await response.json()
          if (body && typeof body === 'object' && 'code' in body && body.code === 'HUA_MEDIA_UNAVAILABLE') {
            if (/^(audio|video)\//.test(file.type) || !file.type) failure = 'mediaFfmpegUnavailable'
            else failure ??= 'mediaUnavailable'
          } else failure ??= 'mediaImportFailed'
          continue
        }
        const media = LocalUploadMediaSchema.parse(await response.json())
        if (audioOnly && media.kind !== 'audio') {
          failure = 'mediaImportFailed'
          continue
        }
        controller.signal.throwIfAborted()
        const named = { ...media, uploaded: true as const, name: file.name.trim() || media.mediaObjectId }
        if (replace) {
          await replace(named)
          break
        }
        const { w, h } = nodeSize({ nodeType: 'local_upload', media }, defaultSize)
        // Only the first successful upload is centered on the drop point.
        const x = row?.x ?? point.x - w / 2
        const y = row?.top ?? point.y - h / 2
        const created = await create(named, { x, y })
        if (!created) {
          failure ??= 'mediaWriteFailed'
          continue
        }
        row ??= { left: x, top: y, x, bottom: y, count: 0 }
        row.x = x + w + columnGap
        row.bottom = Math.max(row.bottom, y + h)
        if (++row.count === columns) {
          row.x = row.left
          row.top = row.bottom + rowGap
          row.count = 0
        }
      } catch {
        failure ??= 'mediaImportFailed'
      }
    }
    if (controller.signal.aborted) return
    active.current = undefined
    setState(failure ?? 'idle')
  }

  async function dropStoryImage(payload: string | { mediaObjectId: MediaObjectId; name: string }, point?: Point, target?: string) {
    if (latest.current.disabled || active.current || (!point && !target)) return
    const controller = new AbortController()
    active.current = controller
    focus()
    setState('uploading')
    try {
      const image = typeof payload === 'string' ? storyImage.parse(JSON.parse(payload)) : payload
      const response = await fetch('/hua/media/' + image.mediaObjectId, { method: 'HEAD', signal: controller.signal })
      const mimeType = response.headers.get('content-type')
      if (!response.ok || !mimeType?.startsWith('image/')) throw new Error('HUA_ASSET_MEDIA_INVALID')
      controller.signal.throwIfAborted()
      if (target) {
        const current = latest.current
        setState(current.disabled || !current.attach ? 'mediaWriteFailed' : current.attach(target, image.mediaObjectId) ?? 'idle')
        return
      }
      if (!point) return
      const media = { ...image, kind: 'image' as const, mimeType }
      const { w, h } = nodeSize({ nodeType: 'local_upload', media }, defaultSize)
      const created = await create(media, { x: point.x - w / 2, y: point.y - h / 2 })
      if (!controller.signal.aborted) setState(created ? 'idle' : 'mediaWriteFailed')
    } catch {
      if (!controller.signal.aborted) setState('mediaImportFailed')
    } finally {
      if (active.current === controller) active.current = undefined
    }
  }

  const handlers: HTMLAttributes<HTMLDivElement> = {
    onPointerDownCapture(event) {
      if (ownsFiles(event.target)) anchor.current = pointAt(event.clientX, event.clientY)
    },
    onPaste(event) {
      if (disabled || active.current || event.defaultPrevented || !ownsFiles(event.target) || !event.clipboardData.files.length) return
      event.preventDefault()
      event.stopPropagation()
      void ingest(Array.from(event.clipboardData.files))
    },
    onDragOver(event) {
      if (!event.dataTransfer.types.some(type => type === 'Files' || type === storyImageType) || !ownsFiles(event.target)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = disabled || active.current ? 'none' : 'copy'
    },
    onDrop(event) {
      if (!event.dataTransfer.types.some(type => type === 'Files' || type === storyImageType) || !ownsFiles(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      const point = pointAt(event.clientX, event.clientY)
      if (event.dataTransfer.types.includes(storyImageType)) {
        const node = event.target instanceof Element
          ? event.target.closest<HTMLElement>('.react-flow__node-image_generation, .react-flow__node-video_generation') : null
        void dropStoryImage(event.dataTransfer.getData(storyImageType), point, node?.dataset.id)
      } else {
        void ingest(Array.from(event.dataTransfer.files), point)
      }
    },
  }
  return { handlers, picker, state, ingest, dropStoryImage, dismiss: () => { setState('idle') }, choose(point: Point, audioOnly: boolean) {
    if (!picker.current) return
    picker.current.multiple = !audioOnly
    picker.current.accept = audioOnly ? 'audio/*,.wav,.mp3,.m4a,.ogg' : 'image/*,video/*,audio/*'
    anchor.current = point
    focus()
    picker.current.click()
  } }
}
