/** 验证节点表单上下文仅使用可信任务结果，并复用视频派生帧。 */
import { describe, expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'
import type { Task } from '@mina/contracts/modules/tasks'

import { WorkflowNodeFormContextResolver } from './node-form-context-resolver'

const task = (id: string): Task => ({
  accountId: 'account_1',
  completedAt: '2026-09-01T12:00:10.000Z',
  config: {
    kind: 'video_generation',
    media: { inputImages: [], referenceAudios: [], referenceImages: [], referenceVideos: [] },
    model: 'dev-video',
    params: { durationSeconds: 5 },
    prompt: `prompt for ${id}`,
    provider: 'dev',
  },
  cost: {
    estimatedCost: 1,
    usage: { amount: 5, metric: 'duration_second' },
  },
  createdAt: '2026-09-01T12:00:00.000Z',
  id,
  kind: 'video_generation',
  mode: 'async',
  model: 'dev-video',
  output: {
    resources: [
      { id: `${id}:video`, index: 0, kind: 'video', mediaObjectId: `${id}:video-media`, role: 'generated_video', url: `mina://media/${id}:video-media` },
      { id: `${id}:first`, index: 1, kind: 'image', mediaObjectId: `${id}:first-media`, metadata: { sourceFirstFrameVideoResourceId: `${id}:video` }, role: 'first_frame', url: `mina://media/${id}:first-media` },
      { id: `${id}:last`, index: 2, kind: 'image', mediaObjectId: `${id}:last-media`, metadata: { sourceLastFrameVideoResourceId: `${id}:video` }, role: 'last_frame', url: `mina://media/${id}:last-media` },
      { id: `${id}:cover`, index: 3, kind: 'image', mediaObjectId: `${id}:cover-media`, metadata: { sourceVideoResourceId: `${id}:video` }, role: 'video_cover', url: `mina://media/${id}:cover-media` },
    ],
    variables: {},
  },
  provider: 'dev',
  status: 'succeeded',
  updatedAt: '2026-09-01T12:00:10.000Z',
} as Task)

const videoNode = (id: string, taskId: string): WorkflowCanvasNode => ({
  data: {
    config: {
      task: {
        kind: 'video_generation',
        model: 'dev-video',
        params: { durationSeconds: 5 },
        prompt: 'current prompt',
        provider: 'dev',
      },
    },
    mediaSlots: {},
    mediaView: { taskId },
    nodeType: 'video_generation',
    title: id,
  },
  id,
  position: { x: 0, y: 0 },
  type: 'video_generation',
})

describe('WorkflowNodeFormContextResolver', () => {
  test('hydrates current output and upstream video with existing task frames', async () => {
    const tasks = new Map([
      ['task_current', task('task_current')],
      ['task_upstream', task('task_upstream')],
    ])
    const nodes = [videoNode('node_current', 'task_current'), videoNode('node_upstream', 'task_upstream')]
    const resolver = new WorkflowNodeFormContextResolver(
      { snapshotNodes: async () => nodes },
      {
        findTaskRuntimeLink: async (taskId) => ({
          accountId: 'account_1',
          nodeId: taskId === 'task_current' ? 'node_current' : 'node_upstream',
          taskId,
          workflowId: 'workflow_1',
          workflowRunId: `run_${taskId}`,
          workflowVersion: 1,
        }),
        listNodeTaskLinks: async () => ({ items: [] }),
      },
      { getTaskForAccount: async (_accountId, taskId) => tasks.get(taskId) as Task },
      {
        getReadyMediaObject: async (_accountId, mediaObjectId) => ({
          accountId: 'account_1',
          bucket: 'test',
          byteSize: 1_024,
          createdAt: '2026-09-01T12:00:00.000Z',
          id: mediaObjectId,
          kind: 'image',
          mimeType: 'image/jpeg',
          origin: 'system_generated',
          purpose: 'preview',
          retention: 'task_scoped',
          status: 'ready',
          storageKey: mediaObjectId,
          updatedAt: '2026-09-01T12:00:00.000Z',
          url: `mina://media/${mediaObjectId}`,
        }),
      },
    )
    const snapshot: NodeFormSnapshot = {
      baseHash: 'nfs_00000001',
      kind: 'video_generation',
      mediaSlots: [{
        order: 0,
        slot: 'referenceVideos',
        slotItemId: 'slot_upstream',
        source: { nodeId: 'node_upstream', resolve: 'current_media', type: 'node_output' },
      }],
      model: 'dev-video',
      nodeId: 'node_current',
      params: { durationSeconds: 5 },
      prompt: 'current prompt',
      provider: 'dev',
      workflowId: 'workflow_1',
    }

    const resolved = await resolver.resolve('account_1', snapshot)

    expect(resolved.mediaSlots[0]).toMatchObject({
      resolvedMediaObjectId: 'task_upstream:video-media',
      visualContext: [
        { mediaObjectId: 'task_upstream:first-media', role: 'first_frame' },
        { mediaObjectId: 'task_upstream:cover-media', role: 'video_cover' },
        { mediaObjectId: 'task_upstream:last-media', role: 'last_frame' },
      ],
    })
    expect(resolved.outputContext).toMatchObject({
      config: { prompt: 'prompt for task_current' },
      selectedResource: {
        kind: 'video',
        mediaObjectId: 'task_current:video-media',
        role: 'generated_video',
      },
      taskId: 'task_current',
      visualContext: [
        { mediaObjectId: 'task_current:first-media' },
        { mediaObjectId: 'task_current:cover-media' },
        { mediaObjectId: 'task_current:last-media' },
      ],
    })
  })
})
