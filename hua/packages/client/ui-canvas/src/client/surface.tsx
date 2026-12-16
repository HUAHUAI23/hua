import type { Images } from './preview-host.ts'
import { Preview } from './preview.tsx'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ReactFlow, applyNodeChanges, getNodesBounds, getViewportForBounds, type ReactFlowInstance, type NodeChange } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasEdit } from '@hua/canvas-yjs/types'
import type { MediaObjectId, NodeId } from '@hua/ids'
import { Mirror, type Card, type Graph } from './mirror.ts'
import {
  defaultMediaUrlFor,
  type CanvasMediaVariant,
  type CanvasNodeRuntimeState,
  type NodeUiRegistry,
} from './node-registry.ts'
import { buildNodeTypes, CanvasNodeProvider, createDefaultNodeUiRegistry } from './node-renderer.tsx'
import { synchronize, type Actions } from './sync.ts'
import { Overview } from './overview.tsx'
import css from './surface.module.css'

type Props = PropsRuntime<'hua.canvas.surface'> & PropsLocale<'huaFlow'> & {
  actions: Actions
  images: Images
  registry?: NodeUiRegistry
  urlFor?: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  getRuntime?: (id: NodeId) => CanvasNodeRuntimeState | undefined
  subscribeRuntime?: (id: NodeId, listener: () => void) => () => void
}

/** Render confirmed cards and keep gesture previews out of the mirror. */
export function Surface({
  canvasId,
  focus,
  actions,
  images,
  registry: providedRegistry,
  urlFor = defaultMediaUrlFor,
  getRuntime,
  subscribeRuntime,
  t,
}: Props) {
  const [fallbackRegistry] = useState(createDefaultNodeUiRegistry)
  const registry = providedRegistry ?? fallbackRegistry
  const registryVersion = useSyncExternalStore(
    useCallback(listener => registry.subscribe(listener), [registry]),
    () => registry.version,
    () => registry.version,
  )
  const nodeTypes = useMemo(() => {
    void registryVersion
    return buildNodeTypes(registry)
  }, [registry, registryVersion])

  const [preview, setPreview] = useState(false)
  const closePreview = useCallback(() => { setPreview(false) }, [])
  const [mirror, setMirror] = useState<Mirror>()
  const [graph, setGraph] = useState<Graph>()
  const [offline, setOffline] = useState(false)
  const [failed, setFailed] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [initial, setInitial] = useState({ x: 24, y: 80, zoom: 1 })
  const [small, setSmall] = useState(false)
  const [zoom, setZoom] = useState(1)
  const flow = useRef<ReactFlowInstance<Card> | null>(null)
  const [ready, setReady] = useState(false)
  const handled = useRef<Props['focus']>(undefined)
  const area = useRef<HTMLDivElement>(null)
  const confirmed = useRef<Graph | null>(null)
  const reconnect = useRef<() => void>(() => {})
  useEffect(() => {
    const nextMirror = new Mirror(type => registry.get(type)?.defaultSize)
    setMirror(nextMirror)
    let current: AbortController | undefined
    const publish = (next: Graph) => {
      if (!confirmed.current && next.nodes.length > 100 && area.current) {
        const view = getViewportForBounds(getNodesBounds(next.nodes), area.current.clientWidth, area.current.clientHeight, 0.01, 1, 0.15)
        setInitial(view)
        setZoom(view.zoom)
        setSmall(view.zoom < 0.45)
      }
      confirmed.current = next
      actions.changed(canvasId)
      setGraph(old => {
        if (!old) return next
        const local = new Map(old.nodes.filter(node => node.dragging || node.selected).map(node => [node.id, node]))
        if (!local.size) return next
        return { ...next, nodes: next.nodes.map(node => {
          const prior = local.get(node.id)
          if (!prior) return node
          return prior.dragging ? { ...node, position: prior.position, dragging: true, selected: prior.selected === true }
            : { ...node, selected: true }
        }) }
      })
    }
    reconnect.current = () => {
      current?.abort()
      current = new AbortController()
      void synchronize(actions, canvasId, nextMirror, current.signal, publish, setOffline)
    }
    const unsubscribe = actions.onReset(reconnect.current)
    reconnect.current()
    return () => {
      unsubscribe()
      current?.abort()
      nextMirror.dispose()
    }
  }, [canvasId, actions, registry])

  useEffect(() => {
    if (!ready || !focus || handled.current === focus || !flow.current) return
    const node = graph?.nodes.find(item => item.id === focus.nodeId)
    if (!node) return
    handled.current = focus
    setSmall(false)
    void flow.current.setCenter(node.position.x + (node.width ?? 0) / 2, node.position.y + (node.height ?? 0) / 2, { zoom: 1 })
    setGraph(current => current && {
      ...current, nodes: current.nodes.map(item => ({ ...item, selected: item.id === focus.nodeId })),
    })
  }, [focus, graph, ready])

  const edit = useCallback(async (operation: CanvasEdit) => {
    setSaving(true)
    setFailed(false)
    try {
      const result = await actions.edit(canvasId, operation)
      if (!result.ok) throw new Error(result.error.message)
      if (operation.op === 'add') setDraft('')
    } catch {
      setFailed(true)
      if (confirmed.current) setGraph(confirmed.current)
    } finally {
      setSaving(false)
    }
  }, [actions, canvasId])
  const changes = useCallback((items: NodeChange<Card>[]) => {
    setGraph(old => old && { ...old, nodes: applyNodeChanges(items, old.nodes) })
    const positions = items.flatMap(item => item.type === 'position' && item.dragging === false && item.position
      ? [{ id: item.id, ...item.position }] : [])
    if (positions.length) void edit({ op: 'move', positions })
  }, [edit])
  const init = useCallback((instance: ReactFlowInstance<Card>) => { flow.current = instance; setReady(true) }, [])
  const moved = useCallback((_: unknown, view: { zoom: number }) => {
    setSmall(view.zoom < 0.45)
  }, [])
  const stopped = useCallback((_: unknown, view: { zoom: number }) => { setZoom(view.zoom) }, [])
  const fit = () => {
    if (!graph?.nodes.length || !area.current) return
    const { clientWidth, clientHeight } = area.current
    void flow.current?.setViewport(getViewportForBounds(getNodesBounds(graph.nodes), clientWidth, clientHeight, 0.01, 1, 0.15))
  }
  const nodeContext = useMemo(
    () => (mirror ? { mirror, registry, urlFor, t, getRuntime, subscribeRuntime } : null),
    [mirror, registry, urlFor, t, getRuntime, subscribeRuntime],
  )
  const overview = small && (graph?.nodes.length ?? 0) > 100
  const disabled = offline || saving || !graph
  return <div className={css.surface} ref={area}>
    {graph && nodeContext && <CanvasNodeProvider value={nodeContext}>
      <ReactFlow<Card> defaultViewport={initial} nodes={overview ? [] : graph.nodes} edges={overview ? [] : graph.edges}
        nodeTypes={nodeTypes} minZoom={0.01} maxZoom={2} onlyRenderVisibleElements nodesConnectable={false}
        deleteKeyCode={null} nodesDraggable={!disabled} onNodesChange={changes} onInit={init} onMove={moved}
        onMoveEnd={stopped}>
        {overview && <Overview nodes={graph.nodes} edges={graph.edges} />}
      </ReactFlow>
    </CanvasNodeProvider>}
    <div className={css.controls}>
      <button aria-label={t('zoomOut')} onClick={() => { void flow.current?.zoomOut() }}>−</button>
      <output>{Math.round(zoom * 100)}%</output>
      <button aria-label={t('zoomIn')} onClick={() => { void flow.current?.zoomIn() }}>+</button>
      <button onClick={fit}>{t('fit')}</button>
    </div>
    <form className={css.entry} onSubmit={event => {
      event.preventDefault()
      if (!disabled && draft.trim()) void edit({ op: 'add', text: draft, title: t('title') })
    }}>
      <button type="button" onClick={() => { setPreview(true) }}>{t('preview')}</button>
      <input aria-label={t('input')} placeholder={t('input')} disabled={saving} value={draft} onChange={event => { setDraft(event.currentTarget.value) }} />
      <button disabled={disabled || !draft.trim()}>{t('add')}</button>
    </form>
    {preview && <Preview images={images} key={canvasId} canvasId={canvasId} t={t} close={closePreview} />}
    {offline ? <div className={css.notice} role="alert">{t('offline')} <button onClick={() => { reconnect.current() }}>{t('retry')}</button></div>
      : failed ? <div className={css.notice} role="alert">{t('failed')}</div>
      : !graph || !graph.nodes.length ? <div className={css.notice} role="status">{t(graph ? 'empty' : 'loading')}</div> : null}
  </div>
}
