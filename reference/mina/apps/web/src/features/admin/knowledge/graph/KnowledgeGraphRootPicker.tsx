import { useState } from 'react'
import { ChevronLeft, ChevronRight, Search } from 'lucide-react'
import type { KnowledgeEntitySummary } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { useDebouncedFilter } from '../../hooks/use-debounced-filter'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeError, knowledgeLabel } from '../components/KnowledgeShared'
import { KnowledgeKindDot } from './KnowledgeKindDot'

const PAGE_SIZE = 8

/** A borderless entry search list. The caller supplies the surface (popover or empty-state card). */
export function KnowledgeGraphRootPicker({ label, currentIds = [], onSelect }: { label: string; currentIds?: readonly string[]; onSelect(entity: KnowledgeEntitySummary): void }) {
  const m = useMessages(), [search, setSearch] = useState(''), [page, setPage] = useState(1), q = useDebouncedFilter(search)
  const items = useKnowledgeQuery(['entity-picker', { q, page }], signal => knowledgeApi.entities({ q, page, pageSize: PAGE_SIZE }, signal), true, true)
  const total = items.data?.total ?? 0, pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  return <section aria-label={label} className="grid min-w-0 gap-2">
    <div className="relative">
      <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-foreground-quaternary" />
      <Input aria-label={label} autoFocus className="pl-8" placeholder={m.knowledge_search()} value={search} onChange={event => { setSearch(event.target.value); setPage(1) }} />
    </div>
    <KnowledgeError error={items.error} />
    <ul className="m-0 grid max-h-72 min-h-0 list-none gap-px overflow-y-auto p-0">
      {items.data?.items.map(item => {
        const current = currentIds.includes(item.id)
        return <li key={item.id}><button type="button" aria-current={current || undefined} className={cn('grid w-full min-w-0 gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none', current && 'bg-accent')} onClick={() => onSelect(item)}>
          <span className="truncate text-sm text-foreground">{item.title}</span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><KnowledgeKindDot kind={item.kind} /><span className="shrink-0">{knowledgeLabel(m, item.kind)}</span><span aria-hidden="true">·</span><span className="truncate">{item.baseName}</span></span>
        </button></li>
      })}
      {items.data && !items.data.items.length ? <li className="px-2 py-6 text-center text-sm text-muted-foreground">{m.knowledge_no_results()}</li> : null}
      {!items.data && items.isLoading ? <li className="px-2 py-6 text-center text-sm text-muted-foreground">{m.knowledge_loading()}</li> : null}
    </ul>
    {pages > 1 ? <div className="flex items-center justify-between border-t border-border pt-2 text-xs text-muted-foreground">
      <span className="tabular-nums">{page} / {pages}</span>
      <div className="flex gap-0.5">
        <Button type="button" size="icon-sm" variant="ghost" aria-label={m.knowledge_previous()} disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft /></Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={m.knowledge_next()} disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight /></Button>
      </div>
    </div> : null}
  </section>
}
