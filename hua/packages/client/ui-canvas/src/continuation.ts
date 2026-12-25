/**
 * Pure continuation and downstream traversal logic for canvas video/image flows.
 * Ported from mina `apps/web/src/features/workflow-canvas/domain/continuation.ts`
 * and adapted to Hua's `CanvasNode` / `CanvasEdge` contracts.
 */

import type { CanvasEdge, CanvasNode, NodeMediaView } from '@hua/contracts'
import type { EdgeId, MediaObjectId, NodeId } from '@hua/ids'

/** Preview metadata resolved for a video_generation node with an incoming continuation edge. */
export interface ContinuationPreviewInfo {
  readonly edgeId: EdgeId
  readonly sourceNodeId: NodeId
  readonly sourceTitle: string
  readonly mediaId?: MediaObjectId
}

/** Topological downstream execution plan starting from a runnable node. */
export interface DownstreamRunnablePlan {
  readonly order: readonly NodeId[]
  readonly predecessors: ReadonlyMap<NodeId, readonly NodeId[]>
  readonly hasCycle: boolean
}

function resolveEffectiveOutputMediaId(mediaView: NodeMediaView): MediaObjectId | undefined {
  const { selected, versions } = mediaView
  if (selected) {
    return versions.find(item => item.taskId === selected.taskId)?.mediaIds[selected.index]
  }
  return versions.at(-1)?.mediaIds[0]
}

/** Return true when a canvas node type can be executed by Host `ctx.flows.run`. */
export function isRunnableCanvasNodeType(nodeType: CanvasNode['data']['nodeType'] | undefined): boolean {
  return nodeType === 'image_generation' || nodeType === 'video_generation'
}

/**
 * Resolve the upstream video node ID connected via an incoming `continuation` edge.
 * Adapted from mina's `continuationSourceOf` to Hua's explicit `CanvasEdge.kind === 'continuation'`.
 * @param node - Target canvas node to inspect.
 * @param edges - Canvas edges to search for an incoming continuation link.
 * @returns Upstream video node ID, or undefined when the node is not a continuation target.
 */
export function continuationSourceOf(
  node: CanvasNode | undefined,
  edges: readonly CanvasEdge[],
): NodeId | undefined {
  if (node?.data.nodeType !== 'video_generation') return undefined
  const edge = edges.find(item => item.kind === 'continuation' && item.target === node.id)
  return edge?.source
}

/**
 * Return the video nodes that continue `nodeId`, then those that continue them, in chain order.
 * Ported from mina's `continuationsOf` with cycle protection.
 * @param nodes - All canvas nodes.
 * @param edges - All canvas edges.
 * @param nodeId - Starting video node ID.
 * @returns Downstream continuation video nodes in breadth-first chain order.
 */
export function continuationsOf(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  nodeId: NodeId,
): CanvasNode[] {
  const chain: CanvasNode[] = []
  const seen = new Set<NodeId>([nodeId])
  for (let frontier: NodeId[] = [nodeId]; frontier.length;) {
    const next = nodes.filter(node => {
      if (seen.has(node.id)) return false
      const source = continuationSourceOf(node, edges)
      return source !== undefined && frontier.includes(source)
    })
    for (const node of next) {
      seen.add(node.id)
      chain.push(node)
    }
    frontier = next.map(node => node.id)
  }
  return chain
}

function within(nodeId: NodeId, ancestorId: NodeId, nodeMap: ReadonlyMap<NodeId, CanvasNode>): boolean {
  const seen = new Set<NodeId>()
  for (
    let current = nodeMap.get(nodeId);
    current && !seen.has(current.id);
    current = current.frame.parentId ? nodeMap.get(current.frame.parentId) : undefined
  ) {
    if (current.id === ancestorId) return true
    seen.add(current.id)
  }
  return false
}

/**
 * Compute continuation ordering between run targets (nodes or groups) created together.
 * Ported from mina's `continuationRunOrder`: each target holding a continuation depends on
 * the target holding its continuation source; cyclic dependencies are dropped.
 * @param nodes - All canvas nodes.
 * @param edges - All canvas edges.
 * @param targets - Target node or group IDs.
 * @returns Map from dependent target ID to its prerequisite target ID.
 */
export function continuationRunOrder(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  targets: readonly NodeId[],
): Map<NodeId, NodeId> {
  const nodeMap = new Map(nodes.map(node => [node.id, node]))
  const targetOf = (nodeId: NodeId): NodeId | undefined => (
    targets.find(target => within(nodeId, target, nodeMap))
  )
  const after = new Map<NodeId, NodeId>()
  for (const node of nodes) {
    const source = continuationSourceOf(node, edges)
    const target = targetOf(node.id)
    const sourceTarget = source ? targetOf(source) : undefined
    if (target && sourceTarget && sourceTarget !== target && !after.has(target)) {
      after.set(target, sourceTarget)
    }
  }
  const inCycle = new Set<NodeId>()
  for (const start of after.keys()) {
    const path: NodeId[] = []
    for (let current: NodeId | undefined = start; current; current = after.get(current)) {
      const at = path.indexOf(current)
      if (at >= 0) {
        for (const target of path.slice(at)) inCycle.add(target)
        break
      }
      path.push(current)
    }
  }
  for (const target of inCycle) after.delete(target)
  return after
}

/**
 * Resolve tail-frame continuation preview metadata for a `video_generation` node.
 * Reads the upstream node's effective output media ID (pinned selection or latest version).
 * @param node - Target video node to inspect.
 * @param getNode - Lookup returning the latest CanvasNode by ID.
 * @param edges - Canvas edges for resolving incoming continuation links.
 * @returns Continuation preview metadata, or undefined when the node has no continuation edge.
 */
export function resolveContinuationPreview(
  node: CanvasNode | undefined,
  getNode: (id: NodeId) => CanvasNode | undefined,
  edges: readonly CanvasEdge[],
): ContinuationPreviewInfo | undefined {
  if (node?.data.nodeType !== 'video_generation') return undefined
  const edge = edges.find(item => item.kind === 'continuation' && item.target === node.id)
  if (!edge) return undefined
  const sourceNode = getNode(edge.source)
  const rawTitle = sourceNode?.data.title?.trim()
  const sourceTitle = rawTitle && rawTitle.length > 0 ? rawTitle : edge.source
  const mediaId = sourceNode && sourceNode.data.nodeType === 'video_generation'
    ? resolveEffectiveOutputMediaId(sourceNode.data.mediaView)
    : undefined
  return {
    edgeId: edge.id,
    sourceNodeId: edge.source,
    sourceTitle,
    ...(mediaId !== undefined ? { mediaId } : {}),
  }
}

/**
 * Find where a continuation chain has to start so that every shot has a video to open on.
 * @param nodeId - continuing video node.
 * @param getNode - Lookup returning the latest CanvasNode by ID.
 * @param edges - Canvas edges.
 * @returns The first upstream node without a video, or undefined when the direct source has one.
 */
export function missingContinuationStart(
  nodeId: NodeId,
  getNode: (id: NodeId) => CanvasNode | undefined,
  edges: readonly CanvasEdge[],
): NodeId | undefined {
  const seen = new Set<NodeId>([nodeId])
  let start: NodeId | undefined
  for (let source = continuationSourceOf(getNode(nodeId), edges); source && !seen.has(source);) {
    seen.add(source)
    const node = getNode(source)
    if (node?.data.nodeType !== 'video_generation' || resolveEffectiveOutputMediaId(node.data.mediaView)) break
    start = source
    source = continuationSourceOf(node, edges)
  }
  return start
}

/**
 * Return true when a runnable node has at least one direct downstream runnable node
 * reachable through a `media` or `continuation` edge.
 * @param nodeId - Starting node ID.
 * @param getNode - Lookup returning the latest CanvasNode by ID.
 * @param edges - Canvas edges.
 * @returns True when running downstream from this node affects additional runnable nodes.
 */
export function hasDownstreamRunnableNodes(
  nodeId: NodeId,
  getNode: (id: NodeId) => CanvasNode | undefined,
  edges: readonly CanvasEdge[],
): boolean {
  for (const edge of edges) {
    if (edge.source !== nodeId || edge.kind === 'reference') continue
    if (edge.target === nodeId) continue
    const target = getNode(edge.target)
    if (isRunnableCanvasNodeType(target?.data.nodeType)) return true
  }
  return false
}

/**
 * Collect the reachable downstream runnable subgraph starting at `startNodeId` (inclusive),
 * following `media` and `continuation` edges in topological order.
 * @param startNodeId - Entry node ID for downstream rerun.
 * @param nodes - All canvas nodes.
 * @param edges - All canvas edges.
 * @returns Topological order of runnable node IDs and whether a cycle was encountered.
 */
export function collectDownstreamRunnablePlan(
  startNodeId: NodeId,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): DownstreamRunnablePlan {
  const nodeMap = new Map(nodes.map(node => [node.id, node]))
  const startNode = nodeMap.get(startNodeId)
  if (!startNode || !isRunnableCanvasNodeType(startNode.data.nodeType)) {
    return { order: [], predecessors: new Map(), hasCycle: false }
  }

  const adjacency = new Map<NodeId, Set<NodeId>>()
  for (const edge of edges) {
    if (edge.kind === 'reference') continue
    const sourceNode = nodeMap.get(edge.source)
    const targetNode = nodeMap.get(edge.target)
    if (!sourceNode || !targetNode) continue
    if (!isRunnableCanvasNodeType(sourceNode.data.nodeType) || !isRunnableCanvasNodeType(targetNode.data.nodeType)) {
      continue
    }
    let next = adjacency.get(edge.source)
    if (!next) {
      next = new Set()
      adjacency.set(edge.source, next)
    }
    next.add(edge.target)
  }

  const reachable = new Set<NodeId>([startNodeId])
  const queue: NodeId[] = [startNodeId]
  while (queue.length > 0) {
    const current = queue.shift()
    if (!current) continue
    for (const target of adjacency.get(current) ?? []) {
      if (reachable.has(target)) continue
      reachable.add(target)
      queue.push(target)
    }
  }

  const inDegree = new Map<NodeId, number>()
  const predecessors = new Map<NodeId, NodeId[]>()
  for (const id of reachable) {
    inDegree.set(id, 0)
    predecessors.set(id, [])
  }
  for (const source of reachable) {
    for (const target of adjacency.get(source) ?? []) {
      if (!reachable.has(target)) continue
      inDegree.set(target, (inDegree.get(target) ?? 0) + 1)
      predecessors.get(target)?.push(source)
    }
  }

  const ready: NodeId[] = []
  for (const [id, degree] of inDegree) {
    if (degree === 0) ready.push(id)
  }
  const order: NodeId[] = []
  while (ready.length > 0) {
    const current = ready.shift()
    if (!current) continue
    order.push(current)
    for (const target of adjacency.get(current) ?? []) {
      if (!reachable.has(target)) continue
      const nextDegree = (inDegree.get(target) ?? 0) - 1
      inDegree.set(target, nextDegree)
      if (nextDegree === 0) ready.push(target)
    }
  }

  return {
    order,
    predecessors,
    hasCycle: order.length !== reachable.size,
  }
}

/**
 * Keep only the part of a downstream plan needed to produce one node.
 * @param plan - plan starting at the upstream node.
 * @param until - node to finish at.
 * @returns the nodes leading to `until`, inclusive, or an empty plan when it is not reachable.
 */
export function limitDownstreamPlan(plan: DownstreamRunnablePlan, until: NodeId): DownstreamRunnablePlan {
  const needed = new Set<NodeId>()
  const queue = plan.order.includes(until) ? [until] : []
  for (let current = queue.pop(); current; current = queue.pop()) {
    if (needed.has(current)) continue
    needed.add(current)
    queue.push(...(plan.predecessors.get(current) ?? []))
  }
  return { ...plan, order: plan.order.filter(id => needed.has(id)) }
}
