import { useState } from 'react'
import type { KnowledgeEntityKind, KnowledgeEntitySummary } from '@mina/contracts/modules/knowledge'
import { Input } from '@mina/ui/components/input'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'
import { useDebouncedFilter } from '../../hooks/use-debounced-filter'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeError, knowledgeLabel } from './KnowledgeShared'

export function KnowledgeEntityPicker({ label, selected, kind, disabled = false, onSelect }: { label: string; selected?: { title: string }; kind?: KnowledgeEntityKind; disabled?: boolean; onSelect(entity: KnowledgeEntitySummary): void }) {
  const m = useMessages(), [search, setSearch] = useState(''), [page, setPage] = useState(1), q = useDebouncedFilter(search)
  const items = useKnowledgeQuery(['entity-picker', { q, page, kind }], signal => knowledgeApi.entities({ q, page, pageSize: 10, kind }, signal), !disabled)
  return <section aria-label={label} className="grid gap-2 rounded-md border p-3"><h3 className="m-0 text-sm font-medium">{label}{selected ? `: ${selected.title}` : ''}</h3>{!disabled ? <><Input aria-label={label} placeholder={m.knowledge_search()} value={search} onChange={event => { setSearch(event.target.value); setPage(1) }} /><KnowledgeError error={items.error} /><div className="grid max-h-40 gap-1 overflow-auto">{items.data?.items.map(item => <button type="button" className="rounded-md px-2 py-1 text-left text-sm hover:bg-accent" key={item.id} onClick={() => onSelect(item)}>{item.title} · {knowledgeLabel(m, item.kind)} · {item.baseName}</button>)}</div><div className="flex gap-2"><Button type="button" size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>{m.knowledge_previous()}</Button><Button type="button" size="sm" variant="ghost" disabled={page * 10 >= (items.data?.total ?? 0)} onClick={() => setPage(page + 1)}>{m.knowledge_next()}</Button></div></> : <p className="m-0 text-xs text-muted-foreground">{m.knowledge_fixed_endpoints()}</p>}</section>
}
