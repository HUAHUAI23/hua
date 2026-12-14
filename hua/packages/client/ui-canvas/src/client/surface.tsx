import { useCallback, useEffect, useRef, useState } from 'react'
import { ReactFlow, applyNodeChanges, getNodesBounds, getViewportForBounds, type NodeProps, type ReactFlowInstance, type NodeChange } from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RemoteResult, RemoteStreamHandle } from '@deepseek-ai/dsh-typert-protocol'
import type { CanvasAck, CanvasDelta, CanvasEdit, CanvasFrame } from '@hua/canvas-yjs/types'
import type { CanvasId } from '@hua/ids'
import { Mirror, type Card, type Graph } from './mirror.ts'
import { Overview } from './overview.tsx'
import css from './surface.module.css'

export interface Actions {
  snapshot(id: CanvasId, vector: string): Promise<RemoteResult<CanvasDelta>>
  follow(id: CanvasId, seq: number, signal: AbortSignal): RemoteStreamHandle<CanvasFrame, CanvasAck>
  edit(id: CanvasId, edit: CanvasEdit): Promise<RemoteResult<number>>
  onReset(listener: () => void): () => void
}

const nodeTypes = {
  card: ({ data, selected }: NodeProps<Card>) => <article className={css.card} data-selected={selected}>
    <strong>{data.title}</strong><p>{data.text}</p>
  </article>,
}

type Props = PropsRuntime<'hua.canvas.surface'> & PropsLocale<'huaFlow'> & { actions: Actions }

/** Render confirmed cards and keep gesture previews out of the mirror. */
export function Surface({ canvasId, actions, t }: Props) {
  const [graph, setGraph] = useState<Graph>()
  const [offline, setOffline] = useState(false)
  const [failed, setFailed] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [initial, setInitial] = useState({ x: 24, y: 80, zoom: 1 })
  const [small, setSmall] = useState(false)
  const [zoom, setZoom] = useState(1)
  const flow = useRef<ReactFlowInstance<Card> | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const confirmed = useRef<Graph | null>(null)
  const reconnect = useRef<() => void>(() => {})
  useEffect(() => {
    const mirror = new Mirror()
    let current: AbortController | undefined
    const publish = (next: Graph) => {
      if (!confirmed.current && next.nodes.length > 100 && area.current) {
        const view = getViewportForBounds(getNodesBounds(next.nodes), area.current.clientWidth, area.current.clientHeight, 0.01, 1, 0.15)
        setInitial(view)
        setZoom(view.zoom)
        setSmall(view.zoom < 0.45)
      }
      confirmed.current = next
      setGraph(next)
    }
    const run = async (signal: AbortSignal) => {
      try {
        while (!signal.aborted) {
          const result = await actions.snapshot(canvasId, mirror.vector())
          signal.throwIfAborted()
          if (!result.ok) throw new Error(result.error.message)
          publish(mirror.receive(result.value, true))
          setOffline(false)
          const stream = actions.follow(canvasId, mirror.seq, signal)
          try {
            for await (const frame of stream) {
              signal.throwIfAborted()
              if (frame.seq !== mirror.seq + 1) break
              const update = Uint8Array.from(atob(frame.update), char => char.charCodeAt(0))
              publish(mirror.receive({ seq: frame.seq, update }))
              stream.send({ appliedSeq: frame.seq })
            }
          } finally {
            stream.dispose()
          }
        }
      } catch {
        if (!signal.aborted) setOffline(true)
      }
    }
    reconnect.current = () => {
      current?.abort()
      current = new AbortController()
      void run(current.signal)
    }
    const unsubscribe = actions.onReset(reconnect.current)
    reconnect.current()
    return () => {
      unsubscribe()
      current?.abort()
      mirror.dispose()
    }
  }, [canvasId, actions])

  const edit = async (operation: CanvasEdit) => {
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
  }
  const changes = useCallback((items: NodeChange<Card>[]) => {
    setGraph(old => old && { ...old, nodes: applyNodeChanges(items, old.nodes) })
  }, [])
  const init = useCallback((instance: ReactFlowInstance<Card>) => { flow.current = instance }, [])
  const moved = useCallback((_: unknown, view: { zoom: number }) => {
    setSmall(view.zoom < 0.45)
  }, [])
  const stopped = useCallback((_: unknown, view: { zoom: number }) => { setZoom(view.zoom) }, [])
  const dragStop = useCallback((_: unknown, node: Card, movedNodes: Card[]) => {
    const positions = (movedNodes.length ? movedNodes : [node]).map(({ id, position }) => ({ id, ...position }))
    void edit({ op: 'move', positions })
  }, [actions, canvasId])
  const fit = () => {
    if (!graph?.nodes.length || !area.current) return
    const { clientWidth, clientHeight } = area.current
    void flow.current?.setViewport(getViewportForBounds(getNodesBounds(graph.nodes), clientWidth, clientHeight, 0.01, 1, 0.15))
  }
  const overview = small && (graph?.nodes.length ?? 0) > 100
  const disabled = offline || saving || !graph
  return <div className={css.surface} ref={area}>
    {graph && <ReactFlow<Card> defaultViewport={initial} nodes={overview ? [] : graph.nodes} edges={overview ? [] : graph.edges}
      nodeTypes={nodeTypes} minZoom={0.01} maxZoom={2} onlyRenderVisibleElements nodesConnectable={false}
      deleteKeyCode={null} nodesDraggable={!disabled} onNodesChange={changes} onInit={init} onMove={moved}
      onMoveEnd={stopped} onNodeDragStop={dragStop}>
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
      <input aria-label={t('input')} placeholder={t('input')} disabled={saving} value={draft} onChange={event => { setDraft(event.currentTarget.value) }} />
      <button disabled={disabled || !draft.trim()}>{t('add')}</button>
    </form>
    {offline ? <div className={css.notice} role="alert">{t('offline')} <button onClick={() => { reconnect.current() }}>{t('retry')}</button></div>
      : failed ? <div className={css.notice} role="alert">{t('failed')}</div>
      : !graph || !graph.nodes.length ? <div className={css.notice} role="status">{t(graph ? 'empty' : 'loading')}</div> : null}
  </div>
}
