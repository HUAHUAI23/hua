import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'

/** Lower-cased, whitespace-split terms; every term must appear for a match. */
export const searchTerms = (query: string): string[] =>
  query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)

/** Whether every term of the query appears somewhere across the given fields. */
export const matchesSearch = (query: string, ...fields: ReadonlyArray<string | null | undefined>): boolean => {
  const terms = searchTerms(query)
  if (terms.length === 0) return true
  const haystack = fields.filter(Boolean).join('\n').toLocaleLowerCase()
  return terms.every((term) => haystack.includes(term))
}

/**
 * Marks where the query occurs in a title with a faint selection tint — the
 * product's blue already means "selected", and a weight change would shift
 * the line it sits on.
 */
export function HighlightMatch({ query, text }: { query: string; text: string }): ReactNode {
  const terms = searchTerms(query)
  if (terms.length === 0 || !text) return text
  const lower = text.toLocaleLowerCase()
  const marked = new Array<boolean>(text.length).fill(false)
  for (const term of terms) {
    for (let from = lower.indexOf(term); from >= 0; from = lower.indexOf(term, from + term.length)) {
      marked.fill(true, from, from + term.length)
    }
  }
  const parts: ReactNode[] = []
  let start = 0
  for (let index = 1; index <= text.length; index += 1) {
    if (index === text.length || marked[index] !== marked[start]) {
      const piece = text.slice(start, index)
      parts.push(marked[start]
        ? <mark className="rounded-xs bg-primary/15 text-inherit" key={start}>{piece}</mark>
        : <Fragment key={start}>{piece}</Fragment>)
      start = index
    }
  }
  return parts
}

/**
 * The query a list page filters by: typed into local state so every keystroke
 * filters at once, and written to the address bar once typing settles so a
 * reload or a trip back lands on the same results.
 */
export function useListSearchQuery(initial: string | undefined, commit: (query: string | undefined) => void) {
  const [query, setQuery] = useState(initial ?? '')
  const commitRef = useRef(commit)
  commitRef.current = commit
  const committed = useRef(initial ?? '')
  useEffect(() => {
    const next = query.trim()
    if (next === committed.current) return
    const timer = setTimeout(() => {
      committed.current = next
      commitRef.current(next || undefined)
    }, 250)
    return () => clearTimeout(timer)
  }, [query])
  return [query, setQuery] as const
}
