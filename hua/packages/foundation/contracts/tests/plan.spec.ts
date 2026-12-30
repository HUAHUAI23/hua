import { newMediaObjectId, uuidv7 } from '@hua/ids'
import { describe, expect, it } from 'vitest'
import {
  InsertablePlanGraphSchema, isPlanItemBlocked, PlanGraphSchema, planItemIdentityKey, PlanItemSchema, PlanNodeSchema,
} from '../src/index.ts'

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
  adjustments: [{ code: 'mode_fallback', before: 'reference_images', after: 'first_frame' }],
  issues: [{ code: 'style_changed', severity: 'warning' }],
  blockedRefs: [], durationSeconds: 5, mode: 'first_frame',
}
const firstFrame = { kind: 'media', source: keyframe.key, target: video.key, targetSlot: 'firstFrame', order: 0 }
const shot = {
  identity, inputFingerprint: 'a'.repeat(64), group: { containerType: 'flow_group', title: '车站' },
  nodes: [keyframe, video], edges: [firstFrame], report,
}
const nextVideo = {
  ...video, key: 's02-video', title: '开车', prompt: '汽车开走',
  bindings: [
    { ...binding, slot: 'referenceAudios', refKeys: ['voice_lin'], mediaObjectId: newMediaObjectId() },
    { ...binding, slot: 'referenceVideos', refKeys: ['upload_1'], mediaObjectId: newMediaObjectId() },
  ],
}
const continuation = { kind: 'continuation', source: video.key, target: nextVideo.key }
const second = {
  identity: { ...identity, shotId: 's02' }, inputFingerprint: 'b'.repeat(64),
  nodes: [nextVideo], edges: [continuation], report,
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

  it('blocks a saved candidate when compilation changed the requested seconds', () => {
    const changed = PlanItemSchema.parse({ ...shot, report: {
      ...report, adjustments: [{ code: 'duration_clamped', before: 4, after: 5 }],
    } })
    expect(isPlanItemBlocked(changed)).toBe(true)
    expect(InsertablePlanGraphSchema.safeParse({ items: [changed] }).success).toBe(false)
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

describe('plan graph', () => {
  it('round-trips a grouped keyframe and a continuation with voice and video references', () => {
    const graph = { items: [shot, second] }
    const parsed = PlanGraphSchema.parse(graph)
    expect(parsed).toEqual(graph)
    expect(InsertablePlanGraphSchema.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed)
  })

  it('scopes shot numbers to documents while keeping node keys unique across the graph', () => {
    const other = { ...second, identity: { ...identity, documentId: uuidv7() }, edges: [] }
    expect(PlanGraphSchema.parse({ items: [shot, other] }).items).toHaveLength(2)
    const duplicate = PlanGraphSchema.safeParse({ items: [shot, { ...second, identity }] })
    expect(duplicate.error?.issues[0]?.path).toEqual(['items', 1, 'identity'])
    expect(PlanGraphSchema.safeParse({ items: [shot, { ...other, nodes: [video] }] }).success).toBe(false)
  })

  it.each([
    { blockedRefs: [{ refKey: 'scene_station', expectedKind: 'image', reason: 'missing' }] },
    { issues: [{ code: 'unsupported_mode', severity: 'error' }] },
  ])('retains a blocked shot for review and refuses the whole insert for %j', problem => {
    const blocked = { ...second, report: { ...report, ...problem }, nodes: [], edges: [] }
    const graph = { items: [shot, blocked] }
    expect(PlanGraphSchema.parse(JSON.parse(JSON.stringify(graph)))).toEqual(graph)
    expect(InsertablePlanGraphSchema.safeParse(graph).success).toBe(false)
    expect(InsertablePlanGraphSchema.safeParse({ items: [shot, { ...second, report: blocked.report }] }).success).toBe(false)
  })

  it.each([
    ['empty graph', []],
    ['unknown field', [{ ...shot, status: 'planned' }]],
    ['dangling source', [second]],
    ['dangling target', [{ ...shot, edges: [{ ...firstFrame, target: 'missing' }] }]],
    ['wrong owner', [{ ...shot, edges: [continuation] }, { ...second, edges: [] }]],
    ['self-loop', [{ ...shot, edges: [{ ...firstFrame, target: keyframe.key }] }]],
    ['later predecessor', [second, shot]],
    ['different documents', [shot, { ...second, identity: { ...second.identity, documentId: uuidv7() } }]],
    ['still as predecessor', [shot, { ...second, edges: [{ ...continuation, source: keyframe.key }] }]],
    ['image in video slot', [{ ...shot, edges: [{ ...firstFrame, targetSlot: 'referenceVideos' }] }]],
    ['image inputs on video', [{ ...shot, edges: [{ ...firstFrame, targetSlot: 'inputImages' }] }]],
    ['continuation and first frame', [shot, { ...second, edges: [continuation, { ...firstFrame, target: nextVideo.key }] }]],
    ['two first frames', [{ ...shot, edges: [firstFrame, { ...firstFrame, order: 1 }] }]],
    ['invalid blocked ref', [{ ...shot, report: {
      ...report, blockedRefs: [{ refKey: 'img_?', expectedKind: 'image', reason: 'missing' }],
    } }]],
  ] as const)('rejects %s', (_name, items) => {
    expect(PlanGraphSchema.safeParse({ items }).success).toBe(false)
  })

  it('reserves input positions across explicit bindings and plan edges', () => {
    const extra = { ...binding, refKeys: ['prop_bus'], mediaObjectId: newMediaObjectId() }
    const nodes = [{ ...keyframe, bindings: [binding, extra] }, video]
    expect(PlanGraphSchema.safeParse({ items: [{ ...shot, nodes }] }).success).toBe(false)
    const boundVideo = { ...video, bindings: [{ ...extra, slot: 'firstFrame' }] }
    expect(PlanGraphSchema.safeParse({ items: [{ ...shot, nodes: [keyframe, boundVideo] }] }).success).toBe(false)
  })

  it('rejects a media cycle through a continuation and allows a non-executing reference', () => {
    const back = { source: nextVideo.key, target: video.key }
    const graph = (edge: object) => ({ items: [{ ...shot, edges: [firstFrame, edge] }, second] })
    const cycle = graph({ ...back, kind: 'media', targetSlot: 'referenceVideos', order: 0 })
    expect(PlanGraphSchema.safeParse(cycle).error?.issues[0]?.message).toMatch(/cycle/)
    expect(InsertablePlanGraphSchema.safeParse(graph({ ...back, kind: 'reference' })).success).toBe(true)
  })
})
