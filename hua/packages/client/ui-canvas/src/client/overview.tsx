import { useLayoutEffect, useRef } from 'react'
import { useStoreApi, type Node, type Edge } from '@xyflow/react'

/** Small-scale graph view. The full graph stays in the caller's mirror. */
export function Overview({ nodes, edges }: { nodes: readonly Node[]; edges: readonly Edge[] }) {
  const surface = useRef<HTMLCanvasElement>(null)
  const store = useStoreApi()
  useLayoutEffect(() => {
    const canvas = surface.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const visibleNodes = nodes.filter(node => !node.hidden)
    const byId = new Map(visibleNodes.map(node => [node.id, node]))
    const links = new Path2D()
    let count = 0
    for (const edge of edges) {
      if (edge.hidden) continue
      const a = byId.get(edge.source)
      const b = byId.get(edge.target)
      if (!a || !b) continue
      links.moveTo(a.position.x + (a.width ?? 0), a.position.y + (a.height ?? 0) / 2)
      links.lineTo(b.position.x, b.position.y + (b.height ?? 0) / 2)
      count++
    }
    function draw() {
      if (!canvas || !ctx) return
      const { transform: [x, y, zoom], width, height } = store.getState()
      if (!width || !height) return
      const ratio = window.devicePixelRatio
      const w = Math.round(width * ratio)
      const h = Math.round(height * ratio)
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      ctx.resetTransform()
      ctx.clearRect(0, 0, w, h)
      ctx.setTransform(zoom * ratio, 0, 0, zoom * ratio, x * ratio, y * ratio)
      ctx.strokeStyle = '#8b97ad'
      ctx.lineWidth = 1 / zoom
      ctx.stroke(links)
      ctx.fillStyle = '#6686bd'
      for (const node of visibleNodes) {
        ctx.fillRect(node.position.x, node.position.y, node.width ?? 0, node.height ?? 0)
      }
      canvas.dataset.nodes = String(visibleNodes.length)
      canvas.dataset.edges = String(count)
    }
    draw()
    return store.subscribe((state, previous) => {
      if (state.transform !== previous.transform || state.width !== previous.width || state.height !== previous.height) draw()
    })
  }, [store, nodes, edges])
  return <canvas ref={surface} aria-hidden style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
}
