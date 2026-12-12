import { expect, test } from 'bun:test'

import { createCanvasPerformanceFixture } from '../utils/performance-fixture'
import { FlowProjectionCache } from './flow-projection-cache'

test('flow projection cache reuses unchanged projections', () => {
  const fixture = createCanvasPerformanceFixture(20)
  const cache = new FlowProjectionCache()
  const first = cache.projectGraph(fixture)
  const second = cache.projectGraph(fixture)

  expect(second.nodes).toBe(first.nodes)
  expect(second.edges).toBe(first.edges)

  const nextNodes = fixture.nodes.map((node, index) =>
    index === 0
      ? {
          ...node,
          data: { ...node.data, title: 'Changed title' },
        }
      : node,
  )
  const third = cache.projectGraph({ edges: fixture.edges, nodes: nextNodes })

  expect(third.nodes).not.toBe(first.nodes)
  expect(third.nodes[1]).toBe(first.nodes[1])
  expect(third.edges).toBe(first.edges)
})

test('flow projection places every parent before its descendants', () => {
  const cache = new FlowProjectionCache()
  const root = {
    data: { config: {}, nodeType: 'node_group' as const, title: 'Root' },
    id: 'root',
    position: { x: 0, y: 0 },
    type: 'node_group' as const,
  }
  const child = {
    data: { config: {}, nodeType: 'flow_group' as const, title: 'Child' },
    id: 'child',
    parentId: 'root',
    extent: 'parent' as const,
    position: { x: 16, y: 16 },
    type: 'flow_group' as const,
  }
  const leaf = {
    data: { config: { text: 'Leaf' }, nodeType: 'text' as const, title: 'Leaf' },
    id: 'leaf',
    parentId: 'child',
    extent: 'parent' as const,
    position: { x: 16, y: 16 },
    type: 'text' as const,
  }
  const projected = cache.projectGraph({ edges: [], nodes: [leaf, child, root] })
  expect(projected.nodes.map((node) => node.id)).toEqual(['root', 'child', 'leaf'])
})
