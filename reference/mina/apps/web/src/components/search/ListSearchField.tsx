import { useEffect, useRef } from 'react'
import { Plus, Search, SearchX, X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../app/i18n-provider'

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement
  && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || Boolean(target.closest('[role="dialog"]')))

/**
 * The search field of a list page. It sits in the header beside the page's
 * actions, as quiet as a secondary button: a filled well with a magnifier at
 * rest, widening while it is used or holds a query, with a clear button once
 * there is something to clear. `/` focuses it from anywhere on the page; a
 * visible keycap for it read as a stray mark, so it is announced, not drawn. `size` follows the height
 * of the actions next to it.
 */
export function ListSearchField({ className, fill = false, label, onChange, placeholder, size = 'md', value }: {
  className?: string | undefined
  /** Fill the column it sits in (a sidebar list) instead of widening on focus. */
  fill?: boolean
  label: string
  onChange(value: string): void
  placeholder: string
  size?: 'lg' | 'md'
  value: string
}) {
  const m = useMessages()
  const inputRef = useRef<HTMLInputElement>(null)

  // `/` reaches the field from anywhere on the page that is not already taking text.
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return
      event.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  const lg = size === 'lg'
  return (
    <div className={cn('group/search relative flex flex-none items-center', className)} role="search">
      <Search aria-hidden="true" className={cn('pointer-events-none absolute size-4 text-muted-foreground transition-colors group-focus-within/search:text-foreground', lg ? 'left-3' : 'left-2.5')} />
      <Input
        aria-keyshortcuts="/"
        aria-label={label}
        autoComplete="off"
        className={cn(
          'transition-[width,background-color,border-color] duration-200 ease-out motion-reduce:transition-none',
          lg ? 'h-10 rounded-lg pl-9 text-sm' : 'h-8 pl-8',
          value && (lg ? 'pr-9' : 'pr-8'),
          fill ? 'w-full' : value
            ? (lg ? 'w-56 sm:w-80' : 'w-48 sm:w-72')
            : (lg ? 'w-44 focus-visible:w-56 sm:w-60 sm:focus-visible:w-80' : 'w-40 focus-visible:w-48 sm:w-52 sm:focus-visible:w-72'),
        )}
        enterKeyHint="search"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          if (value) onChange('')
          else event.currentTarget.blur()
        }}
        placeholder={placeholder}
        ref={inputRef}
        spellCheck={false}
        value={value}
      />
      {value ? (
        <button
          aria-label={m.list_search_clear()}
          className={cn('absolute grid size-6 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none', lg ? 'right-2' : 'right-1')}
          onClick={() => { onChange(''); inputRef.current?.focus() }}
          type="button"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      ) : null}
    </div>
  )
}

/**
 * What a search that found nothing says: which words missed, and the two
 * ways on — drop the query, or make the thing it names.
 */
export function SearchEmptyState({ createLabel, onClear, onCreate, query }: {
  createLabel?: string | undefined
  onClear(): void
  onCreate?: (() => void) | undefined
  query: string
}) {
  const m = useMessages()
  return (
    <div className="col-span-full flex flex-col items-center justify-center rounded-xl bg-muted/40 px-6 py-14 text-center" role="status">
      <span className="grid size-10 place-items-center rounded-full bg-background text-muted-foreground ring-1 ring-border">
        <SearchX aria-hidden="true" className="size-4.5" />
      </span>
      <p className="m-0 mt-4 text-sm font-medium text-foreground">{m.list_search_empty_title({ query: query.trim() })}</p>
      <p className="m-0 mt-1.5 text-xs text-muted-foreground">{onCreate ? m.list_search_empty_body_create() : m.list_search_empty_body()}</p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <Button onClick={onClear} size="sm" type="button" variant="outline">{m.list_search_clear()}</Button>
        {onCreate && createLabel ? (
          <Button onClick={onCreate} size="sm" type="button">
            <Plus aria-hidden="true" />
            <span className="max-w-56 truncate">{createLabel}</span>
          </Button>
        ) : null}
      </div>
    </div>
  )
}
