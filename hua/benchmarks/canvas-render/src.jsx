import { Overview } from './overview.tsx'
import React, { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { ReactFlow, ReactFlowProvider, useReactFlow } from '@xyflow/react'
import * as Y from 'yjs'
import '@xyflow/react/dist/style.css'

const authoritative = new Y.Doc()
const nodes = authoritative.getMap('nodes')
const frames = authoritative.getMap('nodeFrames')
const edges = authoritative.getMap('edges')
authoritative.transact(() => {
  for (let index = 0; index < 1000; index += 1) {
    const id = String(index)
    const node = new Y.Map()
    node.set('id', id)
    node.set('type', 'text')
    node.set('title', 'Text ' + index)
    node.set('prompt', new Y.Text('A synthetic canvas node for browser rendering measurements.'))
    nodes.set(id, node)
    frames.set(id, { x: (index % 40) * 230, y: Math.floor(index / 40) * 110 })
    if (index > 0) edges.set('e' + index, { id: 'e' + index, source: String(index - 1), target: id })
  }
})
const update = Y.encodeStateAsUpdate(authoritative)
authoritative.destroy()
const mirror = new Y.Doc()
const dense = new URLSearchParams(location.search).has('dense')
window.bench = { bytes: update.byteLength, ready: false }

window.startCanvas = () => {
  window.bench.started = performance.now()
  Y.applyUpdate(mirror, update)
  const nodeFrames = mirror.getMap('nodeFrames')
  const renderedNodes = Array.from(mirror.getMap('nodes'), ([id, node]) => ({
    id,
    position: nodeFrames.get(id),
    width: 150,
    height: 40,
    data: { label: node.get('title') },
  }))
  const renderedEdges = Array.from(mirror.getMap('edges').values())
  createRoot(document.getElementById('root')).render(
    <ReactFlowProvider>
      <Canvas nodes={renderedNodes} edges={renderedEdges} />
    </ReactFlowProvider>,
  )
}

function recordInitialDisplay() {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      window.bench.openMs = performance.now() - window.bench.started
      window.bench.ready = true
    })
  })
}

function Canvas({ nodes, edges }) {
  const flow = useReactFlow()
  const overview = dense && !new URLSearchParams(location.search).has('baseline')
  useEffect(() => { window.flow = flow }, [flow])
  return (
    <div style={{ width: '100vw', height: '100vh' }}>
      <ReactFlow
        nodes={overview ? [] : nodes}
        edges={overview ? [] : edges}
        defaultViewport={{ x: 20, y: 20, zoom: dense ? 0.15 : 1 }}
        minZoom={0.1}
        maxZoom={2}
        onlyRenderVisibleElements
        onInit={recordInitialDisplay}
      >
        {overview && <Overview nodes={nodes} edges={edges} />}
      </ReactFlow>
    </div>
  )
}
