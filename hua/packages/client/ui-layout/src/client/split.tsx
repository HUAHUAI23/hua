import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import type { CanvasId } from '@hua/ids'
import type { CanvasView } from '@hua/canvas-yjs/types'
import type { CanvasPanelInjected } from './panel.tsx'
import css from './panel.module.css'

type Mode = 'docked' | 'canvas' | 'closed'
const MIN = 280
const MAX = 640 // canvas_view_state accepts 280–640 px.
const EDGE = 56

/** Keep a usable canvas beside the conversation, including after a window resize. */
export function clampConversationWidth(width: number, total: number): number {
  return Math.round(Math.max(MIN, Math.min(width, MAX, total ? total - 380 : MAX)))
}

function restoredMode(view?: CanvasView): Mode {
  return view?.mode === 'canvas' || view?.mode === 'collapsed' ? 'canvas' : 'docked'
}

function isNarrow(total: number) {
  return total > 0 && total <= 720
}

/** A closed panel and a narrow single column are local to this window. */
export function useCanvasSplit(actions: CanvasPanelInjected, id: CanvasId | undefined, initial: CanvasView | undefined) {
  const workspace = useRef<HTMLElement>(null)
  const conversation = useRef<HTMLElement>(null)
  const openButton = useRef<HTMLButtonElement>(null)
  const expandButton = useRef<HTMLButtonElement>(null)
  const [total, setTotal] = useState(0)
  const [preferred, setPreferred] = useState(initial?.width)
  const [preview, setPreviewWidth] = useState<number>()
  const [requested, setRequested] = useState(() => restoredMode(initial))
  const [saveFailed, setSaveFailed] = useState(false)
  const revision = useRef(0)
  const reading = useRef<{ body: HTMLElement; top: number } | null>(null)
  const narrow = isNarrow(total)
  const mode: Mode = !id || requested === 'closed' ? 'closed' : narrow ? 'canvas' : requested
  const previewing = preview !== undefined
  const previous = useRef({ mode, previewing, total })
  const width = clampConversationWidth(preview ?? preferred ?? total / 3, total)
  const style = { '--conversation-width': String(width) + 'px' } as CSSProperties

  // Read the committed split before reflow can clamp scrollTop. Conversation owns bottom-follow.
  const rememberReading = useCallback(() => {
    if (previous.current.mode !== 'docked' || previous.current.previewing || reading.current) return
    const body = conversation.current?.querySelector<HTMLElement>('[data-conversation-scroll]')
    reading.current = body && body.scrollTop + body.clientHeight < body.scrollHeight - 1
      ? { body, top: body.scrollTop } : null
  }, [])

  useLayoutEffect(() => {
    const element = workspace.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const size = entry.contentRect.width
      // The sidebar can return one layout after the split does.
      if (size !== previous.current.total) rememberReading()
      if (isNarrow(size)) setPreviewWidth(undefined)
      setTotal(size)
    })
    setTotal(element.clientWidth)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [rememberReading])
  useLayoutEffect(() => {
    revision.current++
    setPreferred(initial?.width)
    setRequested(restoredMode(initial))
    setSaveFailed(false)
    setPreviewWidth(undefined)
  }, [id, initial?.width, initial?.mode])

  const setPreview = (size: number | undefined) => {
    if (size !== undefined) rememberReading()
    setPreviewWidth(size)
  }
  const save = useCallback((next: Mode, size = preferred) => {
    if (next !== 'docked') rememberReading()
    setRequested(next)
    setPreviewWidth(undefined)
    if (!id || next === 'closed') return
    setPreferred(size)
    const current = ++revision.current
    setSaveFailed(false)
    void actions.saveView({ canvasId: id, mode: next, width: size ?? clampConversationWidth(total / 3, total) }).catch(() => {
      if (current === revision.current) setSaveFailed(true)
    })
  }, [actions, id, preferred, rememberReading, total])

  const reveal = useCallback(() => { save(narrow ? 'closed' : 'docked') }, [narrow, save])
  const showCanvas = useCallback(() => { setRequested('docked') }, [])
  const retrySave = useCallback(() => { save(requested) }, [requested, save])
  useLayoutEffect(() => {
    const from = previous.current.mode
    previous.current = { mode, previewing, total }
    if (from === mode || document.activeElement?.closest('[role="dialog"]')) return
    const button = mode === 'closed' ? openButton : expandButton
    if (!conversation.current?.contains(document.activeElement) || mode === 'canvas') button.current?.focus({ preventScroll: true })
  }, [mode, previewing, total])

  useLayoutEffect(() => {
    const saved = reading.current
    if (!saved) return
    const { body, top } = saved
    if (!id || !conversation.current?.contains(body)) {
      reading.current = null
      return
    }
    if (mode === 'canvas' || previewing) return
    if (mode === 'docked') {
      body.scrollTop = top
      if (Math.abs(body.scrollTop - top) < 1) {
        reading.current = null
        return
      }
    }
    // A later resize can make the saved offset reachable. A new scroll takes priority.
    const landed = body.scrollTop
    const onScroll = () => {
      if (body.scrollTop !== landed) reading.current = null
    }
    body.addEventListener('scroll', onScroll)
    return () => { body.removeEventListener('scroll', onScroll) }
  }, [id, mode, previewing, total])

  return { workspace, conversation, expandButton, openButton, mode, narrow, width, total, style, save, reveal, showCanvas, retrySave, saveFailed, setPreview }
}

type Split = ReturnType<typeof useCanvasSplit>

/** Pointer movement previews a width. Only a completed gesture changes the stored preference. */
export function Divider({ split, label }: { split: Split; label: string }) {
  const { total, width, setPreview, save } = split
  const drag = useRef<{ pointer: number; start: number; width: number } | null>(null)
  return <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={label} title={label}
    aria-valuemin={MIN} aria-valuemax={clampConversationWidth(MAX, total)} aria-valuenow={width}
    className={css.resize}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { pointer: event.pointerId, start: event.clientX, width }
    }}
    onPointerMove={event => {
      const start = drag.current
      if (start?.pointer === event.pointerId) setPreview(start.width + event.clientX - start.start)
    }}
    onPointerUp={event => {
      const start = drag.current
      if (start?.pointer !== event.pointerId) return
      drag.current = null
      const offset = event.clientX - start.start
      if (!offset) { setPreview(undefined); return }
      const position = start.width + offset
      if (position <= EDGE) save('canvas')
      else if (position >= total - EDGE) save('closed')
      else save('docked', clampConversationWidth(position, total))
    }}
    onLostPointerCapture={event => {
      if (drag.current?.pointer !== event.pointerId) return
      drag.current = null
      setPreview(undefined)
    }}
    onDoubleClick={() => { save('docked', clampConversationWidth(total / 3, total)) }}
    onKeyDown={event => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
      event.preventDefault()
      save('docked', clampConversationWidth(width + (event.key === 'ArrowRight' ? 20 : -20), total))
    }}
  />
}

/** Reserve the live composer height below the surface, including multi-line drafts and pending approvals. */
export function useComposerHeight(workspace: RefObject<HTMLElement | null>, wide: boolean, bound: boolean) {
  useLayoutEffect(() => {
    const root = workspace.current
    if (!wide || !root || typeof ResizeObserver === 'undefined') return
    const seat = root.querySelector<HTMLElement>('[data-composer-seat], [data-first-message]')
    if (!seat) return
    const measure = () => { root.style.setProperty('--composer-height', String(seat.offsetHeight) + 'px') }
    const observer = new ResizeObserver(measure)
    observer.observe(seat)
    measure()
    return () => {
      observer.disconnect()
      root.style.removeProperty('--composer-height')
    }
  }, [workspace, wide, bound])
}
