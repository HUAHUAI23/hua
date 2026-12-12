import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'
import type { KnowledgeReleaseDetail } from '@mina/contracts/modules/knowledge'
import { useMessages } from '../../../../app/i18n-provider'
import { knowledgeApi } from '../api/knowledge.client'
import { useKnowledgeQuery } from '../hooks/use-knowledge'
import { KnowledgeGraphCanvas, knowledgeGraphFrameClass, knowledgeInspectorRowClass, type KnowledgeCanvasLayout } from '../graph/KnowledgeGraphCanvas'
import { KnowledgeEntityPicker } from './KnowledgeEntityPicker'
import { KnowledgeError, knowledgeLabel } from './KnowledgeShared'
import { KnowledgeConditionView } from './KnowledgeConditionView'
export function KnowledgeReleaseGraph({ release }: { release: KnowledgeReleaseDetail }) {
  const m = useMessages(), [open, setOpen] = useState(false), [roots, setRoots] = useState(release.sampleEntityId ? [release.sampleEntityId] : []), [selectedId, setSelectedId] = useState<string>(), [edgeId, setEdgeId] = useState<string>(), [layout, setLayout] = useState<KnowledgeCanvasLayout>({ positions: {}, pinnedIds: [], collapsedIds: [], viewport: { x: 0, y: 0, zoom: 1 } })
  const graph = useKnowledgeQuery(['release-graph', release.id, roots], signal => knowledgeApi.graph({ viewKind: 'release', releaseId: release.id, rootIds: roots, depth: 1, direction: 'both', maxNodes: 80, maxEdges: 150 }, signal), open && roots.length > 0, true)
  const edge = graph.data?.edges.find(item => item.id === edgeId)
  return <section className="grid min-w-0 gap-3"><Button variant="outline" className="w-fit" onClick={() => setOpen(!open)} aria-expanded={open}>{m.knowledge_release_graph()}</Button>{open ? <>
    <p className="m-0 text-sm text-muted-foreground">{m.knowledge_release_graph_hint()}</p>
    <KnowledgeEntityPicker label={m.knowledge_graph_roots()} onSelect={entity => { setRoots([entity.id]); setSelectedId(entity.id); setEdgeId(undefined) }} />
    <KnowledgeError error={graph.error} />
    {edge ? <div className="grid gap-1 rounded-md border border-border p-3 text-sm"><p className="m-0">{edge.fromTitle} → {knowledgeLabel(m, edge.type)} → {edge.toTitle}</p><KnowledgeConditionView value={edge.condition} /><code className="break-all text-xs text-muted-foreground">{edge.versionId}</code></div> : null}
    {graph.data ? <div className={cn(knowledgeGraphFrameClass, 'h-[32rem]')}><KnowledgeGraphCanvas graph={graph.data} editable={false} layout={layout} onLayout={setLayout} {...(selectedId ? { selectedEntity: selectedId } : {})} {...(edgeId ? { selectedRelation: edgeId } : {})}
      onEntity={setSelectedId} onClearSelection={() => setSelectedId(undefined)} onRelation={setEdgeId} onConnect={() => {}} onArchive={() => {}} onExpand={id => { setRoots([...new Set([...roots, id])].slice(-20)); setSelectedId(id) }}
      selectionActions={node => <Link className={knowledgeInspectorRowClass} to="/admin/knowledge/entries" search={{ page: 1, pageSize: 25, q: '', sort: 'updated_desc', archive: 'all', entry: node.id, version: node.versionId }}><ArrowUpRight />{m.knowledge_edit_entry()}</Link>} /></div>
      : graph.isLoading ? <p className="m-0 text-sm text-muted-foreground">{m.knowledge_loading()}</p> : null}
  </> : null}</section>
}
