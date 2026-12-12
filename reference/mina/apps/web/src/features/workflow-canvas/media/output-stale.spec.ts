import { expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { isOutputStale, nodeInputDigest } from './output-stale'

const image = (id: string, prompt: string, upstreamId?: string): WorkflowCanvasNode => ({
  id,
  type: 'image_generation',
  position: { x: 0, y: 0 },
  data: {
    nodeType: 'image_generation',
    title: id,
    config: { task: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt, params: {} } },
    mediaSlots: upstreamId ? { inputImages: [{ id: `${id}_input`, slot: 'inputImages', order: 0, required: true,
      source: { type: 'node_output', nodeId: upstreamId, resolve: 'current_media' } }] } : {},
  },
})

const lookup = (nodes: WorkflowCanvasNode[]) => (id: string) => nodes.find((node) => node.id === id)

test('the displayed output is stale once the node inputs differ from what its run recorded', () => {
  const node = image('a', 'First prompt')
  const ranWith = nodeInputDigest(node)
  const runtime = { a: { latestTaskId: 'task_1', inputDigests: { task_1: ranWith } } }
  expect(isOutputStale(node, lookup([node]), runtime)).toBe(false)
  const edited = image('a', 'Edited prompt')
  expect(isOutputStale(edited, lookup([edited]), runtime)).toBe(true)
  // Regenerating records the edited inputs, which clears it with nothing to write back.
  expect(isOutputStale(edited, lookup([edited]), { a: { latestTaskId: 'task_2', inputDigests: { task_1: ranWith, task_2: nodeInputDigest(edited) } } })).toBe(false)
})

test('a pinned output is judged by the task it shows, and unknown digests never read as stale', () => {
  const node = image('a', 'Current prompt')
  if (node.data.nodeType !== 'image_generation') throw new Error('fixture')
  node.data.mediaView = { taskId: 'task_old' }
  const runtime = { a: { latestTaskId: 'task_new', inputDigests: { task_old: 'earlier-inputs', task_new: nodeInputDigest(node) } } }
  expect(isOutputStale(node, lookup([node]), runtime)).toBe(true)
  expect(isOutputStale(node, lookup([node]), { a: { latestTaskId: 'task_new' } })).toBe(false)
  expect(isOutputStale(image('b', 'Never run'), lookup([]), {})).toBe(false)
})

test('an output built on an out-of-date upstream output is out of date too', () => {
  const upstream = image('up', 'Upstream prompt')
  const downstream = image('down', 'Downstream prompt', 'up')
  const nodes = [upstream, downstream]
  const runtime = {
    up: { latestTaskId: 'task_up', inputDigests: { task_up: 'earlier-inputs' } },
    down: { latestTaskId: 'task_down', inputDigests: { task_down: nodeInputDigest(downstream) } },
  }
  expect(isOutputStale(downstream, lookup(nodes), runtime)).toBe(true)
  expect(isOutputStale(downstream, lookup(nodes), { ...runtime, up: { latestTaskId: 'task_up', inputDigests: { task_up: nodeInputDigest(upstream) } } })).toBe(false)
})
