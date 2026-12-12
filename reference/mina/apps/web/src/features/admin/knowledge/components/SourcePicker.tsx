import { useState } from 'react'
import type { KnowledgeEntityContent } from '@mina/contracts/modules/knowledge'
import { Input } from '@mina/ui/components/input'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'
import { useDebouncedFilter } from '../../hooks/use-debounced-filter'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeError, KnowledgeField, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from './KnowledgeShared'
import { Checkbox } from '@mina/ui/components/checkbox'

export function SourcePicker({ selected, onChange, initialSources = [], roles = true }: { selected: KnowledgeEntityContent['sources']; onChange(value: KnowledgeEntityContent['sources']): void; initialSources?: { id: string; quote: string; documentTitle?: string }[]; roles?: boolean }) {
  const m = useMessages(), [search, setSearch] = useState(''), q = useDebouncedFilter(search), [page, setPage] = useState(1), [doc, setDoc] = useState<{ id: string; version: string }>()
  const [known, setKnown] = useState<Record<string, { title: string; quote: string }>>(() => Object.fromEntries(initialSources.map(source => [source.id, { title: source.documentTitle ?? m.knowledge_sources(), quote: source.quote }])))
  const documents = useKnowledgeQuery(['documents', { q, page, pageSize: 25 }], signal => knowledgeApi.documents({ q, page, pageSize: 25 }, signal))
  const history = useKnowledgeQuery(['document', doc?.id], signal => knowledgeApi.documentDetail(doc!.id, signal), Boolean(doc))
  const detail = useKnowledgeQuery(['document-version', doc?.id, doc?.version], signal => knowledgeApi.document(doc!.id, doc!.version, signal), Boolean(doc))
  return <section className="grid gap-2 rounded-md border p-3"><h3 className="m-0 text-sm font-medium">{m.knowledge_sources()}</h3><p className="m-0 text-xs text-muted-foreground">{m.knowledge_source_picker_hint()}</p>
    <Input className="h-8" aria-label={m.knowledge_search_sources()} placeholder={m.knowledge_search_sources()} value={search} onChange={event => { setSearch(event.target.value); setPage(1) }} />
    <KnowledgeError error={documents.error ?? detail.error ?? history.error} />
    <div className="flex max-h-32 flex-wrap gap-2 overflow-y-auto">{documents.data?.items.map(item => <Button key={item.id} type="button" variant="outline" size="sm" onClick={() => setDoc({ id: item.id, version: item.headVersionId })}>{item.title}</Button>)}</div>
    {(documents.data?.total ?? 0) > 25 ? <div className="flex gap-2"><Button type="button" size="sm" variant="ghost" disabled={page <= 1 || documents.isFetching} onClick={() => setPage(page - 1)}>{m.knowledge_previous()}</Button><Button type="button" size="sm" variant="ghost" disabled={page * 25 >= (documents.data?.total ?? 0) || documents.isFetching} onClick={() => setPage(page + 1)}>{m.knowledge_next()}</Button></div> : null}
    {history.data && doc ? <KnowledgeField label={m.knowledge_history()}><KnowledgeSelect value={doc.version} onValueChange={picked => setDoc({ ...doc, version: picked })}>{history.data.versions.map(version => <KnowledgeOption value={version.id} key={version.id}>{m.knowledge_version_label({ version: version.version })} · {version.title}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField> : null}
    <div className="grid max-h-72 gap-3 overflow-y-auto">{detail.data?.spans.map(span => <label key={span.id} className="flex items-start gap-2 text-sm"><Checkbox className="mt-1" checked={selected.some(item => item.spanId === span.id)} disabled={selected.length >= 100 && !selected.some(item => item.spanId === span.id)} onCheckedChange={picked => { setKnown(current => ({ ...current, [span.id]: { title: detail.data!.title, quote: span.quote } })); onChange(picked === true ? [...selected, { spanId: span.id, role: 'support' }] : selected.filter(item => item.spanId !== span.id)) }} /><span className="whitespace-pre-wrap">{span.quote}</span></label>)}</div>
    <span className="text-xs text-muted-foreground">{m.knowledge_sources_selected({ count: selected.length })}</span>
    {selected.map(source => <div className="grid gap-2 rounded-md border p-2" key={source.spanId}><span className="text-xs font-medium">{known[source.spanId]?.title ?? m.knowledge_sources()}</span><blockquote className="m-0 max-h-24 overflow-auto whitespace-pre-wrap text-sm">{known[source.spanId]?.quote}</blockquote><div className="flex gap-2">{roles ? <KnowledgeSelect aria-label={m.knowledge_evidence_role()} value={source.role} onValueChange={picked => onChange(selected.map(item => item.spanId === source.spanId ? { ...item, role: picked as typeof item.role } : item))}>{(['support', 'counterexample', 'supplement'] as const).map(role => <KnowledgeOption key={role} value={role}>{knowledgeLabel(m, role)}</KnowledgeOption>)}</KnowledgeSelect> : null}<Button type="button" size="sm" variant="ghost" onClick={() => onChange(selected.filter(item => item.spanId !== source.spanId))}>{m.knowledge_remove()}</Button></div></div>)}
    {selected.length ? <Button type="button" size="sm" variant="ghost" className="w-fit" onClick={() => onChange([])}>{m.knowledge_clear_sources()}</Button> : null}
  </section>
}
