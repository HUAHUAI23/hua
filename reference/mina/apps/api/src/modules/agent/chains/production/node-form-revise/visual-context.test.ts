/** 验证节点表单视觉材料的来源标签、优先级、去重和预算。 */
import { describe, expect, test } from 'bun:test'
import type { NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'

import {
  directVideoLabel,
  nodeFormVisualCandidates,
  nodeFormVideoCandidates,
} from './visual-context'

const snapshot: NodeFormSnapshot = {
  baseHash: 'nfs_visual01',
  kind: 'video_generation',
  mediaSlots: [
    {
      mediaKind: 'video',
      order: 0,
      resolvedMediaObjectId: 'media_upstream_video',
      slot: 'referenceVideos',
      slotItemId: 'slot_upstream',
      source: { nodeId: 'node_upstream', resolve: 'current_media', type: 'node_output' },
      visualContext: [{
        label: 'last frame',
        mediaObjectId: 'media_upstream_last',
        role: 'last_frame',
      }],
    },
    {
      mediaKind: 'image',
      order: 0,
      slot: 'inputImages',
      slotItemId: 'slot_direct',
      source: { mediaObjectId: 'media_direct_image', type: 'media_object' },
    },
  ],
  model: 'video-model',
  nodeId: 'node_current',
  outputContext: {
    config: {
      kind: 'video_generation',
      model: 'video-model',
      params: {},
      prompt: 'previous prompt',
      provider: 'provider',
    },
    createdAt: '2026-09-02T00:00:00.000Z',
    resources: [],
    status: 'succeeded',
    selectedResource: {
      index: 0,
      kind: 'video',
      mediaObjectId: 'media_current_video',
      role: 'generated_video',
    },
    taskId: 'task_current',
    visualContext: [{
      label: 'first frame',
      mediaObjectId: 'media_current_first',
      role: 'first_frame',
    }],
  },
  params: {},
  prompt: 'current prompt',
  provider: 'provider',
  workflowId: 'workflow_1',
}

describe('node form visual context labels', () => {
  test('labels visuals by source and preserves the configured priority', () => {
    const candidates = nodeFormVisualCandidates(snapshot, [{
      images: [
        { isPrimary: true, mediaObjectId: 'media_asset', refKey: 'img_hero' },
        { isPrimary: true, mediaObjectId: 'media_current_first', refKey: 'img_duplicate' },
      ],
      name: '主角',
      refKey: 'char_hero',
    }], 'zh-Hans')

    expect(candidates.map((item) => item.mediaObjectId)).toEqual([
      'media_current_first',
      'media_upstream_last',
      'media_direct_image',
      'media_asset',
    ])
    expect(candidates[0]?.label).toContain('当前节点实际输出视频 · 首帧（first_frame）')
    expect(candidates[1]?.label).toContain('上游节点 node_upstream · 视频画面 · 尾帧（last_frame）')
    expect(candidates[2]?.label).toContain('当前节点输入图片 · slot inputImages')
    expect(candidates[3]?.label).toContain('故事资产主图 · 主角（char_hero）· image img_hero')
  })

  test('applies the visual budget after de-duplication', () => {
    const candidates = nodeFormVisualCandidates(snapshot, [{
      images: [{ isPrimary: true, mediaObjectId: 'media_asset', refKey: 'img_hero' }],
      name: 'Hero',
      refKey: 'char_hero',
    }], 'en', 2)

    expect(candidates.map((item) => item.mediaObjectId)).toEqual([
      'media_current_first',
      'media_upstream_last',
    ])
  })

  test('marks direct video frames as temporary representatives', () => {
    expect(directVideoLabel('en', snapshot.mediaSlots[0]!, 'media_upstream_video')).toContain(
      'temporary representative frame from upstream node node_upstream output video',
    )
  })

  test('prioritizes and de-duplicates the selected current output video', () => {
    const duplicateSnapshot: NodeFormSnapshot = {
      ...snapshot,
      mediaSlots: [
        ...snapshot.mediaSlots,
        {
          mediaKind: 'video',
          order: 1,
          resolvedMediaObjectId: 'media_current_video',
          slot: 'referenceVideos',
          slotItemId: 'slot_duplicate',
          source: { mediaObjectId: 'media_current_video', type: 'media_object' },
        },
      ],
    }

    const videos = nodeFormVideoCandidates(duplicateSnapshot, 'zh-Hans')

    expect(videos.map((item) => item.mediaObjectId)).toEqual([
      'media_current_video',
      'media_upstream_video',
    ])
    expect(videos[0]?.label).toContain('当前节点实际输出视频的时间采样帧')
  })
})

describe('a continuation’s opening frame (design 37 §9)', () => {
  test('says where in the previous shot the frame was taken and what was passed over', () => {
    const continuation: NodeFormSnapshot = { ...snapshot, outputContext: undefined, mediaSlots: [{
      mediaKind: 'image', order: 0, slot: 'referenceImages', slotItemId: 'slot_tail',
      source: { nodeId: 'node_prev', resolve: 'current_media', type: 'node_output', selector: { resourceKind: 'image', role: 'last_frame', index: 0 } },
      visualContext: [{ mediaObjectId: 'media_tail', role: 'last_frame', tail: { offsetSeconds: 0.5, skipped: ['fade_dark'] } }],
    }] } as NodeFormSnapshot
    const [candidate] = nodeFormVisualCandidates(continuation, [], 'zh-Hans')
    expect(candidate?.label).toContain('图1：上一镜视频的最后一帧')
    expect(candidate?.label).toContain('取自上一镜结尾前 0.50 秒，之后的渐黑不在本视频里')
  })
})
