import { useState } from 'react'
import { z } from 'zod'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, Bookmark, Check, ChevronDown, List, Plus, Search, Share2 } from 'lucide-react'
import { KnowledgeRelationListQuerySchema, KnowledgeRelationTypeSchema, type KnowledgeEntitySummary, type KnowledgeGraphView, type KnowledgeRelationSummary } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@mina/ui/components/sheet'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'
import { useI18n } from '../../../../app/i18n-provider'
import { AdminDataTable, type AdminTableColumns } from '../../components/AdminDataTable'
import { useDebouncedFilter } from '../../hooks/use-debounced-filter'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeMutation, useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeRelationForm } from '../components/KnowledgeRelationForm'
import { KnowledgeRelationInspector } from '../components/KnowledgeRelationInspector'
import { KnowledgeArchiveDialog } from '../components/KnowledgeArchiveDialog'
import { KnowledgeError, KnowledgeField, knowledgeLabel, KnowledgeOption, KnowledgeSelect } from '../components/KnowledgeShared'
import { KnowledgeGraphCanvas, knowledgeGraphFrameClass, knowledgeInspectorRowClass, type KnowledgeCanvasLayout } from '../graph/KnowledgeGraphCanvas'
import { KnowledgeGraphRootPicker } from '../graph/KnowledgeGraphRootPicker'

export const knowledgeRelationsSearchSchema = KnowledgeRelationListQuerySchema.extend({ mode: z.enum(['list', 'graph']).default('list'), roots: z.array(z.string().max(160)).max(20).default([]), relation: z.string().max(160).optional(), version: z.string().max(160).optional(), selected: z.string().max(160).optional(), direction: z.enum(['incoming', 'outgoing', 'both']).default('both'), depth: z.coerce.number().int().min(1).max(3).default(1), expanded: z.boolean().default(false) })
export type KnowledgeRelationsSearch = z.infer<typeof knowledgeRelationsSearchSchema>
const emptyLayout = (): KnowledgeCanvasLayout => ({ positions: {}, pinnedIds: [], collapsedIds: [], viewport: { x: 0, y: 0, zoom: 1 } })
export function KnowledgeRelationsPage({ search, navigate }: { search: KnowledgeRelationsSearch; navigate(value: KnowledgeRelationsSearch): void }) {
  const { messages: m, locale } = useI18n(), [creating, setCreating] = useState(false), [draft, setDraft] = useState<{ from: KnowledgeEntitySummary; to: KnowledgeEntitySummary }>(), [error, setError] = useState<unknown>()
  const [layout, setLayout] = useState(emptyLayout), [restore, setRestore] = useState(0), [rootsOpen, setRootsOpen] = useState(false), [viewsOpen, setViewsOpen] = useState(false), [view, setView] = useState<KnowledgeGraphView>(), [viewName, setViewName] = useState(''), [archiveEntity, setArchiveEntity] = useState<{ id: string; revision: number }>()
  const q = useDebouncedFilter(search.q)
  const query = { page: search.page, pageSize: search.pageSize, sort: search.sort, archive: search.archive, q, entity: search.entity, type: search.type, reviewState: search.reviewState, stale: search.stale }
  const list = useKnowledgeQuery(['relations', query], signal => knowledgeApi.relations(query, signal), true, true)
  const graphQuery = { rootIds: search.roots, types: search.type ? [search.type] : [], depth: search.depth, direction: search.direction, viewKind: 'working' as const, maxNodes: search.expanded ? 200 : 80, maxEdges: search.expanded ? 400 : 150 }
  // Keep the previous neighbourhood on screen while an expansion loads, so the canvas never blanks.
  const graph = useKnowledgeQuery(['graph', graphQuery], signal => knowledgeApi.graph(graphQuery, signal), search.roots.length > 0, true)
  const detail = useKnowledgeQuery(['relation', search.relation], signal => knowledgeApi.relation(search.relation!, signal), Boolean(search.relation))
  const views = useKnowledgeQuery(['graph-views'], knowledgeApi.graphViews)
  const saveView = useKnowledgeMutation(async () => {
    const content = { name: viewName, filter: graphQuery, pinnedPositions: Object.fromEntries(layout.pinnedIds.flatMap(id => layout.positions[id] ? [[id, layout.positions[id]]] : [])), collapsedIds: layout.collapsedIds, viewport: layout.viewport }
    const saved = view ? await knowledgeApi.saveGraphView(view.id, { ...content, expectedRevision: view.revision }) : await knowledgeApi.createGraphView(content)
    setView(saved); return saved
  }, 'graph-views')
  const deleteView = useKnowledgeMutation(async () => { if (view) await knowledgeApi.deleteGraphView(view.id, view.revision); setView(undefined); setViewName('') }, 'graph-views')
  const filter = (changes: Partial<KnowledgeRelationsSearch>) => navigate({ ...search, ...changes, page: 1 })
  const close = () => { const { relation: _relation, version: _version, ...rest } = search; navigate(rest) }
  const columns: AdminTableColumns<KnowledgeRelationSummary> = [
    { id: 'from', header: m.knowledge_from_entry(), cell: ({ row }) => <button className="text-left text-sm underline-offset-4 hover:underline" onClick={() => navigate({ ...search, relation: row.original.id, version: undefined })}>{row.original.fromTitle}</button> },
    { id: 'type', header: m.knowledge_relation_type(), cell: ({ row }) => knowledgeLabel(m, row.original.type) },
    { id: 'to', header: m.knowledge_to_entry(), cell: ({ row }) => row.original.toTitle },
    { id: 'condition', header: m.knowledge_when(), cell: ({ row }) => row.original.version.content.condition ? m.knowledge_condition_short() : m.knowledge_all() },
    { id: 'review', header: m.knowledge_review(), cell: ({ row }) => knowledgeLabel(m, row.original.version.reviewState) },
    { id: 'stale', header: m.knowledge_endpoints(), cell: ({ row }) => row.original.endpointStale ? m.knowledge_endpoint_updated() : m.knowledge_endpoint_current() },
    { id: 'graph', header: m.knowledge_graph(), cell: ({ row }) => <Button size="sm" variant="ghost" onClick={() => navigate({ ...search, roots: [row.original.fromEntityId], selected: row.original.fromEntityId, mode: 'graph', relation: undefined })}>{m.knowledge_open_graph()}</Button> },
  ]
  const connect = async (fromId: string, toId: string) => { setError(undefined); try { const [from, to] = await Promise.all([knowledgeApi.entity(fromId, new AbortController().signal), knowledgeApi.entity(toId, new AbortController().signal)]); setDraft({ from, to }); setCreating(true) } catch (cause) { setError(cause) } }
  const loadView = (id: string) => { const selected = views.data?.items.find(item => item.id === id); setView(selected); setViewName(selected?.name ?? ''); if (!selected) return; setLayout({ positions: selected.pinnedPositions, pinnedIds: Object.keys(selected.pinnedPositions), collapsedIds: selected.collapsedIds, viewport: selected.viewport }); setRestore(value => value + 1); navigate({ ...search, mode: 'graph', roots: selected.filter.rootIds, direction: selected.filter.direction, depth: selected.filter.depth, type: selected.filter.types[0], expanded: selected.filter.maxNodes > 80 }) }
  const pickRoot = (entity: KnowledgeEntitySummary) => { setRootsOpen(false); setLayout(emptyLayout()); setRestore(value => value + 1); navigate({ ...search, roots: [entity.id], selected: entity.id, expanded: false, relation: undefined }) }
  const rootTitle = graph.data?.nodes.find(node => node.id === search.roots[0])?.title
  const toolbar = <div data-graph-chrome className="absolute left-3 top-3 z-10 flex max-w-[calc(100%-1.5rem)] flex-wrap items-center gap-1 rounded-md border border-border bg-background p-1 shadow-floating max-md:right-3">
    <Popover open={rootsOpen} onOpenChange={setRootsOpen}>
      <PopoverTrigger asChild><Button size="sm" variant="ghost" aria-label={m.knowledge_change_root()} className="max-w-64 min-w-0 justify-start font-medium"><Search className="text-muted-foreground" /><span className="truncate">{rootTitle ?? m.knowledge_graph_pick_root()}</span>{search.roots.length > 1 ? <span className="shrink-0 tabular-nums text-muted-foreground">+{search.roots.length - 1}</span> : null}<ChevronDown className="text-muted-foreground" /></Button></PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-2"><KnowledgeGraphRootPicker label={m.knowledge_graph_roots()} currentIds={search.roots} onSelect={pickRoot} /></PopoverContent>
    </Popover>
    <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border max-md:hidden" />
    <KnowledgeSelect aria-label={m.knowledge_relation_type()} size="sm" className="w-auto min-w-24 border-transparent text-xs hover:bg-accent" value={search.type ?? ''} onValueChange={picked => filter({ type: picked as KnowledgeRelationsSearch['type'] || undefined })}><KnowledgeOption value="">{m.knowledge_relation_type()} · {m.knowledge_all()}</KnowledgeOption>{KnowledgeRelationTypeSchema.options.map(type => <KnowledgeOption key={type} value={type}>{knowledgeLabel(m, type)}</KnowledgeOption>)}</KnowledgeSelect>
    <div role="group" aria-label={m.knowledge_graph_direction()} className="flex rounded-md bg-muted p-0.5">{(['both', 'outgoing', 'incoming'] as const).map(direction => <button key={direction} type="button" aria-pressed={search.direction === direction} onClick={() => navigate({ ...search, direction })}
      className={cn('h-6 rounded-sm px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)', search.direction === direction ? 'bg-raised font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}>{direction === 'both' ? m.knowledge_direction_both() : direction === 'outgoing' ? m.knowledge_direction_outgoing() : m.knowledge_direction_incoming()}</button>)}</div>
    <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border max-md:hidden" />
    <Popover open={viewsOpen} onOpenChange={setViewsOpen}>
      <PopoverTrigger asChild><Button size="sm" variant="ghost" aria-label={m.knowledge_views()} className="max-w-48 min-w-0"><Bookmark className="text-muted-foreground" /><span className="truncate">{view?.name ?? m.knowledge_views()}</span></Button></PopoverTrigger>
      <PopoverContent align="start" className="w-72 gap-0 p-1">
        <p className="m-0 px-2 pb-1 pt-1.5 text-xs font-medium text-muted-foreground">{m.knowledge_saved_view()}</p>
        <div role="listbox" aria-label={m.knowledge_saved_view()} className="grid max-h-56 gap-px overflow-y-auto">{[{ id: '', name: m.knowledge_new_view() }, ...(views.data?.items ?? [])].map(item => { const active = (view?.id ?? '') === item.id; return <button key={item.id} type="button" role="option" aria-selected={active} data-value={item.id} onClick={() => { loadView(item.id); setViewsOpen(false) }}
          className={cn('flex h-8 w-full min-w-0 items-center gap-2 rounded-sm px-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none', active && 'bg-accent')}><span className="min-w-0 flex-1 truncate">{item.name}</span>{active ? <Check className="size-4 shrink-0 text-muted-foreground" /> : null}</button> })}</div>
        <form className="mt-1 grid gap-2 border-t border-border p-1.5 pt-2.5" onSubmit={event => { event.preventDefault(); if (viewName.trim() && graph.data && !saveView.isPending) saveView.mutate(undefined) }}>
          <Input aria-label={m.knowledge_view_name()} placeholder={m.knowledge_view_name()} value={viewName} maxLength={160} onChange={event => setViewName(event.target.value)} />
          <div className="flex gap-1.5"><Button type="submit" size="sm" className="flex-1" disabled={!viewName.trim() || !graph.data || saveView.isPending}>{m.knowledge_save_view()}</Button>{view ? <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive" disabled={deleteView.isPending} onClick={() => deleteView.mutate(undefined)}>{m.knowledge_delete_view()}</Button> : null}</div>
        </form>
      </PopoverContent>
    </Popover>
    {graph.data ? <span className="px-2 text-xs tabular-nums text-muted-foreground max-lg:hidden">{m.knowledge_graph_summary({ nodes: graph.data.nodes.length, edges: graph.data.edges.length })}</span> : null}
  </div>
  return <div className="grid min-w-0 gap-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3"><h2 className="m-0 text-sm font-semibold">{m.knowledge_relations()}</h2>
        <div role="group" aria-label={m.knowledge_relations()} className="flex rounded-md bg-muted p-0.5">{(['list', 'graph'] as const).map(mode => <button key={mode} type="button" aria-pressed={search.mode === mode} onClick={() => navigate({ ...search, mode })}
          className={cn('flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft) [&_svg]:size-4', search.mode === mode ? 'bg-raised font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}>{mode === 'list' ? <><List />{m.knowledge_list()}</> : <><Share2 />{m.knowledge_graph()}</>}</button>)}</div></div>
      <Button onClick={() => { setDraft(undefined); setCreating(true) }}><Plus />{m.knowledge_new_relation()}</Button>
    </header>
    {creating ? <KnowledgeRelationForm key={draft ? `${draft.from.id}:${draft.to.id}` : 'new'} {...(draft ? { from: draft.from, to: draft.to } : {})} onClose={() => { setCreating(false); setDraft(undefined) }} onSaved={relation => { setCreating(false); setDraft(undefined); navigate({ ...search, relation: relation.id, roots: search.roots.length ? search.roots : [relation.fromEntityId] }) }} /> : null}
    {search.mode === 'list' ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><KnowledgeField label={m.knowledge_search()}><Input value={search.q} onChange={event => filter({ q: event.target.value })} /></KnowledgeField><KnowledgeField label={m.knowledge_relation_type()}><KnowledgeSelect value={search.type ?? ''} onValueChange={picked => filter({ type: picked as KnowledgeRelationsSearch['type'] || undefined })}><KnowledgeOption value="">{m.knowledge_all()}</KnowledgeOption>{KnowledgeRelationTypeSchema.options.map(type => <KnowledgeOption key={type} value={type}>{knowledgeLabel(m, type)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField><KnowledgeField label={m.knowledge_endpoints()}><KnowledgeSelect value={search.stale} onValueChange={picked => filter({ stale: picked as KnowledgeRelationsSearch['stale'] })}><KnowledgeOption value="all">{m.knowledge_all()}</KnowledgeOption><KnowledgeOption value="current">{m.knowledge_endpoint_current()}</KnowledgeOption><KnowledgeOption value="stale">{m.knowledge_endpoint_updated()}</KnowledgeOption></KnowledgeSelect></KnowledgeField><KnowledgeField label={m.knowledge_review()}><KnowledgeSelect value={search.reviewState ?? ''} onValueChange={picked => filter({ reviewState: picked as KnowledgeRelationsSearch['reviewState'] || undefined })}><KnowledgeOption value="">{m.knowledge_all()}</KnowledgeOption>{['draft', 'pending', 'approved', 'changes_requested', 'rejected', 'withdrawn'].map(state => <KnowledgeOption key={state} value={state}>{knowledgeLabel(m, state)}</KnowledgeOption>)}</KnowledgeSelect></KnowledgeField></div> : null}
    <KnowledgeError error={error ?? list.error ?? graph.error ?? detail.error ?? views.error ?? saveView.error ?? deleteView.error} retry={() => { void list.refetch(); if (search.roots.length) void graph.refetch(); if (search.relation) void detail.refetch() }} />
    {search.mode === 'list' ? <AdminDataTable columns={columns} items={list.data?.items ?? []} totalCount={list.data?.total ?? 0} isFetching={list.isFetching} isLoading={list.isLoading} locale={locale} pagination={{ pageIndex: search.page - 1, pageSize: search.pageSize }} onPaginationChange={page => navigate({ ...search, page: page.pageIndex + 1, pageSize: page.pageSize })} rowCountLabel={m.knowledge_relation_count({ count: list.data?.total ?? 0 })} emptyLabel={m.knowledge_no_relations()} nextLabel={m.knowledge_next()} previousLabel={m.knowledge_previous()} pageLabel={(page, count) => `${page} / ${count}`} />
      : !search.roots.length ? <div className={cn(knowledgeGraphFrameClass, 'grid h-[calc(100dvh-15rem)] min-h-[30rem] place-items-center p-4')}>
        <div className="grid w-full max-w-md gap-3 rounded-md border border-border bg-background p-4 shadow-floating">
          <div className="grid gap-1"><h3 className="m-0 text-sm font-semibold">{m.knowledge_graph_pick_root()}</h3><p className="m-0 text-xs leading-5 text-muted-foreground">{m.knowledge_graph_pick_root_hint()}</p></div>
          <KnowledgeGraphRootPicker label={m.knowledge_graph_roots()} onSelect={pickRoot} />
        </div>
      </div>
      : <div className={cn(knowledgeGraphFrameClass, 'h-[calc(100dvh-15rem)] min-h-[30rem]')}>
        {graph.data ? <KnowledgeGraphCanvas key={restore} graph={graph.data} editable layout={layout} onLayout={setLayout} {...(search.selected ? { selectedEntity: search.selected } : {})} {...(search.relation ? { selectedRelation: search.relation } : {})}
          onEntity={selected => navigate({ ...search, selected })} onClearSelection={() => { if (search.selected) navigate({ ...search, selected: undefined }) }} onRelation={relation => navigate({ ...search, relation })} onConnect={(from, to) => { void connect(from, to) }}
          onExpand={id => navigate({ ...search, roots: [...new Set([...search.roots, id])].slice(-20), selected: id, expanded: true })}
          onArchive={id => { void knowledgeApi.entity(id, new AbortController().signal).then(entity => setArchiveEntity({ id, revision: entity.revision })).catch(setError) }}
          selectionActions={node => <>
            <Link className={knowledgeInspectorRowClass} to="/admin/knowledge/entries" search={{ page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'active', entry: node.id, version: node.versionId }}><ArrowUpRight />{m.knowledge_edit_entry()}</Link>
            <button type="button" className={knowledgeInspectorRowClass} onClick={() => navigate({ ...search, mode: 'list', entity: node.id, page: 1 })}><List />{m.knowledge_related_list()}</button>
          </>}
          {...(draft ? { draft: { fromId: draft.from.id, toId: draft.to.id } } : {})} />
          : <div className="grid h-full place-items-center"><span className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden="true" />{m.knowledge_loading()}</span></div>}
        {toolbar}
      </div>}
    {detail.data ? <Sheet open onOpenChange={open => { if (!open) close() }}><SheetContent side="right" showCloseButton={false} className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-2xl"><SheetHeader className="sr-only"><SheetTitle>{m.knowledge_relation_details()}</SheetTitle><SheetDescription>{m.knowledge_history()}</SheetDescription></SheetHeader><div className="p-4"><KnowledgeRelationInspector key={detail.data.id} relation={detail.data} {...(search.version ? { selectedVersionId: search.version } : {})} onVersion={version => navigate({ ...search, version })} onClose={close} onSaved={relation => navigate({ ...search, relation: relation.id, version: relation.headVersionId })} /></div></SheetContent></Sheet> : null}
    {archiveEntity ? <KnowledgeArchiveDialog kind="entity" id={archiveEntity.id} revision={archiveEntity.revision} onClose={() => setArchiveEntity(undefined)} /> : null}
  </div>
}
