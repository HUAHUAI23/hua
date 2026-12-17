/**
 * Pure graph-cost scoring and viewport culling policy for `@hua/ui-canvas`.
 * Ported from `reference/mina/apps/web/src/features/workflow-canvas/render/flow-performance-policy.ts`.
 */

/** Explicit graph counts used to compute canvas rendering cost. */
export interface FlowPerformancePolicyInput {
  readonly edgeCount: number
  readonly mediaNodeCount: number
  readonly nodeCount: number
}

/** Graph-shaped input accepted when callers already hold projected node and edge arrays. */
export interface GraphFlowPerformancePolicyInput {
  readonly edges: readonly unknown[]
  readonly nodes: readonly { readonly data?: { readonly nodeType?: unknown } }[]
}

/** React Flow viewport culling policy derived from graph rendering cost. */
export interface FlowPerformancePolicy {
  readonly onlyRenderVisibleElements: boolean
}

const MEDIA_NODE_WEIGHT = 3
const EDGE_WEIGHT = 1
const NODE_WEIGHT = 1
const VISIBLE_RENDERING_SCORE_THRESHOLD = 320

function normalizePolicyInput(
  input: FlowPerformancePolicyInput | GraphFlowPerformancePolicyInput,
): FlowPerformancePolicyInput {
  if ('nodeCount' in input) return input
  let mediaNodeCount = 0
  for (const node of input.nodes) {
    const type = node.data?.nodeType
    if (type === 'image_generation' || type === 'video_generation') {
      mediaNodeCount += 1
    }
  }
  return {
    edgeCount: input.edges.length,
    mediaNodeCount,
    nodeCount: input.nodes.length,
  }
}

/**
 * Compute a weighted rendering cost score across nodes, edges, and media generation nodes.
 * @param input - explicit graph counts or projected node/edge arrays.
 * @returns Non-negative weighted graph rendering score.
 */
export function flowPerformanceScore(
  input: FlowPerformancePolicyInput | GraphFlowPerformancePolicyInput,
): number {
  const { edgeCount, mediaNodeCount, nodeCount } = normalizePolicyInput(input)
  return nodeCount * NODE_WEIGHT + edgeCount * EDGE_WEIGHT + mediaNodeCount * MEDIA_NODE_WEIGHT
}

/**
 * Derive React Flow culling flags for the current canvas graph size and media density.
 * @param input - explicit graph counts or projected node/edge arrays.
 * @returns Policy indicating whether viewport culling should be enabled.
 */
export function getFlowPerformancePolicy(
  input: FlowPerformancePolicyInput | GraphFlowPerformancePolicyInput,
): FlowPerformancePolicy {
  return {
    onlyRenderVisibleElements: flowPerformanceScore(input) >= VISIBLE_RENDERING_SCORE_THRESHOLD,
  }
}
