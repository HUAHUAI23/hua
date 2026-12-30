/** Exercise packing with resolved manifests, actual shared report validation and model snapshots. */
import {
  CompileReportSchema, DocumentIdSchema, InsertablePlanGraphSchema, isPlanItemBlocked, MediaObjectIdSchema,
  ModelKeySchema, PlanBindingSchema, PlanGraphSchema, ShotIdSchema,
} from '@hua/contracts'
import { expect, it } from 'vitest'
import { compilePlanGraph, packShotSlots, renderShotPrompts, resolveShotReferences, type ShotCapabilities } from '../src/index.ts'
import { loadCompilerFixtureDataset } from './fixtures/loader.ts'
import { fixtureShot, snapshot } from './fixtures/snapshot.ts'
import type { FixtureModelProfile } from './fixtures/types.ts'

function capabilities({ capabilities: caps, defaultDurationSeconds, modelKey }: FixtureModelProfile): ShotCapabilities {
  const seconds = Array.from({ length: caps.maxDurationSeconds - caps.minDurationSeconds + 1 }, (_, i) => i + caps.minDurationSeconds)
  return {
    defaultDurationSeconds,
    maxReferenceImages: caps.supportsReferenceImages ? caps.maxReferenceImages : 0,
    maxReferenceAudio: caps.supportsReferenceAudio ? caps.maxReferenceAudios : 0,
    maxReferenceVideos: caps.supportsReferenceVideos ? caps.maxReferenceVideos : 0,
    maxKeyframeInputs: 2,
    referenceAudioRequiresVisualInput: modelKey === 'volcengine:video:doubao-seedance-2-0-mini-260615',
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
    it(`${fixture.id} / whole graph`, () => {
      const shots = fixture.shots.map(({ input }, index) => ({
        ...fixtureShot(fixture, index), ordinal: input.ordinal, title: input.title,
        ...(input.sourceDuration && { sourceDuration: input.sourceDuration }),
      }))
      const first = fixture.shots[0]
      if (!first) throw new Error(fixture.id)
      const manifest = snapshot(fixture, first.input)
      const episodeVariantBindings = fixture.shots.flatMap(({ input }) =>
        snapshot(fixture, input).episodeVariantBindings?.map(item => ({
          ...item, shotId: item.shotId ?? ShotIdSchema.parse(input.shotId),
        })) ?? [])
      // The fixture's symbolic media IDs must retain aliases when mapped to contract UUIDs.
      const ids = new Map<string, typeof mediaId>()
      function identify<T extends { mediaId: typeof mediaId }>(item: T) {
        const id = ids.get(item.mediaId) ?? MediaObjectIdSchema.parse(`019181fc-23ae-7c2a-8b89-${String(ids.size).padStart(12, '0')}`)
        ids.set(item.mediaId, id)
        return { ...item, mediaId: id }
      }
      const request = {
        shots, locale: fixture.locale, compilerVersion: '1',
        documentId: DocumentIdSchema.parse('019181fc-23ae-7c2a-8b89-2653af02bc3a'),
        video: { model: ModelKeySchema.parse(fixture.modelProfile.modelKey), params: {} },
        firstFrame: { model: ModelKeySchema.parse('still'), params: {} },
        capabilities: capabilities(fixture.modelProfile),
        snapshot: {
          assets: manifest.assets.map(asset => ({ ...asset, images: asset.images.map(identify) })),
          voices: manifest.voices.map(identify), uploads: manifest.uploads.map(identify), episodeVariantBindings,
        },
      }
      const result = compilePlanGraph(request)
      if (!result.ok) throw new Error(result.code)
      expect(JSON.stringify(compilePlanGraph(request))).toBe(JSON.stringify(result))
      expect(PlanGraphSchema.parse(result.graph)).toEqual(result.graph)
      expect(InsertablePlanGraphSchema.safeParse(result.graph).success).toBe(fixture.graphInsertable)
      expect(result.insertable).toBe(fixture.graphInsertable)
      for (const [index, item] of result.graph.items.entries()) {
        const expected = fixture.shots[index]?.expected
        if (!expected) throw new Error(item.identity.shotId)
        expect(item.identity).toEqual({ kind: 'shot', documentId: request.documentId, shotId: expected.identity.shotId })
        expect(isPlanItemBlocked(item)).toBe(!expected.insertable)
        expect(item.edges.map(({ source, target }) => ({ fromNodeKey: source, toNodeKey: target }))).toEqual(expected.edges)
        expect(item.group?.containerType).toBe(expected.keyframeNode ? 'flow_group' : undefined)
      }
    })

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
  referenceAudioRequiresVisualInput: false,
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
  expect(packShotSlots(image, model, { duration: { kind: 'seconds', seconds: 4 } }).report).toMatchObject({
    availableDurationSeconds: [8], adjustments: [{ code: 'duration_clamped', before: 4, after: 8 }],
  })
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

it('blocks excess references and reports unsupported media without inventing manifest keys', () => {
  const refs = resolveShotReferences({
    ...context, body: '@upload_one @upload_two',
  }, { ...manifest, uploads: manifest.uploads.map(item => ({ ...item, kind: 'video' })) })
  const packed = packShotSlots(refs, { ...model, maxReferenceImages: 1 }, {})
  const report = CompileReportSchema.parse(packed.report)
  expect(report.blockedRefs).toEqual([
    { refKey: 'upload_two', expectedKind: 'video', reason: 'reference_video_cap_exceeded' },
  ])
})

it('requires a continuation frame mode and blocks images that cannot coexist with its first-frame slot', () => {
  const previous = ShotIdSchema.parse('sh_prev')
  const refs = resolveShotReferences({
    ...context, body: '@prev moves', continuesFromShotId: previous, precedingShotIds: new Set([previous]),
  }, manifest)
  const unsupported = packShotSlots(refs, {
    ...model, durations: { text_to_video: [5], reference_images: [5] },
  }, {})
  expect(unsupported.report.mode).toBe('first_frame')
  expect(unsupported.report.issues).toContainEqual({ code: 'no_supported_video_mode', severity: 'error' })
  expect(isPlanItemBlocked(unsupported)).toBe(true)

  const withUpload = resolveShotReferences({
    ...context, body: '@prev @upload_one moves', continuesFromShotId: previous, precedingShotIds: new Set([previous]),
  }, manifest)
  const blocked = packShotSlots(withUpload, { ...model, durations: { ...model.durations, first_frame: [5] } }, {
    duration: { kind: 'seconds', seconds: 5 },
  })
  expect(blocked.video.mediaSlots).toMatchObject([{ source: { type: 'shot_output' }, slot: 'firstFrame' }])
  expect(blocked.report.durationSeconds).toBe(5)
  expect(blocked.report.blockedRefs).toContainEqual({
    refKey: 'upload_one', expectedKind: 'image', reason: 'reference_image_cap_exceeded',
  })
  expect(isPlanItemBlocked(blocked)).toBe(true)
})

it('applies audio pairing after deduplication only for models that require visual inputs', () => {
  const voice = resolveShotReferences({ ...context, body: '@voice_a @voice_b' }, {
    assets: [], uploads: [],
    voices: ['voice_a', 'voice_b'].map(refKey => ({ refKey, authorized: true, mediaId })),
  })
  const mini = packShotSlots(voice, { ...model, maxReferenceAudio: 3, referenceAudioRequiresVisualInput: true }, {})
  expect(mini.video.mediaSlots).toHaveLength(1)
  expect(mini.report.issues).toContainEqual({ code: 'reference_audio_requires_visual_input', severity: 'error' })
  expect(isPlanItemBlocked(mini)).toBe(true)
  expect(isPlanItemBlocked(packShotSlots(voice, { ...model, maxReferenceAudio: 3 }, {}))).toBe(false)

  const paired = resolveShotReferences({ ...context, body: '@voice_a @upload_one' }, {
    assets: [], voices: [{ refKey: 'voice_a', authorized: true, mediaId }], uploads: manifest.uploads,
  })
  expect(isPlanItemBlocked(packShotSlots(paired, { ...model, maxReferenceAudio: 3, referenceAudioRequiresVisualInput: true }, {}))).toBe(false)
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
    ...context, body: 'Run', keyframe: { prompt: 'Still @upload_one' },
    continuesFromShotId: previous, precedingShotIds: new Set([previous]),
  }, manifest)
  const result = renderShotPrompts(refs, model, {}, 'en')
  expect(result.video.prompt.split('\n')).toEqual([
    '(image1) is the last frame of the previous shot. This video starts from that frame.',
    'Run',
  ])
  expect(result.video.bindings).toEqual([])
  expect(result.keyframe?.prompt).toBe('Still (image1)')
  expect(renderShotPrompts(refs, model, {}, 'zh-Hans').video.prompt).toContain('(图1)是上一镜的最后一帧')
})
