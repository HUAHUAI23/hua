import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

/** Long enough to coalesce a burst of typing, short enough to feel immediate. */
const COUNT_SETTLE_MS = 150

export interface LargeTextField {
  clear(): void
  /** Characters in the field. Settles shortly after typing stops. */
  count: number
  /** Whether the field holds anything but whitespace. */
  filled: boolean
  onChange(): void
  read(): string
  ref: RefObject<HTMLTextAreaElement | null>
  /**
   * Bumped on every programmatic write. A rewrite can leave the length
   * untouched — renumbering a heading, dropping a duplicate of equal size — so
   * anything derived from the text has to watch this as well as the count.
   */
  revision: number
  write(value: string): void
}

/**
 * A textarea whose value lives in the DOM rather than in React state.
 *
 * A controlled textarea hands its whole value back to the DOM on every
 * keystroke, and the browser then re-lays out the entire text. With a pasted
 * 360k-character script that measured ~100ms per key, against ~0ms for the same
 * box left uncontrolled. Only the character count and an "is it empty" flag
 * cross back into React, and only once typing pauses, so a long script costs
 * nothing to edit.
 */
export const useLargeTextField = (): LargeTextField => {
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [state, setState] = useState({ count: 0, filled: false })
  const [revision, setRevision] = useState(0)

  const settle = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
    const value = ref.current?.value ?? ''
    setState((current) => {
      const next = { count: value.length, filled: value.trim().length > 0 }
      return current.count === next.count && current.filled === next.filled ? current : next
    })
  }, [])

  const onChange = useCallback(() => {
    if (timer.current) {
      return
    }
    timer.current = setTimeout(settle, COUNT_SETTLE_MS)
  }, [settle])

  const write = useCallback((value: string) => {
    if (ref.current) {
      ref.current.value = value
    }
    setRevision((current) => current + 1)
    settle()
  }, [settle])

  useEffect(() => () => {
    if (timer.current) {
      clearTimeout(timer.current)
    }
  }, [])

  return {
    clear: useCallback(() => write(''), [write]),
    count: state.count,
    filled: state.filled,
    onChange,
    read: useCallback(() => ref.current?.value ?? '', []),
    ref,
    revision,
    write,
  }
}
