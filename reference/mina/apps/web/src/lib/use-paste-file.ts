import { useEffect, useRef, type RefObject } from 'react'

/** Files on a clipboard or drop, preferring the item list browsers fill for screenshots. */
export const clipboardFiles = (data: DataTransfer): File[] => {
  const itemFiles = Array.from(data.items)
    .map(item => (item.kind === 'file' ? item.getAsFile() : null))
    .filter((file): file is File => Boolean(file))
  return itemFiles.length > 0 ? itemFiles : Array.from(data.files)
}

const isEditableTarget = (target: EventTarget | null): boolean =>
  target instanceof Element && Boolean(target.closest('textarea,input,select,[contenteditable="true"],[contenteditable=""]'))

/**
 * Whether a paste should become a file upload rather than text. A text field
 * keeps a paste that carries text; a clipboard holding only a file (a
 * screenshot, a copied image) has nothing a text field could take.
 */
export const pasteCarriesOnlyFile = (event: ClipboardEvent | { clipboardData: DataTransfer | null; target: EventTarget | null }, accept: (file: File) => boolean): File | undefined => {
  const data = event.clipboardData
  if (!data) return undefined
  const file = clipboardFiles(data).find(accept)
  if (!file) return undefined
  if (isEditableTarget(event.target) && data.types.includes('text/plain')) return undefined
  return file
}

export interface UsePasteFileOptions {
  /** The area that owns pastes while it is hovered, focused, or was the last thing clicked. */
  areaRef: RefObject<HTMLElement | null>
  enabled: boolean
  accept(file: File): boolean
  onFile(file: File): void
  /**
   * Run before bubbling listeners, so an area the user is plainly working in
   * (a side panel over the canvas) wins over a broader fallback.
   */
  capture?: boolean
  /** Further regions that count as this area, such as the canvas pane behind a dock. */
  extraAreas?: () => ReadonlyArray<Element | null | undefined>
}

/**
 * Ctrl/⌘+V into an upload area without first focusing a control inside it.
 *
 * A browser delivers a paste to the focused element only. Selecting a canvas
 * node, hovering a card or clicking empty space moves no focus, so a paste
 * handler bound to the area never runs — the only way in used to be opening
 * the file picker and cancelling it, which leaves focus on its button. This
 * listens on the window instead and accepts a paste whose target, the pointer,
 * or the last click is inside the area.
 */
export function usePasteFile({ areaRef, enabled, accept, onFile, capture = false, extraAreas }: UsePasteFileOptions): void {
  const lastPointerInside = useRef(false)
  const latest = useRef({ accept, onFile, extraAreas })
  latest.current = { accept, onFile, extraAreas }

  useEffect(() => {
    if (!enabled) return
    const areas = () => [areaRef.current, ...(latest.current.extraAreas?.() ?? [])].filter((area): area is Element => Boolean(area))
    const inside = (target: EventTarget | null) => target instanceof Node && areas().some(area => area.contains(target))
    const handlePointerDown = (event: PointerEvent) => { lastPointerInside.current = inside(event.target) }
    const handlePaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented) return
      const owns = inside(event.target) || areas().some(area => area.matches(':hover'))
        || (lastPointerInside.current && (event.target === document.body || event.target === document.documentElement))
      if (!owns) return
      const file = pasteCarriesOnlyFile(event, latest.current.accept)
      if (!file) return
      event.preventDefault()
      event.stopImmediatePropagation()
      latest.current.onFile(file)
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('paste', handlePaste, capture)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('paste', handlePaste, capture)
    }
  }, [areaRef, capture, enabled])
}
