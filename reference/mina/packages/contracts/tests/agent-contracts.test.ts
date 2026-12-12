/** Verifies agent, chat, planning, reference, and workflow-event contracts. */
import { describe, expect, test } from 'bun:test'

import {
  ChatMessagePartSchema,
  CreateChatMessageSchema,
  CreateChatThreadSchema,
} from '../src/modules/chat/chat.schemas'
import {
  getDefaultGenerationProfile,
  GenerationProfileSchema,
  VideoGenerationDefaultsSchema,
} from '../src/modules/agent/generation-profile.schemas'
import {
  extractReferences,
  ReferenceTokenSchema,
} from '../src/modules/agent/reference.schemas'
import {
  PlanGraphSchema,
} from '../src/modules/agent/plan-graph.schemas'
import { WorkflowEventSchema } from '../src/modules/workflows/workflow-event.schemas'

const videoTaskDraft = {
  kind: 'video_generation' as const,
  provider: 'volcengine',
  model: 'doubao-seedance-2-0-260128',
  prompt: '李华(图1) turns toward the camera.',
  params: {
    durationSeconds: 5,
    ratio: '16:9',
    resolution: '720p',
  },
}

describe('agent reference contracts', () => {
  test('accept known stable ref tokens and reject positional or malformed tokens', () => {
    for (const token of ['@img_a1b2', '@voice_c3d4', '@upload_1', '@char_lihua', '@scene_livingroom', '@prop_beanbag']) {
      expect(ReferenceTokenSchema.safeParse(token).success).toBe(true)
    }

    for (const token of ['图片2', '@image_1', '@img_', '@img_A1', 'img_a1b2', '@asset_lihua']) {
      expect(ReferenceTokenSchema.safeParse(token).success).toBe(false)
    }
  })

  test('extracts references with stable positions and semantic kinds', () => {
    expect(extractReferences('李华 @img_a1b2 在客厅 @scene_livingroom 口播 @voice_c3d4')).toEqual([
      {
        token: '@img_a1b2',
        refKey: 'img_a1b2',
        kind: 'image',
        start: 3,
        end: 12,
      },
      {
        token: '@scene_livingroom',
        refKey: 'scene_livingroom',
        kind: 'scene',
        start: 17,
        end: 34,
      },
      {
        token: '@voice_c3d4',
        refKey: 'voice_c3d4',
        kind: 'voice',
        start: 38,
        end: 49,
      },
    ])
  })
})

describe('agent plan graph contracts', () => {
  test('round-trips a valid video plan graph', () => {
    const graph = {
      items: [
        {
          key: 'shot-1',
          title: 'Shot 1',
          status: 'planned',
          group: {
            containerType: 'node_group',
            title: 'Shot 1',
          },
          nodes: [
            {
              key: 'shot-1-video',
              nodeType: 'video_generation',
              title: 'Shot 1 Video',
              prompt: '李华(图1) turns toward the camera.',
              promptMentions: [
                {
                  token: '图1',
                  slotItemKey: 'shot-1-img-1',
                },
              ],
              taskDraft: videoTaskDraft,
              mediaSlots: [
                {
                  key: 'shot-1-img-1',
                  slot: 'referenceImages',
                  order: 0,
                  required: true,
                  source: {
                    type: 'media_object',
                    mediaObjectId: 'media_1',
                  },
                },
              ],
            },
          ],
          edges: [],
          report: {
            adjustments: [],
            blockedRefs: [],
            durationSeconds: 5,
            issues: [],
            mode: 'reference_images',
          },
        },
      ],
    }

    expect(PlanGraphSchema.parse(graph)).toEqual(graph)
  })
})

describe('agent generation profile contracts', () => {
  test('default generation profile is schema-valid', () => {
    const profile = getDefaultGenerationProfile()

    expect(GenerationProfileSchema.safeParse(profile).success).toBe(true)
    expect(profile.videoDefaults.generateAudio).toBe(true)
    expect(Object.hasOwn(profile.videoDefaults.params, 'generateAudio')).toBe(false)
  })

  test('video audio preference is read only from the top-level field', () => {
    const defaults = VideoGenerationDefaultsSchema.parse({
      providerName: 'volcengine', model: 'legacy', resolution: '720p', defaultDurationSeconds: 5,
      generateAudio: false,
      params: { generateAudio: true },
    })
    expect(defaults.generateAudio).toBe(false)
    expect(Object.hasOwn(defaults.params, 'generateAudio')).toBe(false)
  })
})

describe('workflow event contracts', () => {
  test('accepts story asset change events for workflow stream refresh', () => {
    expect(WorkflowEventSchema.parse({
      accountId: 'account_1',
      createdAt: '2026-06-14T00:00:00.000Z',
      id: 'workflow_event_1',
      payload: {
        assetId: 'story_asset_1',
        mediaObjectId: 'media_1',
        scope: { id: 'project_1', type: 'project' },
      },
      type: 'workflow.story-assets.changed',
      workflowId: 'workflow_1',
    })).toMatchObject({
      payload: {
        scope: { id: 'project_1', type: 'project' },
      },
      type: 'workflow.story-assets.changed',
    })
  })
})

describe('chat contracts agent extensions', () => {
  test('document selection conversations require and accept a project scope', () => {
    expect(CreateChatThreadSchema.safeParse({
      projectId: 'project_1',
      purpose: 'document_selection',
    }).success).toBe(true)
    expect(CreateChatThreadSchema.safeParse({ purpose: 'document_selection' }).success).toBe(false)
  })

  test('old message parts and old create payloads still parse', () => {
    expect(ChatMessagePartSchema.safeParse({ type: 'text', text: 'hello' }).success).toBe(true)
    expect(CreateChatMessageSchema.safeParse({
      parts: [
        {
          type: 'text',
          text: 'hello',
        },
      ],
    }).success).toBe(true)
  })

  test('agent result parts parse', () => {
    expect(ChatMessagePartSchema.safeParse({
      type: 'plan',
      planId: 'plan_1',
      chainKey: 'production.storyboard_to_video',
      status: 'blocked',
      itemCount: 3,
      blockedCount: 1,
      failedCount: 0,
    }).success).toBe(true)

    expect(ChatMessagePartSchema.safeParse({
      type: 'document',
      protocol: 'storyboard',
      text: '#shot 1\nduration: 5s\n---\n李华开场',
    }).success).toBe(true)

    expect(ChatMessagePartSchema.safeParse({
      type: 'asset_changes',
      applied: [
        {
          op: 'create_asset',
          status: 'applied',
          assetRef: 'char_lihua',
        },
      ],
      rejected: [],
    }).success).toBe(true)
  })
})
