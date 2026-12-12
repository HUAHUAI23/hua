import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { cn } from '@mina/ui/lib/utils'

export interface InsertedSpan {
  start: number
  end: number
}

// The mirror copies every property that decides where a textarea breaks its lines.
const MIRRORED = ['boxSizing', 'direction', 'fontFamily', 'fontSize', 'fontStyle', 'fontWeight', 'fontVariant', 'letterSpacing',
  'lineHeight', 'tabSize', 'textAlign', 'textIndent', 'textTransform', 'wordSpacing', 'paddingTop', 'paddingRight', 'paddingBottom',
  'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'] as const

/**
 * Briefly marks text just inserted into a textarea, which cannot style part of its value: a mirror
 * with the same box and line breaking lies over it, transparent but for the inserted span. Typing or
 * the timeout removes it. The textarea's nearest positioned ancestor must be this mirror's parent.
 */
export function InsertedTextHighlight({ span, textareaRef, value }: {
  span: InsertedSpan | undefined
  textareaRef: RefObject<HTMLTextAreaElement | null>
  value: string
}) {
  const mirrorRef = useRef<HTMLDivElement | null>(null)
  const [shown, setShown] = useState<InsertedSpan | undefined>(undefined)
  const [fading, setFading] = useState(false)

  useEffect(() => {
    if (!span || span.end <= span.start) return
    setShown(span)
    setFading(false)
    const textarea = textareaRef.current
    const hide = () => setShown(undefined)
    const fade = setTimeout(() => setFading(true), 1200)
    const done = setTimeout(hide, 1800)
    textarea?.addEventListener('input', hide, { once: true })
    return () => {
      clearTimeout(fade)
      clearTimeout(done)
      textarea?.removeEventListener('input', hide)
    }
  }, [span, textareaRef])

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    const mirror = mirrorRef.current
    if (!shown || !textarea || !mirror) return
    const style = getComputedStyle(textarea)
    for (const property of MIRRORED) mirror.style[property] = style[property]
    // A scrollbar narrows the textarea's text; the mirror has none, so it pads that width instead.
    const scrollbar = textarea.offsetWidth - textarea.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)
    mirror.style.paddingRight = `${parseFloat(style.paddingRight) + scrollbar}px`
    Object.assign(mirror.style, { top: `${textarea.offsetTop}px`, left: `${textarea.offsetLeft}px`,
      width: `${textarea.offsetWidth}px`, height: `${textarea.offsetHeight}px` })
    const follow = () => { mirror.scrollTop = textarea.scrollTop }
    follow()
    textarea.addEventListener('scroll', follow)
    return () => textarea.removeEventListener('scroll', follow)
  }, [shown, textareaRef])

  if (!shown || shown.end > value.length) return null
  return (
    <div ref={mirrorRef} aria-hidden="true" data-inserted-text-highlight="true"
      className="pointer-events-none absolute z-[1] overflow-hidden border-solid border-transparent whitespace-pre-wrap break-words text-transparent">
      {value.slice(0, shown.start)}
      <mark className={cn('rounded-sm bg-primary/20 text-transparent transition-colors duration-500', fading && 'bg-transparent')}>
        {value.slice(shown.start, shown.end)}
      </mark>
      {value.slice(shown.end)}
      {'\n'}
    </div>
  )
}
