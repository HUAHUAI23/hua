import { describe, expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import type { MediaObjectService } from '../../media/media-object.service'
import type { TasksService } from '../../tasks/tasks.service'
import { WorkflowMediaResolver } from './workflow-media-resolver'

const derived = {
  id: 'homewear', type: 'image_generation', position: { x: 0, y: 0 },
  data: { nodeType: 'image_generation', title: '居家服', config: { task: { kind: 'image_generation', provider: 'p', model: 'm', prompt: 'x', params: {} } },
    mediaSlots: { inputImages: [{ id: 'slot_1', slot: 'inputImages', order: 0, required: true, source: { type: 'node_output', nodeId: 'base', resolve: 'current_media' } }] } },
} as unknown as WorkflowCanvasNode
const base = { id: 'base', type: 'image_generation', position: { x: 0, y: 0 }, data: { nodeType: 'image_generation', title: '外出服', config: {} } } as unknown as WorkflowCanvasNode
const output = { resources: [{ id: 'task_base:image:0', kind: 'image', role: 'generated_image', index: 0, url: 'https://cdn.example/base.png', mediaObjectId: 'media_base' }] }

const resolve = (state: unknown) => new WorkflowMediaResolver({} as MediaObjectService, { getTaskOutputForAccount: async () => undefined } as unknown as TasksService)
  .resolveNodeMedia({ edges: [], node: derived, run: { accountId: 'acct', id: 'run_1', runMode: 'flow_group', workflowId: 'wf' },
    getSourceNode: async () => base, getSourceNodeState: async () => state as never })

describe('current media of a source in the same run', () => {
  test('a source that produced its output in this run is read from the run, though the canvas pin predates it', async () => {
    const [resolved] = await resolve({ status: 'succeeded', output, taskId: 'task_base' })
    expect(resolved?.input).toMatchObject({ kind: 'image', url: 'https://cdn.example/base.png', mediaObjectId: 'media_base',
      source: { type: 'workflow_run_output', workflowRunId: 'run_1', nodeId: 'base', taskId: 'task_base' } })
  })

  test('without output in this run the pinned current media is still required', async () => {
    await expect(resolve(undefined)).rejects.toThrow('Source node has no current MediaView output.')
    await expect(resolve({ status: 'running' })).rejects.toThrow('Source node has no current MediaView output.')
  })
})
