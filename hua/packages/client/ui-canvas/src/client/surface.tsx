import type { Images } from './preview-host.ts'
import { Preview } from './preview.tsx'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ReactFlow, applyNodeChanges, getNodesBounds, getViewportForBounds, type NodeProps, type ReactFlowInstance, type NodeChange } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasEdit } from '@hua/canvas-yjs/types'
import { AGENT_HIGHLIGHT_DURATION_MS, AgentBadge, isAgentOrigin } from './agent-badge.tsx'
import { Mirror, type Card, type Graph } from './mirror.ts'
import { synchronize, type Actions, type ConversationLocateResult, type ConversationLocateTarget } from './sync.ts'
import { Overview } from './overview.tsx'
import css from './surface.module.css'

interface CardSurfaceContextValue {
  readonly t: PropsLocale<'huaFlow'>['t']
  readonly highlightedIds: ReadonlySet<string>
  readonly onLocateConversation?: (target: Omit<ConversationLocateTarget, 'canvasId'>) => Promise<ConversationLocateResult>
}

const CardSurfaceContext = createContext<CardSurfaceContextValue | null>(null)

function CardNode({ id, data, selected }: NodeProps<Card>) {
  const surface = useContext(CardSurfaceContext)
  const highlighted = Boolean(data.highlighted || surface?.highlightedIds.has(id))
  return <article
    className={css.card}
    data-selected={selected}
    data-agent-origin={data.attribution?.author}
    data-agent-highlighted={highlighted ? 'true' : undefined}
  >
    {data.attribution && surface && <AgentBadge
      nodeId={id}
      attribution={data.attribution}
      highlighted={highlighted}
      t={surface.t}
      {...(surface.onLocateConversation ? { onLocateConversation: surface.onLocateConversation } : {})}
    />}
    <div className={css.cardBody}>
      <strong>{data.title}</strong>
      <p>{data.text}</p>
    </div>
  </article>
}

const nodeTypes = {
  card: CardNode,
}

type Props = Pick<PropsRuntime<'hua.canvas.surface'>, 'canvasId' | 'focus'> & PropsLocale<'huaFlow'> & { actions: Actions; images: Images }

/** Render confirmed cards and keep gesture previews out of the mirror. */
export function Surface({ canvasId, focus, actions, images, t }: Props) {
  const [preview, setPreview] = useState(false)
  const closePreview = useCallback(() => { setPreview(false) }, [])
  const [graph, setGraph] = useState<Graph>()
  const [highlightedIds, setHighlightedIds] = useState<ReadonlySet<string>>(() => new Set())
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
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reconnect = useRef<() => void>(() => {})
  useEffect(() => {
    const mirror = new Mirror()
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
          setHighlightedIds(new Set(highlighted))
          highlightTimer.current = setTimeout(() => {
            setHighlightedIds(new Set())
            highlightTimer.current = null
          }, AGENT_HIGHLIGHT_DURATION_MS)
        } else {
          const touched = new Set(next.changedNodeIds)
          setHighlightedIds(previous => {
            if (!previous.size) return previous
            const remaining = new Set(Array.from(previous).filter(id => !touched.has(id)))
            return remaining.size === previous.size ? previous : remaining
          })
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
      void synchronize(actions, canvasId, mirror, current.signal, publish, setOffline)
    }
    const unsubscribe = actions.onReset(reconnect.current)
    reconnect.current()
    return () => {
      unsubscribe()
      clearHighlightTimer()
      setHighlightedIds(new Set())
      current?.abort()
      mirror.dispose()
    }
  }, [canvasId, actions])

  const locateConversation = useMemo(() => {
    const locate = actions.locateConversation
    if (!locate) return undefined
    return (target: Omit<ConversationLocateTarget, 'canvasId'>) => locate({ canvasId, ...target })
  }, [actions.locateConversation, canvasId])

  const cardSurface = useMemo<CardSurfaceContextValue>(() => ({
    t,
    highlightedIds,
    ...(locateConversation ? { onLocateConversation: locateConversation } : {}),
  }), [highlightedIds, locateConversation, t])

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
  const overview = small && (graph?.nodes.length ?? 0) > 100
  const disabled = offline || saving || !graph
  return <CardSurfaceContext.Provider value={cardSurface}>
    <div className={css.surface} data-canvas-surface="true" ref={area}>
      {graph && <ReactFlow<Card> defaultViewport={initial} nodes={overview ? [] : graph.nodes} edges={overview ? [] : graph.edges}
        nodeTypes={nodeTypes} minZoom={0.01} maxZoom={2} onlyRenderVisibleElements nodesConnectable={false}
        deleteKeyCode={null} nodesDraggable={!disabled} onNodesChange={changes} onInit={init} onMove={moved}
        onMoveEnd={stopped}>
        {overview && <Overview nodes={graph.nodes} edges={graph.edges} />}
      </ReactFlow>}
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
  </CardSurfaceContext.Provider>
}
