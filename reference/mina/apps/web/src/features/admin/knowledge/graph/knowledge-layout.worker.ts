import ELK from 'elkjs/lib/elk-api.js'
import elkWorkerUrl from 'elkjs/lib/elk-worker.min.js?url'
import type { KnowledgeLayoutRequest, KnowledgeLayoutResponse } from './knowledge-layout.types'

// Use ELK's explicit worker entry. Its bundled fallback detects WorkerGlobalScope
// and cannot construct its in-process worker when imported inside this worker.
const elk = new ELK({ workerUrl: elkWorkerUrl, algorithms: ['layered'] })
self.onmessage = async (event: MessageEvent<KnowledgeLayoutRequest>) => {
  const { requestId, nodes, edges, fixed } = event.data
  try {
    // Layout the movable partition beside the pinned partition. ELK never
    // receives fixed nodes, so it cannot silently relocate an administrator pin.
    const moving = nodes.filter(node => !fixed[node.id]), ids = new Set(moving.map(node => node.id))
    const result = await elk.layout({ id: 'knowledge', layoutOptions: { 'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.spacing.nodeNode': '40', 'elk.layered.spacing.nodeNodeBetweenLayers': '160' }, children: moving,
      edges: edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)).map(edge => ({ id: edge.id, sources: [edge.source], targets: [edge.target] })) })
    const offset = Object.keys(fixed).length ? Math.max(...nodes.filter(node => fixed[node.id]).map(node => fixed[node.id]!.x + node.width)) + 160 : 0
    const positions = { ...fixed, ...Object.fromEntries((result.children ?? []).map(node => [node.id, { x: (node.x ?? 0) + offset, y: node.y ?? 0 }])) }
    self.postMessage({ requestId, positions } satisfies KnowledgeLayoutResponse)
  } catch (error) { self.postMessage({ requestId, error: error instanceof Error ? error.message : 'Layout failed' } satisfies KnowledgeLayoutResponse) }
}
