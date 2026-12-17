import { newMediaObjectId, uuidv7 } from '@hua/ids'
import { describe, expect, it } from 'vitest'
import { isPlanItemBlocked, planItemIdentityKey, PlanItemSchema, PlanNodeSchema } from '../src/index.ts'

const identity = { kind: 'shot', documentId: uuidv7(), shotId: 's01' }
const binding = {
  refKeys: ['char_lin', 'img_1'], mediaObjectId: newMediaObjectId(), slot: 'inputImages', order: 0, required: true,
}
const keyframe = {
  key: 's01-image', nodeType: 'image_generation', title: '车站', model: 'mock-image',
  prompt: '图1中的林在等车', params: { count: 1 }, bindings: [binding],
}
const video = {
  key: 's01-video', nodeType: 'video_generation', title: '上车', model: 'mock-video',
  prompt: '林随人群上车', params: { duration: 5 }, bindings: [],
}
const report = {
  adjustments: [{ code: 'duration_clamped', before: 4, after: 5 }],
  issues: [{ code: 'style_changed', severity: 'warning' }],
  blockedRefs: [], durationSeconds: 5, mode: 'first_frame',
}
const firstFrame = { kind: 'media', source: keyframe.key, target: video.key, targetSlot: 'firstFrame', order: 0 }
const shot = {
  identity, inputFingerprint: 'a'.repeat(64), group: { containerType: 'flow_group', title: '车站' },
  nodes: [keyframe, video], edges: [firstFrame], report,
}

describe('shot compilation', () => {
  it('keeps the projection key when a binding and its fingerprint change', () => {
    const first = PlanItemSchema.parse(shot)
    const next = PlanItemSchema.parse({
      ...shot, inputFingerprint: 'b'.repeat(64),
      nodes: [{ ...keyframe, bindings: [{ ...binding, mediaObjectId: newMediaObjectId() }] }, video],
    })
    expect(planItemIdentityKey(first.identity)).toBe(`shot:${identity.documentId}:s01`)
    expect(planItemIdentityKey(next.identity)).toBe(planItemIdentityKey(first.identity))
    expect(isPlanItemBlocked(next)).toBe(false)
    expect(next.report.adjustments).toEqual(report.adjustments)
  })

  it.each([
    { identity: { ...identity, shotId: ' ' } },
    { identity: { ...identity, documentId: 'doc' } },
    { inputFingerprint: 'a'.repeat(63) },
    { inputFingerprint: 'G'.repeat(64) },
    { nodes: [], group: undefined, edges: [] },
    { group: { ...shot.group, containerType: 'unknown' } },
    { report: { ...report, adjustments: [{ code: 'duration_clamped', after: 5 }] } },
  ])('rejects incomplete or inconsistent shot data %j', patch => {
    expect(PlanItemSchema.safeParse({ ...shot, ...patch }).success).toBe(false)
  })

  it.each([
    [{ ...binding, refKeys: ['@char_lin'] }],
    [{ ...binding, refKeys: ['char_lin_extra'] }],
    [{ ...binding, refKeys: ['voice_lin'] }],
    [{ ...binding, mediaObjectId: 'media' }],
    [{ ...binding, slot: 'firstFrame' }],
    [{ ...binding, refKeys: ['char_lin', 'char_lin'] }],
    [binding, { ...binding, refKeys: ['img_2'], order: 1 }],
    [binding, { ...binding, order: 1, mediaObjectId: newMediaObjectId() }],
  ].map(bindings => ({ bindings })))('rejects invalid or duplicate bindings $bindings', ({ bindings }) => {
    expect(PlanNodeSchema.safeParse({ ...keyframe, bindings }).success).toBe(false)
  })
})
