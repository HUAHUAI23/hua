/** Exercise packing with resolved manifests, actual shared report validation and model snapshots. */
import { CompileReportSchema, isPlanItemBlocked, MediaObjectIdSchema, PlanBindingSchema, ShotIdSchema } from '@hua/contracts'
import { expect, it } from 'vitest'
import { packShotSlots, resolveShotReferences, type ShotCapabilities } from '../src/index.ts'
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
        const packed = packShotSlots(refs, model, settings)
        expect(JSON.stringify(packShotSlots(refs, model, settings))).toBe(JSON.stringify(packed))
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
        if (expected.keyframeNode) expect(packed.keyframe?.mediaSlots).toMatchObject(expected.keyframeNode.mediaSlots)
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
