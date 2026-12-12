import type { z } from 'zod'
import type { KnowledgeGraphQuerySchema, KnowledgeGraphResult, KnowledgeGraphNode, KnowledgeGraphEdge } from '@mina/contracts/modules/knowledge'
type KnowledgeGraphSnapshot = { graphRevision: number; nodes: KnowledgeGraphNode[]; edges: KnowledgeGraphEdge[] }

/** Bounds rendering only; validation always consumes the complete graph. */
export function graphNeighborhood(snapshot: KnowledgeGraphSnapshot, query: z.infer<typeof KnowledgeGraphQuerySchema>): KnowledgeGraphResult {
  const available = new Map(snapshot.nodes.map(node => [node.id, node]))
  const edges = snapshot.edges.filter(edge => !query.types.length || query.types.includes(edge.type)).sort((a, b) => a.id.localeCompare(b.id))
  const adjacent = new Map<string, typeof edges>()
  for (const edge of edges) {
    if (query.direction !== 'incoming' || edge.type === 'conflicts_with') adjacent.set(edge.fromEntityId, [...(adjacent.get(edge.fromEntityId) ?? []), edge])
    if (query.direction !== 'outgoing' || edge.type === 'conflicts_with') adjacent.set(edge.toEntityId, [...(adjacent.get(edge.toEntityId) ?? []), edge])
  }
  const found = new Set(query.rootIds.filter(id => available.has(id))), includedEdges = new Map<string, typeof edges[number]>()
  let frontier = [...found]
  for (let depth = 0; depth < query.depth && frontier.length; depth++) {
    const next = new Set<string>()
    for (const id of frontier) for (const edge of adjacent.get(id) ?? []) {
      includedEdges.set(edge.id, edge)
      const neighbor = edge.fromEntityId === id ? edge.toEntityId : edge.fromEntityId
      if (!found.has(neighbor) && available.has(neighbor)) { found.add(neighbor); next.add(neighbor) }
    }
    frontier = [...next].sort()
  }
  const chosen = new Set([...found].slice(0, query.maxNodes))
  const shown = [...includedEdges.values()].filter(edge => chosen.has(edge.fromEntityId) && chosen.has(edge.toEntityId)).slice(0, query.maxEdges)
  const shownIds = new Set(shown.map(edge => edge.id))
  return { graphRevision: snapshot.graphRevision, nodes: [...chosen].map(id => available.get(id)!), edges: shown,
    hiddenNeighbors: Object.fromEntries([...chosen].map(id => [id, (adjacent.get(id) ?? []).filter(edge => !shownIds.has(edge.id)).length])),
    truncatedNodes: found.size - chosen.size, truncatedEdges: includedEdges.size - shown.length }
}
