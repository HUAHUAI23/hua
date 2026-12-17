/** Exercise the production parser and binder against CHN's offline snapshots. */
import { ReferenceKeySchema, ShotIdSchema } from '@hua/contracts'
import type { AssetId, VariantId } from '@hua/story-assets/types'
import { expect, it } from 'vitest'
import {
  parseShotEnvelope, resolveShotReferences, type ReferenceSnapshot, type ResolvedPrompt, type ShotReferenceInput,
} from '../src/index.ts'
import { loadCompilerFixtureDataset } from './fixtures/loader.ts'
import type { CompilerFixtureCase, FixtureExpectedMediaSlot, FixtureShotInput } from './fixtures/types.ts'

const fixtures = loadCompilerFixtureDataset('references.fixtures.json').cases

// Fixture IDs stand in for branded database IDs. The fixture manifest grants only its named voices.
function snapshot(fixture: CompilerFixtureCase, input: FixtureShotInput): ReferenceSnapshot {
  const voices = fixture.assets.flatMap(asset => asset.voiceRefKey && asset.voiceMediaId
    ? [{ refKey: asset.voiceRefKey, mediaId: asset.voiceMediaId as MediaId, authorized: true }] : [])
  return {
    assets: fixture.assets.map(asset => ({
      id: asset.id as AssetId, refKey: asset.refKey, defaultVariantId: asset.defaultVariantId as VariantId,
      variants: asset.variants.map(variant => ({ ...variant, id: variant.id as VariantId })),
      images: asset.images.map(image => ({
        ...image, variantId: image.variantId as VariantId, mediaId: image.mediaId as MediaId,
      })),
    })),
    uploads: fixture.uploads.map(upload => ({ ...upload, mediaId: upload.mediaId as MediaId })),
    voices,
    episodeVariantBindings: (input.episodeVariantBindings ?? []).map(binding => ({
      assetId: binding.assetId as AssetId, variantId: binding.variantId as VariantId,
      ...(binding.shotId && { shotId: ShotIdSchema.parse(binding.shotId) }),
    })),
  }
}

function compareSources(prompt: ResolvedPrompt, slots: readonly FixtureExpectedMediaSlot[]) {
  for (const kind of ['image', 'video', 'audio'] as const) {
    const sources = prompt.bindings.filter(binding => binding.kind === kind).map(binding => binding.source)
    const expected = slots.filter(({ slot }) => {
      if (slot === 'referenceAudios') return kind === 'audio'
      if (slot === 'referenceVideos') return kind === 'video'
      return kind === 'image'
    })
    expect(sources).toEqual(expected.map(slot => slot.source))
  }
}

for (const fixture of fixtures) {
  for (const [ordinal, { input, expected }] of fixture.shots.entries()) {
    it(`${fixture.id} / ${input.shotId}`, () => {
      const parsed = parseShotEnvelope(input.rawEnvelope)
      if (!parsed.ok) throw new Error(parsed.code)
      const shot = {
        ...parsed.value,
        shotId: ShotIdSchema.parse(input.shotId),
        sourceShotBody: input.sourceShotBody,
        precedingShotIds: new Set(fixture.shots.slice(0, ordinal).map(item => ShotIdSchema.parse(item.input.shotId))),
        ...(input.continuesFromShotId && { continuesFromShotId: ShotIdSchema.parse(input.continuesFromShotId) }),
      }
      const manifest = snapshot(fixture, input)
      const before = structuredClone(manifest)
      const result = resolveShotReferences(shot, manifest)
      expect(manifest).toEqual(before)
      expect(JSON.stringify(resolveShotReferences(shot, manifest))).toBe(JSON.stringify(result))
      compareSources(result.video, expected.mediaSlots)
      expect(!!result.keyframe).toBe(!!expected.keyframeNode)
      if (result.keyframe) compareSources(result.keyframe, expected.keyframeNode?.mediaSlots ?? [])
      expect(result.blockedRefs.map(({ refKey, reason }) => ({ refKey, reason }))).toEqual(expected.blockedRefs)
      expect(result.issues).toEqual(expected.issues)
    })
  }
}

it('uses the shared key grammar for every entry in the reference dataset', () => {
  for (const fixture of fixtures) {
    for (const asset of fixture.assets) {
      for (const item of [asset, ...asset.variants, ...asset.images]) ReferenceKeySchema.parse(item.refKey)
      if (asset.voiceRefKey) ReferenceKeySchema.parse(asset.voiceRefKey)
    }
    for (const upload of fixture.uploads) ReferenceKeySchema.parse(upload.refKey)
  }
})

const shotId = ShotIdSchema.parse('sh_now1')
const previous = ShotIdSchema.parse('sh_old1')
const context = { shotId, precedingShotIds: new Set([previous]) }
const empty: ReferenceSnapshot = { assets: [], uploads: [], voices: [] }
type MediaId = ReferenceSnapshot['voices'][number]['mediaId']

it('keeps unauthorized and missing keys blocked even when repeated across prompts', () => {
  const manifest = {
    ...empty,
    voices: [{ refKey: 'voice_a', mediaId: 'private-voice' as MediaId, authorized: false }],
    uploads: [{ refKey: 'upload_a', mediaId: 'private-clip' as MediaId, kind: 'video', authorized: false }],
  } satisfies ReferenceSnapshot
  const result = resolveShotReferences({
    ...context, body: '@voice_a @voice_b @upload_a @voice_a', keyframe: { prompt: '@voice_b @img_lost @char_lost' },
  }, manifest)
  expect(result.blockedRefs).toEqual([
    { refKey: 'voice_a', expectedKind: 'audio', reason: 'unauthorized_voice' },
    { refKey: 'voice_b', expectedKind: 'audio', reason: 'unknown_reference' },
    { refKey: 'upload_a', expectedKind: 'video', reason: 'unauthorized_upload' },
    { refKey: 'img_lost', expectedKind: 'image', reason: 'unknown_reference' },
    { refKey: 'char_lost', expectedKind: 'image', reason: 'unknown_reference' },
  ])
  expect(JSON.stringify(result)).not.toContain('private-')
  expect(result.video.bindings.map(binding => binding.refKey)).toEqual(['keyframe'])
  expect(result.keyframe?.bindings).toEqual([])
})

it('keeps normalized occurrences and first-use order without partially matching invalid tokens', () => {
  const text = '☕️ @upload_upload_fx @upload_pic @upload_fx @upload_pic_2'
  const result = resolveShotReferences({ ...context, body: text }, {
    ...empty,
    uploads: [
      { refKey: 'upload_pic', mediaId: 'photo' as MediaId, kind: 'image', authorized: true },
      { refKey: 'upload_fx', mediaId: 'sound' as MediaId, kind: 'audio', authorized: true },
    ],
  })
  expect(result.video.occurrences.map(ref => text.slice(ref.start, ref.end))).toEqual([
    '@upload_upload_fx', '@upload_pic', '@upload_fx',
  ])
  expect(result.video.occurrences[0]?.written).toBe('@upload_upload_fx')
  expect(result.video.bindings.map(binding => binding.kind)).toEqual(['audio', 'image'])
})

it('orders implicit tail and still before shot media, removing orphan markers only', () => {
  const input = { ...context, body: '@prev @keyframe @previous @keyframe-more' }
  expect(resolveShotReferences(input, empty).video.text).toBe('@previous @keyframe-more')
  const result = resolveShotReferences({
    ...context, body: 'A', continuesFromShotId: previous, keyframe: { prompt: '@prev @keyframe B' },
  }, empty)
  expect(result.video.bindings.map(binding => binding.refKey)).toEqual(['prev', 'keyframe'])
  expect(result.keyframe?.text).toBe('B')
  for (const id of [shotId, ShotIdSchema.parse('sh_lost')]) {
    const invalid = resolveShotReferences({ ...input, continuesFromShotId: id }, empty)
    expect(invalid.issues).toEqual([{ code: 'missing_predecessor', severity: 'error', refKey: id }])
    expect(invalid.video.bindings).toEqual([])
  }
})

function variantFixture() {
  const fixture = fixtures.find(item => item.category === 'variant_resolution')
  const input = fixture?.shots[0]?.input
  if (!fixture || !input) throw new Error('Missing variant fixture')
  const manifest = snapshot(fixture, input)
  const hero = manifest.assets[0]
  if (!hero) throw new Error('Missing hero')
  return { manifest, hero }
}

it.each([
  ['@keyframe', 'key', '礼服造型'],
  ['@keyframe', 'key', ''],
  ['@prev', 'prev', '礼服造型'],
  ['@prev', 'prev', ''],
])('keeps %s from matching state "%s" when the description is "%s"', (marker, stateKey, description) => {
  const { manifest, hero } = variantFixture()
  const variants = hero.variants.map(variant => {
    if (variant.stateKey === 'wet') return { ...variant, stateKey }
    return variant
  })
  const base = description ? empty : manifest
  const data = { ...base, assets: [{ ...hero, variants }] }
  for (const prefix of ['', marker + ' ']) {
    const body = `${prefix}镜头推向${description} @char_hero。`
    const parsed = parseShotEnvelope(`${body}\n--- keyframe ---\n走廊空镜`)
    if (!parsed.ok) throw new Error(parsed.code)
    const { video, issues } = resolveShotReferences({ ...context, ...parsed.value, continuesFromShotId: previous }, data)
    expect(issues).toEqual([])
    expect(video.text).toBe(body)
    const start = body.indexOf('@char_hero')
    expect(video.occurrences).toMatchObject([{ start, end: start + '@char_hero'.length }])
    expect(video.bindings.map(binding => binding.refKey)).toEqual(['prev', 'keyframe', 'char_hero'])
    expect(video.bindings[2]?.source).toEqual({ type: 'media_object', mediaId: 'media_hero_formal' })
  }
})

it('selects prop images by explicit state, text, current shot, segment and default, separately per prompt', () => {
  const { manifest, hero } = variantFixture()
  const first = hero.images[1]
  if (!first) throw new Error('Missing wet image')
  const prop = {
    ...hero, refKey: 'prop_formal', images: [
      { ...first, refKey: 'img_detail', mediaId: 'detail' as MediaId, isPrimary: false }, ...hero.images,
    ],
  }
  const assets = [prop]
  const choose = (body: string, data: ReferenceSnapshot = { ...manifest, assets }, extra: Partial<ShotReferenceInput> = {}) =>
    resolveShotReferences({ ...context, body, ...extra }, data)
  const ids = (prompt: ResolvedPrompt) => prompt.bindings.flatMap(binding =>
    binding.source.type === 'media_object' ? [binding.source.mediaId] : [])
  const result = choose('@prop_formal 礼服造型 @var_hero-wet @img_detail', { ...manifest, assets }, {
    keyframe: { prompt: '@prop_formal 礼服造型' },
  })
  expect(ids(result.video)).toEqual(['media_hero_wet', 'media_hero_wet', 'detail'])
  expect(result.keyframe && ids(result.keyframe)).toEqual(['media_hero_formal'])
  for (const text of ['ＷＥＴ', '雨湿造型']) expect(ids(choose('@prop_formal ' + text).video)).toEqual(['media_hero_wet'])
  const hint = { assetId: prop.id, variantId: first.variantId }
  const hints = [...manifest.episodeVariantBindings ?? [], { ...hint, shotId: previous }]
  expect(ids(choose('@prop_formal', { ...manifest, assets, episodeVariantBindings: hints }).video)).toEqual(['media_hero_formal'])
  expect(ids(choose('@prop_formal', {
    ...manifest, assets, episodeVariantBindings: [...hints, { ...hint, shotId }],
  }).video)).toEqual(['media_hero_wet'])
  expect(ids(choose('@prop_formal', { ...empty, assets }).video)).toEqual(['media_hero_base'])
})

it('warns on a changed explicit storyboard state unless the original is still present', () => {
  const { manifest } = variantFixture()
  const input = { ...context, sourceShotBody: '@var_hero-wet', body: '@var_hero-formal' }
  expect(resolveShotReferences(input, manifest).issues).toEqual([
    { code: 'state_substituted', refKey: 'var_hero-formal', severity: 'warning' },
  ])
  expect(resolveShotReferences({ ...input, keyframe: { prompt: '@var_hero-wet' } }, manifest).issues).toEqual([])
})

it('skips imageless text states, warns for an imageless asset and blocks an explicit imageless variant', () => {
  const { manifest, hero } = variantFixture()
  const assets = [{ ...hero, images: hero.images.filter(image => image.refKey === 'img_hero-formal') }]
  const input = { ...context, body: '@char_hero wet @var_hero-wet' }
  const result = resolveShotReferences(input, { ...manifest, assets })
  expect(result.video.bindings[0]?.source).toEqual({ type: 'media_object', mediaId: 'media_hero_formal' })
  expect(result.blockedRefs).toEqual([{ refKey: 'var_hero-wet', reason: 'reference_without_image', expectedKind: 'image' }])
  const without = resolveShotReferences({ ...context, body: '@char_hero' }, { ...manifest, assets: [{ ...hero, images: [] }] })
  expect(without.video.bindings).toEqual([])
  expect(without.issues).toEqual([{ code: 'reference_without_image', severity: 'warning', refKey: 'char_hero' }])
})
