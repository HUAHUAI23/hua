/** Full plans must pass the same review and insertion schemas as canvas input. */
import {
  DocumentIdSchema, InsertablePlanGraphSchema, MediaObjectIdSchema, ModelKeySchema, PlanGraphSchema, ShotIdSchema,
} from '@hua/contracts'
import { expect, it } from 'vitest'
import { compilePlanGraph, type CompilePlanInput } from '../src/index.ts'

const shotId = ShotIdSchema.parse('sh_start')
const next = ShotIdSchema.parse('sh_next')
const mediaId = MediaObjectIdSchema.parse('019181fc-23ae-7c2a-8b89-2653af02bc3c')
const opening = {
  shotId, ordinal: 1, title: '雨巷', body: '@keyframe 起幅。', keyframe: { prompt: '巷口 @upload_a' },
  duration: { kind: 'seconds', seconds: 9 },
} as const
const input: CompilePlanInput = {
  documentId: DocumentIdSchema.parse('019181fc-23ae-7c2a-8b89-2653af02bc3a'),
  shots: [opening, { shotId: next, ordinal: 2, title: '转身', body: '转身', continuesFromShotId: shotId }],
  snapshot: { assets: [], voices: [], uploads: [{ refKey: 'upload_a', kind: 'image', mediaId, authorized: true }] },
  video: { model: ModelKeySchema.parse('video'), params: { ratio: '16:9', durationSeconds: 9 } },
  firstFrame: { model: ModelKeySchema.parse('still'), params: { seed: 42 } },
  capabilities: {
    maxReferenceImages: 2, maxReferenceAudio: 0, maxReferenceVideos: 0, maxKeyframeInputs: 1,
    referenceAudioRequiresVisualInput: false, defaultDurationSeconds: 5,
    durations: { text_to_video: [5], reference_images: [5, 6], first_frame: [5] },
  },
  compilerVersion: '1', locale: 'zh-Hans',
}

function compile(request: CompilePlanInput) {
  const result = compilePlanGraph(request)
  if (!result.ok) throw new Error(result.code)
  expect(PlanGraphSchema.parse(result.graph)).toEqual(result.graph)
  expect(InsertablePlanGraphSchema.safeParse(result.graph).success).toBe(result.insertable)
  return result
}

it('builds the still before its video and binds each generated output only through an edge', () => {
  const before = structuredClone(input)
  const result = compile(input)
  expect(result.insertable).toBe(true)
  expect(JSON.stringify(compile(input))).toBe(JSON.stringify(result))
  expect(input).toEqual(before)
  const [first, second] = result.graph.items
  expect(first).toMatchObject({
    identity: { kind: 'shot', documentId: input.documentId, shotId },
    group: { containerType: 'flow_group', title: '雨巷' },
    nodes: [
      {
        key: 'sh_start-keyframe', nodeType: 'image_generation', model: 'still', params: { seed: 42 },
        prompt: '巷口(图1)', bindings: [{ refKeys: ['upload_a'], mediaObjectId: mediaId, slot: 'inputImages', order: 0 }],
      },
      {
        key: 'sh_start-video', nodeType: 'video_generation', model: 'video', params: { ratio: '16:9', durationSeconds: 6 },
        prompt: '(图1)起幅。', bindings: [],
      },
    ],
    edges: [{ kind: 'media', source: 'sh_start-keyframe', target: 'sh_start-video', targetSlot: 'referenceImages', order: 0 }],
    report: { adjustments: [{ code: 'duration_clamped', before: 9, after: 6 }] },
  })
  expect(second).not.toHaveProperty('group')
  expect(second?.edges).toEqual([{ kind: 'continuation', source: 'sh_start-video', target: 'sh_next-video' }])
  expect(second?.nodes).toMatchObject([{ bindings: [] }])
  expect(second?.report.mode).toBe('first_frame')
})

it('rejects a structural failure before building any nodes', () => {
  expect(compilePlanGraph({ ...input, shots: [opening, { ...opening, ordinal: 2 }] })).toEqual({
    ok: false, code: 'duplicate_shot_id', offendingShotIds: [shotId],
  })
})

it('keeps other shots reviewable without a dangling edge when the still model is missing', () => {
  const { firstFrame, ...rest } = input
  expect(firstFrame).toBeDefined()
  const result = compile(rest)
  expect(result.insertable).toBe(false)
  expect(result.graph.items).toHaveLength(2)
  expect(result.graph.items[0]).toMatchObject({
    edges: [], report: { issues: [{ code: 'missing_first_frame_model', severity: 'error' }] },
  })
})

it('reports a shared blocked reference once and blocks insertion of the whole graph', () => {
  const result = compile({
    ...input, shots: [{ ...opening, body: '@upload_a' }, { shotId: next, ordinal: 2, title: '', body: '走近' }],
    capabilities: { ...input.capabilities, maxReferenceImages: 0, maxKeyframeInputs: 0 },
  })
  expect(result.insertable).toBe(false)
  expect(result.graph.items[0]?.report.blockedRefs).toEqual([
    { refKey: 'upload_a', expectedKind: 'image', reason: 'reference_image_cap_exceeded' },
  ])
  expect(result.graph.items[0]?.report.issues.map(issue => issue.code)).toContain('reference_image_unsupported')
  expect(result.graph.items[1]?.report.issues).toEqual([])
})
