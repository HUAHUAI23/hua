import { expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { materializeEffectiveMediaViews } from './materialize-effective-media-views'

const imageNode = (id: string, mediaView?: { taskId?: string; outputIndex?: number }): WorkflowCanvasNode => ({
  id,
  type: 'image_generation',
  position: { x: 0, y: 0 },
  data: {
    nodeType: 'image_generation',
    title: id,
    config: {},
    ...(mediaView ? { mediaView } : {}),
  },
})

test('materializes latest task ids only for unpinned media nodes', () => {
  const unpinned = imageNode('latest')
  const pinned = imageNode('pinned', { taskId: 'task_pinned', outputIndex: 1 })
  const partial = imageNode('partial', { outputIndex: 2 })
  const nodes = [unpinned, pinned, partial]

  const materialized = materializeEffectiveMediaViews(nodes, [
    {
      nodeId: 'latest',
      latestTaskId: 'task_latest',
      latestTaskCreatedAt: '2026-05-30T00:00:00.000Z',
      status: 'succeeded',
      statusUpdatedAt: '2026-05-30T00:00:01.000Z',
    },
    {
      nodeId: 'pinned',
      latestTaskId: 'task_newer',
      latestTaskCreatedAt: '2026-05-31T00:00:00.000Z',
      status: 'succeeded',
      statusUpdatedAt: '2026-05-31T00:00:01.000Z',
    },
    {
      nodeId: 'partial',
      latestTaskId: 'task_partial_latest',
      latestTaskCreatedAt: '2026-05-31T01:00:00.000Z',
      status: 'succeeded',
      statusUpdatedAt: '2026-05-31T01:00:01.000Z',
    },
  ])

  expect(materialized[0]?.data.nodeType === 'image_generation' ? materialized[0].data.mediaView?.taskId : undefined).toBe('task_latest')
  expect(materialized[1]?.data.nodeType === 'image_generation' ? materialized[1].data.mediaView?.taskId : undefined).toBe('task_pinned')
  expect(materialized[2]?.data.nodeType === 'image_generation' ? materialized[2].data.mediaView?.taskId : undefined).toBe('task_partial_latest')
  expect(unpinned.data.nodeType === 'image_generation' ? unpinned.data.mediaView?.taskId : undefined).toBeUndefined()
  expect(partial.data.nodeType === 'image_generation' ? partial.data.mediaView?.taskId : undefined).toBeUndefined()
})

test('an unpinned node whose latest task failed or is still running reads as its latest success (design 37)', () => {
  const at = '2026-12-07T00:00:00.000Z'
  const row = (nodeId: string, status: 'failed' | 'running' | 'succeeded', latestSucceededTaskId?: string) => ({
    nodeId, latestTaskId: `${nodeId}_latest`, latestTaskCreatedAt: at, status, statusUpdatedAt: at, ...(latestSucceededTaskId ? { latestSucceededTaskId } : {}) })
  const [failed, running, never, pinned] = materializeEffectiveMediaViews(
    [imageNode('failed'), imageNode('running'), imageNode('never'), imageNode('pinned', { taskId: 'pinned_choice' })],
    [row('failed', 'failed', 'failed_ok'), row('running', 'running', 'running_ok'), row('never', 'failed'), row('pinned', 'failed', 'pinned_ok')])
  const taskOf = (node: WorkflowCanvasNode | undefined) => node?.data.nodeType === 'image_generation' ? node.data.mediaView?.taskId : undefined
  expect(taskOf(failed)).toBe('failed_ok')
  expect(taskOf(running)).toBe('running_ok')
  // Nothing ever succeeded: the run reads the latest task and reports that it has no output.
  expect(taskOf(never)).toBe('never_latest')
  // A version the person chose stays chosen.
  expect(taskOf(pinned)).toBe('pinned_choice')
})

test('leaves an unpinned node read when used unpinned, and keeps a pin on it', () => {
  const nodes = [imageNode('source'), imageNode('pinned_source', { taskId: 'task_chosen' })]
  const rows = ['source', 'pinned_source'].map(nodeId => ({ nodeId, latestTaskId: `task_${nodeId}`, latestTaskCreatedAt: '2026-12-07T00:00:00.000Z', status: 'succeeded' as const, statusUpdatedAt: '2026-12-07T00:00:01.000Z' }))
  const [source, pinned] = materializeEffectiveMediaViews(nodes, rows, new Set(['source', 'pinned_source']))
  expect(source?.data).not.toHaveProperty('mediaView')
  expect(pinned?.data).toMatchObject({ mediaView: { taskId: 'task_chosen' } })
})
