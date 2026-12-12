import { describe, expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { continuationRunOrder, continuationsOf } from './continuation'

const group = (id: string): WorkflowCanvasNode => ({ id, type: 'flow_group', position: { x: 0, y: 0 }, data: { nodeType: 'flow_group', title: id, config: {} } }) as WorkflowCanvasNode
const video = (id: string, parentId?: string, continues?: string): WorkflowCanvasNode => ({
  id, type: 'video_generation', position: { x: 0, y: 0 }, ...(parentId ? { parentId } : {}),
  data: { nodeType: 'video_generation', title: id, config: {},
    mediaSlots: continues ? { referenceImages: [{ id: `${id}_tail`, order: 0, required: true, slot: 'referenceImages',
      source: { type: 'node_output', nodeId: continues, resolve: 'current_media', selector: { resourceKind: 'image', role: 'last_frame', index: 0 } } }] } : {} },
}) as WorkflowCanvasNode

describe('continuation run order (docs/design/agent-plaza/38)', () => {
  const nodes = [group('g1'), video('v1', 'g1'), group('g2'), video('v2', 'g2', 'v1'), group('g3'), video('v3', 'g3', 'v2'), video('loose')]

  test('a target holding a continuation is created after the target holding what it continues', () => {
    expect([...continuationRunOrder(nodes, ['g3', 'g1', 'g2', 'loose'])]).toEqual([['g2', 'g1'], ['g3', 'g2']])
    expect([...continuationRunOrder(nodes, ['g3', 'loose'])]).toEqual([])
  })

  test('the continuations of a node follow the chain', () => {
    expect(continuationsOf(nodes, 'v1').map(node => node.id)).toEqual(['v2', 'v3'])
    expect(continuationsOf(nodes, 'v3')).toEqual([])
  })

  test('a cycle starts together', () => {
    expect([...continuationRunOrder([video('a', undefined, 'b'), video('b', undefined, 'a')], ['a', 'b'])]).toEqual([])
  })
})
