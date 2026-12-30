/** Window visibility for views that only count as seen, or count down, while the user can look at them. */

import { useEffect, useState } from 'react'

/** @returns Whether the window is hidden, updated when that changes. */
export function useDocumentHidden(): boolean {
  const [hidden, setHidden] = useState(() => document.hidden)
  useEffect(() => {
    const update = () => { setHidden(document.hidden) }
    document.addEventListener('visibilitychange', update)
    return () => { document.removeEventListener('visibilitychange', update) }
  }, [])
  return hidden
}
