import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ReactFlow, Handle, Position, BaseEdge, EdgeLabelRenderer, MarkerType, applyNodeChanges, useNodesInitialized, useReactFlow, useStore, useViewport, type Edge, type EdgeProps, type Node, type NodeProps, type NodeChange, type Viewport } from '@xyflow/react'
import { Eye, EyeOff, Info, LayoutDashboard, Maximize2, Minus, Pin, PinOff, Plus, Redo2, Undo2, X } from 'lucide-react'
import { knowledgeRelationEndpoints, type KnowledgeGraphNode, type KnowledgeGraphResult } from '@mina/contracts/modules/knowledge'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { KnowledgeError, knowledgeLabel } from '../components/KnowledgeShared'
import { KnowledgeKindDot } from './KnowledgeKindDot'
import type { KnowledgeLayoutRequest, KnowledgeLayoutResponse } from './knowledge-layout.types'
import '@xyflow/react/dist/style.css'

export interface KnowledgeCanvasLayout { positions: Record<string, { x: number; y: number }>; pinnedIds: string[]; collapsedIds: string[]; viewport: Viewport }
/** The surface a graph canvas sits in: the workflow canvas tone, a hairline, no texture. */
export const knowledgeGraphFrameClass = 'relative isolate overflow-hidden rounded-md border border-border bg-canvas-background'
/** A row in the selection inspector; callers style their own links and buttons with it. */
export const knowledgeInspectorRowClass = 'flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-foreground-secondary no-underline hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft) [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground'

const NODE_WIDTH = 240, NODE_HEIGHT = 96
const isDefaultViewport = (viewport: Viewport) => viewport.x === 0 && viewport.y === 0 && viewport.zoom === 1
// Fit around the floating chrome: toolbar above, dock below, inspector to the right (below on narrow screens).
const fitOptions = (inspector: boolean) => {
  const wide = typeof window === 'undefined' || window.matchMedia('(min-width: 768px)').matches
  return { maxZoom: 1, duration: 200, padding: { top: '72px', left: '40px', right: inspector && wide ? '320px' : '40px', bottom: inspector && !wide ? '240px' : '72px' } } as const
}
const edgeInk = 'var(--foreground-quaternary)', edgeInkActive = 'var(--foreground)'

type GraphNode = Node<{ title: string; kind: string; kindKey: string; base: string; editable: boolean; archived: boolean; pinned: boolean; hidden: number; pin(): void; expand(): void }>
// Node controls must not reach React Flow's node click: it selects the node by
// navigating with the caller's search snapshot, which would overwrite whatever
// the control itself just navigated to (the expansion's new roots).
const isolate = (action: () => void) => (event: MouseEvent) => { event.stopPropagation(); action() }
const KnowledgeNode = memo(function KnowledgeNode({ data, selected }: NodeProps<GraphNode>) {
  const m = useMessages(), handleClass = 'size-2! border-foreground-quaternary! bg-background! opacity-0 transition-opacity group-hover/node:opacity-100 group-data-[selected=true]/node:opacity-100'
  return <div data-selected={selected} className={cn('group/node relative flex w-60 flex-col rounded-md border bg-background px-3 py-2.5 text-foreground transition-colors in-focus-visible:ring-2 in-focus-visible:ring-(--ring-soft)', selected ? 'border-foreground ring-1 ring-foreground' : 'border-border hover:border-input', data.archived && 'border-dashed opacity-60')} style={{ height: NODE_HEIGHT }}>
    {data.editable ? <Handle type="target" position={Position.Left} className={handleClass} aria-label={m.knowledge_graph_target()} /> : null}
    <div className="flex h-5 items-center gap-1.5 text-xs text-muted-foreground">
      <KnowledgeKindDot kind={data.kindKey} /><span className="truncate">{data.kind}</span>
      <button type="button" aria-pressed={data.pinned} aria-label={data.pinned ? m.knowledge_unpin() : m.knowledge_pin()} onClick={isolate(data.pin)}
        className={cn('nodrag nopan ml-auto grid size-5 shrink-0 place-items-center rounded-sm text-foreground-quaternary transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft) [&_svg]:size-3.5', data.pinned ? 'text-foreground-secondary' : 'opacity-0 group-hover/node:opacity-100')}>
        {data.pinned ? <Pin className="fill-current" /> : <Pin />}
      </button>
    </div>
    <strong className="mt-1 line-clamp-2 text-sm font-medium leading-5">{data.title}</strong>
    <div className="mt-auto flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
      <span className="min-w-0 truncate">{data.base}</span>
      {data.hidden ? <HoverTooltip className="ml-auto shrink-0" label={m.knowledge_expand_neighbors({ count: data.hidden })}>
        <button type="button" aria-label={m.knowledge_expand_neighbors({ count: data.hidden })} onClick={isolate(data.expand)}
          className="nodrag nopan inline-flex h-5 items-center gap-0.5 rounded-sm bg-muted px-1.5 text-xs font-medium tabular-nums text-foreground-secondary hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft) [&_svg]:size-3"><Plus aria-hidden="true" />{data.hidden}</button>
      </HoverTooltip> : null}
    </div>
    {data.editable ? <Handle type="source" position={Position.Right} className={handleClass} aria-label={m.knowledge_graph_source()} /> : null}
  </div>
})
const KnowledgeEdge = memo(function KnowledgeEdge({ id, sourceX, sourceY, targetX, targetY, markerEnd, markerStart, style, data, selected }: EdgeProps<Edge<{ offset: number; label: string; status: string; warn: boolean }>>) {
  const dx = targetX - sourceX, dy = targetY - sourceY, distance = Math.max(1, Math.hypot(dx, dy)), offset = data?.offset ?? 0
  const cx = (sourceX + targetX) / 2 - dy / distance * offset, cy = (sourceY + targetY) / 2 + dx / distance * offset
  const x = (sourceX + 2 * cx + targetX) / 4, y = (sourceY + 2 * cy + targetY) / 4
  return <><BaseEdge id={id} path={`M ${sourceX} ${sourceY} Q ${cx} ${cy} ${targetX} ${targetY}`} interactionWidth={16} {...(markerEnd ? { markerEnd } : {})} {...(markerStart ? { markerStart } : {})} style={{ ...style, stroke: selected ? edgeInkActive : edgeInk, strokeWidth: selected ? 2 : 1.5 }} />
    <EdgeLabelRenderer><div className={cn('pointer-events-none absolute flex items-center gap-1 whitespace-nowrap rounded-sm border bg-background px-1.5 py-0.5 text-xs leading-4', selected ? 'border-foreground text-foreground' : 'border-border text-foreground-secondary')} style={{ transform: `translate(-50%, -50%) translate(${x}px, ${y}px)` }}>
      <span>{data?.label}</span>{data?.status ? <span className={data.warn ? 'text-warning' : 'text-foreground-quaternary'}>· {data.status}</span> : null}
    </div></EdgeLabelRenderer></>
})
const nodeTypes = { knowledge: KnowledgeNode }, edgeTypes = { knowledge: KnowledgeEdge }

/** Fits once after a layout that added nodes, as soon as React Flow has measured them. */
function FitAfterLayout({ pending, inspector }: { pending: { current: boolean }; inspector: boolean }) {
  const flow = useReactFlow(), initialized = useNodesInitialized(), count = useStore(state => state.nodes.length)
  useEffect(() => { if (!pending.current || !initialized || !count) return; pending.current = false; void flow.fitView(fitOptions(inspector)) }, [initialized, count, flow, pending, inspector])
  return null
}

function DockButton({ label, children, ...props }: { label: string; children: ReactNode } & Omit<React.ComponentProps<typeof Button>, 'children'>) {
  return <HoverTooltip label={label}><Button type="button" size="icon-sm" variant="ghost" aria-label={label} className="text-muted-foreground hover:text-foreground" {...props}>{children}</Button></HoverTooltip>
}
const LegendLine = ({ dashed = false, both = false }: { dashed?: boolean; both?: boolean }) => <svg aria-hidden="true" width="32" height="10" viewBox="0 0 32 10" className="shrink-0 text-foreground-quaternary">
  <line x1={both ? 6 : 1} y1="5" x2="25" y2="5" stroke="currentColor" strokeWidth="1.5" {...(dashed ? { strokeDasharray: '4 3' } : {})} />
  <path d="M25 1.5 L31 5 L25 8.5 Z" fill="currentColor" />{both ? <path d="M7 1.5 L1 5 L7 8.5 Z" fill="currentColor" /> : null}
</svg>

function GraphDock({ busy, canUndo, canRedo, hiddenCount, editable, inspector, onArrange, onUndo, onRedo, onShowHidden }: { inspector: boolean; busy: boolean; canUndo: boolean; canRedo: boolean; hiddenCount: number; editable: boolean; onArrange(): void; onUndo(): void; onRedo(): void; onShowHidden(): void }) {
  const m = useMessages(), flow = useReactFlow(), { zoom } = useViewport()
  return <div role="toolbar" data-graph-chrome aria-label={m.knowledge_graph_controls()} className="nodrag nopan nowheel absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-md border border-border bg-background p-0.5 shadow-floating">
    <DockButton label={busy ? m.knowledge_layout_running() : m.knowledge_auto_layout()} aria-label={m.knowledge_auto_layout()} disabled={busy} onClick={onArrange}>{busy ? <Spinner aria-hidden="true" /> : <LayoutDashboard />}</DockButton>
    <DockButton label={m.knowledge_undo_layout()} disabled={!canUndo} onClick={onUndo}><Undo2 /></DockButton>
    <DockButton label={m.knowledge_redo_layout()} disabled={!canRedo} onClick={onRedo}><Redo2 /></DockButton>
    <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
    <DockButton label={m.knowledge_zoom_out()} onClick={() => void flow.zoomOut({ duration: 120 })}><Minus /></DockButton>
    <span className="w-11 text-center text-xs font-medium tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
    <DockButton label={m.knowledge_zoom_in()} onClick={() => void flow.zoomIn({ duration: 120 })}><Plus /></DockButton>
    <DockButton label={m.knowledge_fit_graph()} onClick={() => void flow.fitView(fitOptions(inspector))}><Maximize2 /></DockButton>
    {hiddenCount ? <><span aria-hidden="true" className="mx-1 h-4 w-px bg-border" /><DockButton label={m.knowledge_show_hidden_count({ count: hiddenCount })} onClick={onShowHidden}><Eye /></DockButton></> : null}
    <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
    <Popover>
      <HoverTooltip label={m.knowledge_graph_legend_title()}><PopoverTrigger asChild><Button type="button" size="icon-sm" variant="ghost" aria-label={m.knowledge_graph_legend_title()} className="text-muted-foreground hover:text-foreground"><Info /></Button></PopoverTrigger></HoverTooltip>
      <PopoverContent side="top" align="end" sideOffset={8} className="w-72 gap-2 p-3">
        <p className="m-0 text-xs font-medium text-muted-foreground">{m.knowledge_graph_legend_title()}</p>
        <ul className="m-0 grid list-none gap-1.5 p-0 text-sm text-foreground-secondary">
          <li className="flex items-center gap-2.5"><LegendLine />{m.knowledge_legend_structural()}</li>
          <li className="flex items-center gap-2.5"><LegendLine dashed />{m.knowledge_legend_recommends()}</li>
          <li className="flex items-center gap-2.5"><LegendLine both />{m.knowledge_legend_conflict()}</li>
        </ul>
        {editable ? <p className="m-0 border-t border-border pt-2 text-xs leading-5 text-muted-foreground">{m.knowledge_legend_connect()}</p> : null}
      </PopoverContent>
    </Popover>
  </div>
}

function GraphInspector({ node, shown, hidden, pinned, actions, onPin, onHide, onExpand, onClose }: { node: KnowledgeGraphNode; shown: number; hidden: number; pinned: boolean; actions?: ReactNode; onPin(): void; onHide(): void; onExpand(): void; onClose?: (() => void) | undefined }) {
  const m = useMessages()
  return <section data-graph-chrome aria-label={m.knowledge_graph_selection()} className="nodrag nopan nowheel absolute right-3 top-3 z-10 grid w-72 gap-3 rounded-md border border-border bg-background p-3 shadow-floating max-md:inset-x-3 max-md:bottom-16 max-md:top-auto max-md:w-auto">
    <header className="flex items-start gap-2">
      <div className="grid min-w-0 flex-1 gap-1">
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><KnowledgeKindDot kind={node.kind} />{knowledgeLabel(m, node.kind)}</span>
        <h3 className="m-0 text-sm font-semibold leading-5 text-foreground">{node.title}</h3>
      </div>
      {onClose ? <Button type="button" size="icon-xs" variant="ghost" aria-label={m.knowledge_graph_deselect()} className="-mr-1 -mt-0.5 text-muted-foreground" onClick={onClose}><X /></Button> : null}
    </header>
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
      <dt className="text-muted-foreground">{m.knowledge_base()}</dt><dd className="m-0 truncate text-foreground-secondary" title={node.baseName}>{node.baseName}</dd>
      {node.stages.length ? <><dt className="text-muted-foreground">{m.knowledge_stages()}</dt><dd className="m-0 text-foreground-secondary">{node.stages.map(stage => knowledgeLabel(m, stage)).join(' · ')}</dd></> : null}
      <dt className="text-muted-foreground">{m.knowledge_graph_connections()}</dt><dd className="m-0 tabular-nums text-foreground-secondary">{hidden ? m.knowledge_graph_connections_value({ shown, hidden }) : m.knowledge_relation_count({ count: shown })}</dd>
    </dl>
    {hidden ? <Button type="button" size="sm" variant="secondary" className="w-full" onClick={onExpand}><Plus />{m.knowledge_expand_neighbors({ count: hidden })}</Button> : null}
    <div className="-mx-1 grid gap-px border-t border-border pt-2">
      {actions}
      <button type="button" className={knowledgeInspectorRowClass} aria-pressed={pinned} onClick={onPin}>{pinned ? <PinOff /> : <Pin />}{pinned ? m.knowledge_unpin() : m.knowledge_pin()}</button>
      <button type="button" className={knowledgeInspectorRowClass} onClick={onHide}><EyeOff />{m.knowledge_hide_node()}</button>
    </div>
  </section>
}

export function KnowledgeGraphCanvas({ graph, editable, layout, onLayout, selectedEntity, selectedRelation, onEntity, onRelation, onConnect, onExpand, onArchive, onClearSelection, selectionActions, draft, className }: {
  graph: KnowledgeGraphResult; editable: boolean; layout: KnowledgeCanvasLayout; onLayout(layout: KnowledgeCanvasLayout): void;
  selectedEntity?: string; selectedRelation?: string; onEntity(id: string): void; onRelation(id: string): void;
  onConnect(fromId: string, toId: string): void; onExpand(id: string): void; onArchive(id: string): void; draft?: { fromId: string; toId: string };
  onClearSelection?(): void; selectionActions?(node: KnowledgeGraphNode): ReactNode; className?: string;
}) {
  const m = useMessages(), [nodes, setNodes] = useState<GraphNode[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(), [, setHistoryVersion] = useState(0)
  const worker = useRef<Worker | null>(null), generation = useRef(0), current = useRef(layout), onChange = useRef(onLayout), data = useRef(graph)
  const undo = useRef<KnowledgeCanvasLayout[]>([]), redo = useRef<KnowledgeCanvasLayout[]>([])
  // A fresh view (no saved viewport) fits its first layout; later expansions fit the nodes they add.
  const fitPending = useRef(false), fitFirstLayout = useRef(isDefaultViewport(layout.viewport)), firstGraph = useRef(graph)
  current.current = layout; onChange.current = onLayout; data.current = graph
  const save = useCallback((next: KnowledgeCanvasLayout, history = true) => { if (history) { undo.current.push(structuredClone(current.current)); undo.current = undo.current.slice(-40); redo.current = []; setHistoryVersion(value => value + 1) }; onChange.current(next) }, [])
  const cancelLayout = useCallback(() => { generation.current++; setBusy(false) }, [])
  useEffect(() => {
    const engine = new Worker(new URL('./knowledge-layout.worker.ts', import.meta.url), { type: 'module' }); worker.current = engine
    engine.onmessage = (event: MessageEvent<KnowledgeLayoutResponse>) => { if (event.data.requestId !== generation.current) return; setBusy(false); if (event.data.error) { fitPending.current = false; setError(new Error(event.data.error)) } else if (event.data.positions) save({ ...current.current, positions: event.data.positions }) }
    engine.onerror = () => { fitPending.current = false; setBusy(false); setError(new Error(m.knowledge_layout_failed())) }
    return () => { generation.current++; engine.terminate(); worker.current = null }
  }, [save, m])
  const arrange = useCallback(() => {
    const view = current.current, snapshot = data.current
    const existing = new Set(snapshot.nodes.map(node => node.id)), fixed = Object.fromEntries(Object.entries(view.positions).filter(([id]) => existing.has(id) && view.pinnedIds.includes(id)))
    const request: KnowledgeLayoutRequest = { requestId: ++generation.current, nodes: snapshot.nodes.map(node => ({ id: node.id, width: NODE_WIDTH, height: NODE_HEIGHT })), edges: snapshot.edges.map(edge => ({ id: edge.id, source: edge.fromEntityId, target: edge.toEntityId })), fixed }
    setBusy(true); setError(undefined); worker.current?.postMessage(request)
  }, [])
  useEffect(() => {
    cancelLayout()
    const first = graph === firstGraph.current
    // New nodes re-flow everything the curator has not pinned (dragging pins), so an expansion reads as one graph.
    if (graph.nodes.some(node => !current.current.positions[node.id])) { fitPending.current = !first || fitFirstLayout.current; arrange() }
    else if (first && fitFirstLayout.current) fitPending.current = true
  }, [graph, cancelLayout, arrange])
  const failed = Boolean(error)
  useEffect(() => {
    const hidden = new Set(layout.collapsedIds)
    setNodes(previous => {
      // Preserve React Flow's measured dimensions when updating business data.
      // Dropping them hides the node until ResizeObserver runs again, which can
      // blur the focused node between Enter (selection) and an arrow-key move.
      const existing = new Map(previous.map(node => [node.id, node]))
      // Unplaced nodes wait for the layout worker instead of flashing in a row at the origin.
      return graph.nodes.filter(node => !hidden.has(node.id) && (failed || layout.positions[node.id])).map((node, index) => ({ ...existing.get(node.id), id: node.id, type: 'knowledge', position: layout.positions[node.id] ?? { x: index * (NODE_WIDTH + 40), y: 0 }, selected: node.id === selectedEntity,
      data: { title: node.title, kind: knowledgeLabel(m, node.kind), kindKey: node.kind, base: node.baseName, editable: editable && !node.archived, archived: node.archived, pinned: layout.pinnedIds.includes(node.id), hidden: graph.hiddenNeighbors[node.id] ?? 0,
        pin: () => { cancelLayout(); save({ ...current.current, pinnedIds: current.current.pinnedIds.includes(node.id) ? current.current.pinnedIds.filter(id => id !== node.id) : [...current.current.pinnedIds, node.id] }) }, expand: () => onExpand(node.id) }, ariaLabel: `${knowledgeLabel(m, node.kind)}: ${node.title}`, deletable: false }))
    })
  }, [graph, layout.positions, layout.pinnedIds, layout.collapsedIds, editable, selectedEntity, failed, m, cancelLayout, save, onExpand])
  const edges = useMemo(() => {
    const peers = new Map<string, string[]>()
    for (const edge of graph.edges) { const key = [edge.fromEntityId, edge.toEntityId].sort().join(':'); peers.set(key, [...(peers.get(key) ?? []), edge.id]) }
    const hidden = new Set(layout.collapsedIds)
    const result: Edge[] = graph.edges.filter(edge => !hidden.has(edge.fromEntityId) && !hidden.has(edge.toEntityId)).map(edge => {
      const parallel = peers.get([edge.fromEntityId, edge.toEntityId].sort().join(':'))!.sort(), active = selectedRelation === edge.id
      const marker = { type: MarkerType.ArrowClosed, width: 16, height: 16, color: active ? edgeInkActive : edgeInk }
      return {
        id: edge.id, source: edge.fromEntityId, target: edge.toEntityId, type: 'knowledge', selected: active, deletable: false,
        markerEnd: marker, ...(edge.type === 'conflicts_with' ? { markerStart: marker } : {}),
        style: edge.type === 'recommends' ? { strokeDasharray: '5 4' } : {},
        data: { offset: (parallel.indexOf(edge.id) - (parallel.length - 1) / 2) * 70 * (edge.fromEntityId < edge.toEntityId ? 1 : -1), label: `${knowledgeLabel(m, edge.type)}${edge.condition ? ` · ${m.knowledge_condition_short()}` : ''}`, status: edge.endpointStale ? m.knowledge_endpoint_updated() : knowledgeLabel(m, edge.reviewState), warn: edge.endpointStale },
        ariaLabel: `${edge.fromTitle} ${knowledgeLabel(m, edge.type)} ${edge.toTitle}`,
      }
    })
    if (draft) result.push({ id: 'unsaved-connection', source: draft.fromId, target: draft.toId, label: m.knowledge_unsaved_connection(), labelBgPadding: [6, 2], labelBgBorderRadius: 4, labelStyle: { fontSize: 12, fill: 'var(--foreground-secondary)' }, labelBgStyle: { fill: 'var(--background)' }, style: { stroke: edgeInkActive, strokeDasharray: '3 4' }, markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: edgeInkActive }, selectable: false, deletable: false })
    return result
  }, [graph.edges, selectedRelation, layout.collapsedIds, draft, m])
  const onNodesChange = useCallback((changes: NodeChange<GraphNode>[]) => {
    setNodes(current => applyNodeChanges(changes.filter(change => change.type !== 'remove'), current))
    const completedMoves = changes.filter(change => change.type === 'position' && change.dragging !== true && change.position)
    if (completedMoves.length) { cancelLayout(); const next = { ...current.current, positions: { ...current.current.positions }, pinnedIds: [...current.current.pinnedIds] }; for (const change of completedMoves) if (change.type === 'position' && change.position) { next.positions[change.id] = change.position; if (!next.pinnedIds.includes(change.id)) next.pinnedIds.push(change.id) }; save(next) }
  }, [cancelLayout, save])
  const history = (forward: boolean) => { const origin = forward ? redo.current : undo.current, destination = forward ? undo.current : redo.current, previous = origin.pop(); if (previous) { cancelLayout(); destination.push(structuredClone(current.current)); setHistoryVersion(value => value + 1); onChange.current(previous) } }
  const selectedNode = selectedEntity && !layout.collapsedIds.includes(selectedEntity) ? graph.nodes.find(node => node.id === selectedEntity) : undefined
  const truncated = graph.truncatedNodes + graph.truncatedEdges > 0
  return <div className={cn('h-full w-full', className)} onKeyDown={event => {
    // Portaled popovers bubble through React; only keys pressed inside the canvas belong to it.
    if (!event.currentTarget.contains(event.target as globalThis.Node) || (event.target as HTMLElement).closest('input, textarea, select, [contenteditable=true], [data-graph-chrome]')) return
    if (event.key === 'Enter' || event.key === ' ') { const element = (event.target as HTMLElement).closest('.react-flow__node, .react-flow__edge'); if (element === event.target) { const id = element.getAttribute('data-id'); if (id) { event.preventDefault(); if (element.classList.contains('react-flow__edge')) onRelation(id); else onEntity(id) } } }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); history(event.shiftKey) }
    if (editable && event.key === 'Delete' && selectedEntity) { event.preventDefault(); onArchive(selectedEntity) }
  }}>
    <ReactFlow<GraphNode> nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodesChange={onNodesChange} defaultViewport={layout.viewport} proOptions={{ hideAttribution: true }}
      className="[--xy-handle-background-color:var(--background)] [--xy-handle-border-color:var(--foreground-quaternary)] [--xy-connectionline-stroke-default:var(--foreground-secondary)]"
      onNodeClick={(_, node) => onEntity(node.id)} onEdgeClick={(_, edge) => onRelation(edge.id)} onPaneClick={() => onClearSelection?.()} onConnect={connection => onConnect(connection.source, connection.target)} nodesConnectable={editable}
      isValidConnection={connection => { const from = graph.nodes.find(node => node.id === connection.source), to = graph.nodes.find(node => node.id === connection.target); return Boolean(editable && from && to && from.id !== to.id && !from.archived && !to.archived && Object.values(knowledgeRelationEndpoints).some(rule => rule.from.includes(from.kind) && rule.to.includes(to.kind))) }}
      onNodeDragStart={() => { cancelLayout(); fitPending.current = false }}
      onMoveEnd={(_, viewport) => onChange.current({ ...current.current, viewport })} deleteKeyCode={null} minZoom={0.1} maxZoom={4} ariaLabelConfig={{
        'node.a11yDescription.default': m.knowledge_node_keyboard(), 'node.a11yDescription.keyboardDisabled': m.knowledge_node_keyboard(),
        'node.a11yDescription.ariaLiveMessage': ({ x, y }) => m.knowledge_node_moved({ x, y }),
        'edge.a11yDescription.default': m.knowledge_edge_keyboard(), 'handle.ariaLabel': m.knowledge_graph_source(),
      }}>
      <FitAfterLayout pending={fitPending} inspector={Boolean(selectedNode)} />
      <GraphDock busy={busy} canUndo={undo.current.length > 0} canRedo={redo.current.length > 0} hiddenCount={layout.collapsedIds.length} editable={editable} inspector={Boolean(selectedNode)}
        onArrange={() => arrange()} onUndo={() => history(false)} onRedo={() => history(true)} onShowHidden={() => { cancelLayout(); save({ ...current.current, collapsedIds: [] }) }} />
    </ReactFlow>
    {selectedNode ? <GraphInspector node={selectedNode} shown={graph.edges.filter(edge => edge.fromEntityId === selectedNode.id || edge.toEntityId === selectedNode.id).length} hidden={graph.hiddenNeighbors[selectedNode.id] ?? 0} pinned={layout.pinnedIds.includes(selectedNode.id)}
      actions={selectionActions?.(selectedNode)} onClose={onClearSelection} onExpand={() => onExpand(selectedNode.id)}
      onPin={() => { cancelLayout(); save({ ...current.current, pinnedIds: current.current.pinnedIds.includes(selectedNode.id) ? current.current.pinnedIds.filter(id => id !== selectedNode.id) : [...current.current.pinnedIds, selectedNode.id] }) }}
      onHide={() => { cancelLayout(); save({ ...current.current, collapsedIds: [...current.current.collapsedIds, selectedNode.id] }) }} /> : null}
    {error || truncated ? <div className="pointer-events-none absolute bottom-3 left-3 z-10 grid max-w-80 gap-2 max-md:bottom-16 max-md:right-3">
      {error ? <div className="pointer-events-auto rounded-md bg-background shadow-floating"><KnowledgeError error={error} retry={() => arrange()} /></div> : null}
      {truncated ? <p className="m-0 w-fit rounded-md border border-border bg-background px-2 py-1 text-xs text-muted-foreground shadow-floating">{m.knowledge_graph_truncated({ nodes: graph.truncatedNodes, edges: graph.truncatedEdges })}</p> : null}
    </div> : null}
  </div>
}
