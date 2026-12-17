import { describe, expect, it } from 'vitest'
import { flowPerformanceScore, getFlowPerformancePolicy } from '../src/client/flow-performance-policy.ts'

function createM2Fixture(nodeCount: number) {
  const nodes: { data: { nodeType: string } }[] = []
  const edges: { id: string }[] = []
  for (let i = 0; i < nodeCount; i++) {
    const mod = i % 10
    const nodeType = mod === 0
      ? 'flow_group'
      : mod === 1
        ? 'node_group'
        : mod < 5
          ? 'video_generation'
          : mod < 7
            ? 'image_generation'
            : 'text'
    nodes.push({ data: { nodeType } })
    if (i > 0) edges.push({ id: `e-${i}` })
  }
  return { nodes, edges }
}

describe('flow-performance-policy (ported from mina)', () => {
  it('enables viewport culling as graph and media-node cost grows', () => {
    const small = createM2Fixture(20)
    const medium = createM2Fixture(100)
    const large = createM2Fixture(1000)

    expect(getFlowPerformancePolicy(small).onlyRenderVisibleElements).toBe(false)
    expect(getFlowPerformancePolicy(medium).onlyRenderVisibleElements).toBe(true)
    expect(getFlowPerformancePolicy(large).onlyRenderVisibleElements).toBe(true)
    expect(flowPerformanceScore(medium)).toBeGreaterThan(flowPerformanceScore(small))
    expect(flowPerformanceScore(large)).toBeGreaterThan(flowPerformanceScore(medium))
  })

  it('weights media generation nodes higher than plain nodes in explicit count mode', () => {
    const plainScore = flowPerformanceScore({ nodeCount: 100, edgeCount: 100, mediaNodeCount: 0 })
    const mediaScore = flowPerformanceScore({ nodeCount: 100, edgeCount: 100, mediaNodeCount: 60 })
    expect(plainScore).toBe(200)
    expect(mediaScore).toBe(380)
    expect(getFlowPerformancePolicy({ nodeCount: 100, edgeCount: 100, mediaNodeCount: 0 }).onlyRenderVisibleElements).toBe(false)
    expect(getFlowPerformancePolicy({ nodeCount: 100, edgeCount: 100, mediaNodeCount: 60 }).onlyRenderVisibleElements).toBe(true)
  })
})
