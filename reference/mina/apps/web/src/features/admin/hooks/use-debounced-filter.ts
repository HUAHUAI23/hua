import { useEffect, useState } from 'react'

/**
 * Holds a typed filter back until the operator stops typing. Every admin
 * console keys a server query on its search box, and an un-debounced box sends
 * one request per keystroke against tables that span the whole platform.
 */
export const useDebouncedFilter = (value: string, delayMs = 280): string => {
  const [debounced, setDebounced] = useState(value.trim())

  useEffect(() => {
    const trimmed = value.trim()
    if (!trimmed) {
      setDebounced('')
      return undefined
    }
    const timeoutId = window.setTimeout(() => setDebounced(trimmed), delayMs)
    return () => window.clearTimeout(timeoutId)
  }, [delayMs, value])

  return debounced
}
