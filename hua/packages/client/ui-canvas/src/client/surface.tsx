import type { Images } from './preview-host.ts'
import { Preview } from './preview.tsx'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent } from 'react'
import { ReactFlow, applyNodeChanges, getNodesBounds, getViewportForBounds, type ReactFlowInstance, type NodeChange } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasEdit } from '@hua/canvas-yjs/types'
import type { MediaObjectId, NodeId } from '@hua/ids'
import { AGENT_HIGHLIGHT_DURATION_MS, isAgentOrigin } from './agent-badge.tsx'
import { Mirror, type Card, type Graph } from './mirror.ts'
import { toCanvasNodeReferenceInsert } from './node-reference.tsx'
import {
  defaultMediaUrlFor,
  type CanvasMediaVariant,
  type CanvasNodeRuntimeState,
  type NodeUiRegistry,
} from './node-registry.ts'
import { buildNodeTypes, CanvasNodeProvider, createDefaultNodeUiRegistry } from './node-renderer.tsx'
import { synchronize, type Actions, type ConversationLocateTarget } from './sync.ts'
import { Overview } from './overview.tsx'
import css from './surface.module.css'

type Props = Pick<PropsRuntime<'hua.canvas.surface'>, 'canvasId' | 'focus'> & PropsLocale<'huaFlow'> & {
  actions: Actions
  images: Images
  registry?: NodeUiRegistry
  urlFor?: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  getRuntime?: (id: NodeId) => CanvasNodeRuntimeState | undefined
  subscribeRuntime?: (id: NodeId, listener: () => void) => () => void
}

interface HighlightStore {
  readonly isHighlighted: (id: string) => boolean
  readonly subscribe: (id: string, listener: () => void) => () => void
  replace(ids: Iterable<string>): void
  remove(ids: Iterable<string>): void
  clear(): void
}

function createHighlightStore(): HighlightStore {
  const active = new Set<string>()
  const listeners = new Map<string, Set<() => void>>()
  const notify = (changed: Iterable<string>) => {
    for (const id of changed) {
      const set = listeners.get(id)
      if (!set) continue
      for (const listener of set) listener()
    }
  }
  return {
    isHighlighted: id => active.has(id),
    subscribe(id, listener) {
      let set = listeners.get(id)
      if (!set) {
        set = new Set()
        listeners.set(id, set)
      }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (!set.size) listeners.delete(id)
      }
    },
    replace(ids) {
      const next = new Set(ids)
      const changed = new Set<string>()
      for (const id of active) if (!next.has(id)) changed.add(id)
      for (const id of next) if (!active.has(id)) changed.add(id)
      if (!changed.size) return
      active.clear()
      for (const id of next) active.add(id)
      notify(changed)
    },
    remove(ids) {
      const changed: string[] = []
      for (const id of ids) {
        if (active.delete(id)) changed.push(id)
      }
      if (changed.length) notify(changed)
    },
    clear() {
      if (!active.size) return
      const changed = Array.from(active)
      active.clear()
      notify(changed)
    },
  }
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
  const [highlightStore] = useState(createHighlightStore)
  const [offline, setOffline] = useState(false)
  const [failed, setFailed] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [initial, setInitial] = useState({ x: 24, y: 80, zoom: 1 })
  const [small, setSmall] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [contextMenu, setContextMenu] = useState<{ readonly node: Card; readonly x: number; readonly y: number } | null>(null)
  const [referencing, setReferencing] = useState(false)
  const [referenceFailed, setReferenceFailed] = useState(false)
  const flow = useRef<ReactFlowInstance<Card> | null>(null)
  const [ready, setReady] = useState(false)
  const handled = useRef<Props['focus']>(undefined)
  const area = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const confirmed = useRef<Graph | null>(null)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reconnect = useRef<() => void>(() => {})
  useEffect(() => {
    const nextMirror = new Mirror(type => registry.get(type)?.defaultSize)
    setMirror(nextMirror)
    let current: AbortController | undefined
    const clearHighlightTimer = () => {
      if (highlightTimer.current !== null) {
        clearTimeout(highlightTimer.current)
        highlightTimer.current = null
      }
    }
    const publish = (next: Graph) => {
      if (!confirmed.current && next.nodes.length > 100 && area.current) {
        const view = getViewportForBounds(getNodesBounds(next.nodes), area.current.clientWidth, area.current.clientHeight, 0.01, 1, 0.15)
        setInitial(view)
        setZoom(view.zoom)
        setSmall(view.zoom < 0.45)
      }
      confirmed.current = next
      actions.changed(canvasId)
      if (!next.snapshot && next.changedNodeIds?.length) {
        const highlighted = next.highlightedNodeIds
          ?? (isAgentOrigin(next.origin) ? next.changedNodeIds : [])
        if (highlighted.length) {
          clearHighlightTimer()
          highlightStore.replace(highlighted)
          highlightTimer.current = setTimeout(() => {
            highlightStore.clear()
            highlightTimer.current = null
          }, AGENT_HIGHLIGHT_DURATION_MS)
        } else {
          highlightStore.remove(next.changedNodeIds)
        }
      }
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
      clearHighlightTimer()
      highlightStore.clear()
      current?.abort()
      nextMirror.dispose()
    }
  }, [canvasId, actions, registry, highlightStore])

  const locateConversation = useMemo(() => {
    const locate = actions.locateConversation
    if (!locate) return undefined
    return (target: Omit<ConversationLocateTarget, 'canvasId'>) => locate({ canvasId, ...target })
  }, [actions.locateConversation, canvasId])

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
    () => (mirror ? {
      mirror,
      registry,
      urlFor,
      t,
      getRuntime,
      subscribeRuntime,
      isHighlighted: highlightStore.isHighlighted,
      subscribeHighlight: highlightStore.subscribe,
      ...(locateConversation ? { onLocateConversation: locateConversation } : {}),
      ...(actions.openMedia ? { onOpenMedia: actions.openMedia } : {}),
    } : null),
    [mirror, registry, urlFor, t, getRuntime, subscribeRuntime, highlightStore, locateConversation, actions.openMedia],
  )
  const selectedNodes = useMemo(
    () => (graph?.nodes ?? []).filter(node => node.selected),
    [graph],
  )

  useEffect(() => {
    setReferenceFailed(false)
  }, [selectedNodes])

  useEffect(() => {
    if (!contextMenu) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null)
    }
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) return
      setContextMenu(null)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [contextMenu])

  const sendNodesToAgent = useCallback(async (cards: readonly Card[]) => {
    const referenceNodes = actions.referenceNodes
    if (!referenceNodes || cards.length === 0 || referencing) return
    setContextMenu(null)
    setReferenceFailed(false)
    setReferencing(true)
    try {
      const result = await referenceNodes({
        canvasId,
        nodes: cards.map(card => ({
          nodeId: card.data.nodeId,
          title: card.data.title,
          nodeType: card.data.nodeType,
          reference: toCanvasNodeReferenceInsert({ nodeId: card.data.nodeId, title: card.data.title }),
        })),
      })
      if (!result.ok) setReferenceFailed(true)
    } catch {
      setReferenceFailed(true)
    } finally {
      setReferencing(false)
    }
  }, [actions.referenceNodes, canvasId, referencing])

  const openNodeContextMenu = useCallback((event: ReactMouseEvent, node: Card) => {
    if (!actions.referenceNodes) return
    event.preventDefault()
    const rect = area.current?.getBoundingClientRect()
    const rawX = rect ? event.clientX - rect.left : event.clientX
    const rawY = rect ? event.clientY - rect.top : event.clientY
    const maxX = rect ? Math.max(8, rect.width - 236) : rawX
    const maxY = rect ? Math.max(8, rect.height - 120) : rawY
    setContextMenu({
      node,
      x: Math.max(8, Math.min(rawX, maxX)),
      y: Math.max(8, Math.min(rawY, maxY)),
    })
  }, [actions.referenceNodes])

  const closeContextMenu = useCallback(() => { setContextMenu(null) }, [])

  const contextIncludesSelection = Boolean(
    contextMenu && selectedNodes.length > 1 && selectedNodes.some(node => node.id === contextMenu.node.id),
  )

  const overview = small && (graph?.nodes.length ?? 0) > 100
  const disabled = offline || saving || !graph
  return <div className={css.surface} data-canvas-surface="true" ref={area}>
    {graph && nodeContext && <CanvasNodeProvider value={nodeContext}>
      <ReactFlow<Card> defaultViewport={initial} nodes={overview ? [] : graph.nodes} edges={overview ? [] : graph.edges}
        nodeTypes={nodeTypes} minZoom={0.01} maxZoom={2} onlyRenderVisibleElements nodesConnectable={false}
        deleteKeyCode={null} multiSelectionKeyCode={['Meta', 'Control', 'Shift']} nodesDraggable={!disabled}
        onNodesChange={changes} onInit={init} onMove={moved} onMoveEnd={stopped}
        onNodeContextMenu={openNodeContextMenu} onPaneClick={closeContextMenu} onMoveStart={closeContextMenu}>
        {overview && <Overview nodes={graph.nodes} edges={graph.edges} />}
      </ReactFlow>
    </CanvasNodeProvider>}
    {actions.referenceNodes && selectedNodes.length > 0 && (
      <div
        className={css.selectionBar}
        role="toolbar"
        aria-label={t('selectionActions')}
        data-canvas-selection-bar="true"
        data-selected-count={selectedNodes.length}
      >
        <span className={css.selectionSummary}>
          {selectedNodes.length === 1
            ? selectedNodes[0]?.data.title
            : `${selectedNodes.length} ${t('selectedCount')}`}
        </span>
        <button
          type="button"
          className={css.selectionAction}
          data-action="reference-agent"
          disabled={referencing}
          onClick={() => { void sendNodesToAgent(selectedNodes) }}
        >
          <span className={css.referenceAt} aria-hidden="true">@</span>
          <span>{t('sendToAgent')}</span>
        </button>
      </div>
    )}
    {actions.referenceNodes && contextMenu && (
      <div
        ref={menuRef}
        className={css.contextMenu}
        role="menu"
        aria-label={t('nodeContextMenu')}
        data-canvas-node-menu="true"
        data-target-node-id={contextMenu.node.data.nodeId}
        style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
      >
        <div className={css.contextMenuHeader}>{contextMenu.node.data.title}</div>
        {contextIncludesSelection ? (
          <>
            <button
              type="button"
              role="menuitem"
              className={css.contextMenuItem}
              data-action="reference-selected"
              disabled={referencing}
              onClick={() => { void sendNodesToAgent(selectedNodes) }}
            >
              <span className={css.referenceAt} aria-hidden="true">@</span>
              <span>{`${t('sendToAgent')} (${selectedNodes.length})`}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className={css.contextMenuItem}
              data-action="reference-single"
              disabled={referencing}
              onClick={() => { void sendNodesToAgent([contextMenu.node]) }}
            >
              <span>{t('mentionThisOnly')}</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            role="menuitem"
            className={css.contextMenuItem}
            data-action="reference-single"
            disabled={referencing}
            onClick={() => { void sendNodesToAgent([contextMenu.node]) }}
          >
            <span className={css.referenceAt} aria-hidden="true">@</span>
            <span>{t('sendToAgent')}</span>
          </button>
        )}
      </div>
    )}
    {referenceFailed && (
      <div className={css.referenceAlert} role="alert" data-canvas-reference-error="true">
        <span>{t('referenceFailed')}</span>
        <button type="button" onClick={() => { setReferenceFailed(false) }}>{t('close')}</button>
      </div>
    )}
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
    {preview && <Preview images={images} key={canvasId} canvasId={canvasId} t={t} close={closePreview} onOpenMedia={actions.openMedia} />}
    {offline ? <div className={css.notice} role="alert">{t('offline')} <button onClick={() => { reconnect.current() }}>{t('retry')}</button></div>
      : failed ? <div className={css.notice} role="alert">{t('failed')}</div>
      : !graph || !graph.nodes.length ? <div className={css.notice} role="status">{t(graph ? 'empty' : 'loading')}</div> : null}
  </div>
}
