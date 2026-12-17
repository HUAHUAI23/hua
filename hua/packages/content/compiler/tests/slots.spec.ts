/** Exercise packing with resolved manifests, actual shared report validation and model snapshots. */
import { CompileReportSchema, isPlanItemBlocked, MediaObjectIdSchema, PlanBindingSchema, ShotIdSchema } from '@hua/contracts'
import { expect, it } from 'vitest'
import { packShotSlots, renderShotPrompts, resolveShotReferences, type ShotCapabilities } from '../src/index.ts'
import { loadCompilerFixtureDataset } from './fixtures/loader.ts'
import { fixtureShot, snapshot } from './fixtures/snapshot.ts'
import type { FixtureModelProfile } from './fixtures/types.ts'

function capabilities({ capabilities: caps, defaultDurationSeconds }: FixtureModelProfile): ShotCapabilities {
  const seconds = Array.from({ length: caps.maxDurationSeconds - caps.minDurationSeconds + 1 }, (_, i) => i + caps.minDurationSeconds)
  return {
    defaultDurationSeconds,
    maxReferenceImages: caps.supportsReferenceImages ? caps.maxReferenceImages : 0,
    maxReferenceAudio: caps.supportsReferenceAudio ? caps.maxReferenceAudios : 0,
    maxReferenceVideos: caps.supportsReferenceVideos ? caps.maxReferenceVideos : 0,
    maxKeyframeInputs: 2,
    durations: {
      text_to_video: seconds,
      ...(caps.supportsReferenceImages && { reference_images: seconds }),
      ...(caps.supportsFirstFrame && { first_frame: seconds }),
      ...(caps.supportsLastFrame && caps.supportsFirstFrame && { first_last_frame: seconds }),
    },
  }
}

for (const file of ['slots-and-capabilities.fixtures.json', 'references.fixtures.json'] as const) {
  for (const fixture of loadCompilerFixtureDataset(file).cases) {
    for (const [ordinal, { input, expected }] of fixture.shots.entries()) {
      it(`${fixture.id} / ${input.shotId}`, () => {
        const shot = fixtureShot(fixture, ordinal)
        const refs = resolveShotReferences(shot, snapshot(fixture, input))
        const before = structuredClone(refs)
        const model = capabilities(fixture.modelProfile)
        const settings = { ...shot, ...(input.sourceDuration && { sourceDuration: input.sourceDuration }) }
        const packed = renderShotPrompts(refs, model, settings, fixture.locale)
        expect(JSON.stringify(renderShotPrompts(refs, model, settings, fixture.locale))).toBe(JSON.stringify(packed))
        expect(refs).toEqual(before)
        const { report } = packed
        expect(CompileReportSchema.parse(report)).toEqual(report)
        expect(isPlanItemBlocked(packed)).toBe(!expected.insertable)
        expect(report.mode).toBe(expected.mode)
        expect(report.durationSeconds).toBe(expected.durationSeconds)
        expect(report.adjustments).toEqual(expected.adjustments.map(({ code, refKey, from, to }) =>
          refKey ? { code, before: refKey, after: packed.video.bindings[0]?.refKeys[0] } : { code, before: from, after: to }))
        expect(report.blockedRefs.map(({ refKey, reason }) => ({ refKey, reason }))).toEqual(expected.blockedRefs)
        expect(report.issues).toEqual(expected.issues.map(({ code, severity, refKey }) => ({ code, severity, message: refKey })))
        expect(packed.video.mediaSlots).toMatchObject(expected.mediaSlots)
        expect(packed.video.promptMentions).toEqual(expected.promptMentions)
        for (const text of expected.renderedPromptContains) expect(packed.video.prompt).toContain(text)
        for (const text of expected.renderedPromptExcludes) expect(packed.video.prompt).not.toContain(text)
        if (expected.keyframeNode) {
          expect(packed.keyframe?.mediaSlots).toMatchObject(expected.keyframeNode.mediaSlots)
          for (const text of expected.keyframeNode.renderedPromptContains) expect(packed.keyframe?.prompt).toContain(text)
          for (const text of expected.keyframeNode.renderedPromptExcludes) expect(packed.keyframe?.prompt).not.toContain(text)
        }
      })
    }
  }
}

const model: ShotCapabilities = {
  maxReferenceImages: 3, maxReferenceVideos: 1, maxReferenceAudio: 1, maxKeyframeInputs: 1,
  defaultDurationSeconds: 8,
  durations: { text_to_video: [8, 6, 4], reference_images: [8], first_frame: [4, 6, 8], first_last_frame: [8] },
}
const context = { shotId: ShotIdSchema.parse('sh_1234'), precedingShotIds: new Set<never>() }
const mediaId = MediaObjectIdSchema.parse('019181fc-23ae-7c2a-8b89-2653af02bc3c')
const second = MediaObjectIdSchema.parse('019181fc-23ae-7c2a-8b89-2653af02bc3d')
const manifest = {
  assets: [], voices: [],
  uploads: [
    { refKey: 'upload_one', authorized: true, kind: 'image', mediaId },
    { refKey: 'upload_two', authorized: true, kind: 'image', mediaId: second },
    { refKey: 'upload_alias', authorized: true, kind: 'image', mediaId },
  ] as const,
}

it('keeps all aliases in the first binding even at capacity, with no extra slot for a repeated key', () => {
  const refs = resolveShotReferences({ ...context, body: '@upload_one @upload_one @upload_alias @upload_two' }, manifest)
  const packed = packShotSlots(refs, { ...model, maxReferenceImages: 1 }, {})
  expect(packed.video.bindings.map(binding => PlanBindingSchema.parse(binding))).toEqual([{
    slot: 'referenceImages', order: 0, mediaObjectId: mediaId, refKeys: ['upload_one', 'upload_alias'], required: true,
  }])
  expect(packed.report.adjustments).toEqual([{ code: 'duplicate_reference_merged', before: 'upload_alias', after: 'upload_one' }])
  expect(packed.report.blockedRefs).toEqual([{ refKey: 'upload_two', expectedKind: 'image', reason: 'reference_image_cap_exceeded' }])
})

it('uses mode-specific durations, preferring shorter ties and an explicit storyboard default', () => {
  const refs = resolveShotReferences({ ...context, body: 'Harbor' }, manifest)
  const duration = { kind: 'seconds', seconds: 7 } as const
  expect(packShotSlots(refs, model, { duration }).report.durationSeconds).toBe(6)
  expect(packShotSlots(refs, model, { duration, sourceDuration: { kind: 'default' } }).report.durationSeconds).toBe(8)
  const image = resolveShotReferences({ ...context, body: '@upload_one' }, manifest)
  expect(packShotSlots(image, model, { duration: { kind: 'seconds', seconds: 4 } }).report.adjustments)
    .toEqual([{ code: 'duration_clamped', before: 4, after: 8 }])
})

it('blocks missing modes, missing frame inputs and conflicting text-only requests', () => {
  const refs = resolveShotReferences({ ...context, body: '@upload_one' }, manifest)
  const unsupported = packShotSlots(refs, { ...model, durations: {} }, {})
  expect(unsupported.video.mediaSlots).toEqual([])
  expect(unsupported.report.issues).toContainEqual({ code: 'no_supported_video_mode', severity: 'error' })
  expect(packShotSlots(refs, model, { plan: 'first_last_frame' }).report.issues)
    .toContainEqual({ code: 'missing_mode_input', severity: 'error' })
  expect(isPlanItemBlocked(packShotSlots(refs, model, { plan: 'text_to_video' }))).toBe(true)
  const aliases = resolveShotReferences({ ...context, body: '@upload_one @upload_alias' }, manifest)
  expect(isPlanItemBlocked(packShotSlots(aliases, model, { plan: 'first_last_frame' }))).toBe(true)
  const pair = resolveShotReferences({ ...context, body: '@upload_one @upload_two' }, manifest)
  expect(packShotSlots(pair, model, { plan: 'first_last_frame' }).video.mediaSlots)
    .toMatchObject([{ slot: 'firstFrame', order: 0 }, { slot: 'lastFrame', order: 0 }])
})

it('blocks excess videos, still inputs and lost upstream frames without inventing manifest keys', () => {
  const previous = ShotIdSchema.parse('sh_prev')
  const refs = resolveShotReferences({
    ...context, body: '@upload_one @upload_two', keyframe: { prompt: '@upload_one' },
    continuesFromShotId: previous, precedingShotIds: new Set([previous]),
  }, { ...manifest, uploads: manifest.uploads.map(item => ({ ...item, kind: 'video' })) })
  const packed = packShotSlots(refs, { ...model, maxReferenceImages: 1 }, {})
  const report = CompileReportSchema.parse(packed.report)
  expect(report.blockedRefs).toEqual([
    { refKey: 'upload_two', expectedKind: 'video', reason: 'reference_video_cap_exceeded' },
    { refKey: 'upload_one', expectedKind: 'video', reason: 'reference_video_unsupported' },
  ])
  expect(report.issues).toContainEqual({ code: 'reference_image_cap_exceeded', severity: 'error', message: 'keyframe' })
})

it('renders aliases and normalized occurrences without matching prefixes or rewriting literal text', () => {
  const body = '🎬 @upload_upload_two and @upload_one. @upload_alias @upload_two\n@@upload_one @upload_one_bad @prev-x'
  const refs = resolveShotReferences({ ...context, body }, manifest)
  expect(renderShotPrompts(refs, model, {}, 'en').video.prompt)
    .toBe('🎬 (image1) and (image2). (image2) (image1)\n@@upload_one @upload_one_bad @prev-x')
  expect(refs.video.text).toBe(body)
})

it('numbers audio and video aliases independently and never assigns overflow a token', () => {
  const refs = resolveShotReferences({ ...context, body: '@voice_a @upload_clip @voice_b @upload_b @upload_no' }, {
    assets: [],
    voices: ['voice_a', 'voice_b'].map(refKey => ({ refKey, authorized: true, mediaId })),
    uploads: [
      { refKey: 'upload_clip', kind: 'video', authorized: true, mediaId: second },
      { refKey: 'upload_b', kind: 'video', authorized: true, mediaId: second },
      { refKey: 'upload_no', kind: 'audio', authorized: true, mediaId: second },
    ],
  })
  const result = renderShotPrompts(refs, model, {}, 'en')
  expect(result.video.prompt).toBe('(voice ref audio1) (reference video1) (voice ref audio1) (reference video1)')
  expect(result.video.bindings.map(binding => binding.refKeys)).toEqual([['upload_clip', 'upload_b'], ['voice_a', 'voice_b']])
  expect(result.report.blockedRefs).toEqual([{ refKey: 'upload_no', expectedKind: 'audio', reason: 'reference_audio_cap_exceeded' }])
})

it('describes implicit frames separately and keeps generated sources out of manifest bindings', () => {
  const previous = ShotIdSchema.parse('sh_prev')
  const refs = resolveShotReferences({
    ...context, body: 'Run @upload_two', keyframe: { prompt: 'Still @upload_one' },
    continuesFromShotId: previous, precedingShotIds: new Set([previous]),
  }, manifest)
  const result = renderShotPrompts(refs, model, {}, 'en')
  expect(result.video.prompt.split('\n')).toEqual([
    '(image1) is the last frame of the previous shot. This video starts from that frame.',
    "(image2) is this shot's opening composition. The action continues from that frame.",
    'Run (image3)',
  ])
  expect(result.video.bindings).toMatchObject([{ order: 2, refKeys: ['upload_two'] }])
  expect(result.keyframe?.prompt).toBe('Still (image1)')
  expect(renderShotPrompts(refs, model, {}, 'zh-Hans').video.prompt).toContain('(图2)是本镜的起幅构图')
})
