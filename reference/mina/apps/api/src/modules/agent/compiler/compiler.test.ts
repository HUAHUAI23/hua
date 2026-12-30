import { describe, expect, test } from 'bun:test'
import { getDefaultGenerationProfile, type GenerationProfile } from '@mina/contracts/modules/agent/generation-profile'
import type { StoryAsset, StoryAssetImage, StoryAssetVariant, StoryAssetVoice } from '@mina/contracts/modules/story-assets'
import { assetReferenceRequirements, assetStyleRevision, imageMatchesAssetReference } from '@mina/contracts/modules/story-assets'
import type { TaskKind } from '@mina/contracts/modules/tasks'

import { DevImageSpec } from '../../tasks/models/dev/image.spec'
import { DevVideoSpec } from '../../tasks/models/dev/video.spec'
import { VolcengineSeedreamProSpec } from '../../tasks/models/volcengine/seedream-pro.spec'
import { ModelRegistry } from '../../tasks/models/model-registry'
import { registerTaskModels } from '../../tasks/models/register-models'
import { VolcengineSeedanceSpec } from '../../tasks/models/volcengine/seedance.spec'
import { VolcengineSeedance25Spec } from '../../tasks/models/volcengine/seedance-25.spec'
import type { ModelSpec } from '../../tasks/models/model-spec'
import { createVideoCapabilityProbe } from './capability'
import { compileAssetImagePlan, currentReferenceImage } from './compile-asset-image-plan'
import { compileShot, shotCompilationProfile } from './compile-shot'
import type { CompilerModelRegistry, ParsedShotProduction } from './compiler-types'
import { parseShotProductionProtocol, parseStoryboardProtocol } from './envelope-parser'
import { resolveAssetImage, resolveReferences } from './reference-resolver'
import { createCompileReport } from './compile-report'
import { NO_IMAGE_MEDIA } from '@mina/contracts/modules/series/shot-compile-inputs'
import { mergeStoryboardDuration } from '../chains/production/shared/shot-generation'

class TestModelRegistry implements CompilerModelRegistry {
  private readonly specs = new Map<string, ModelSpec>()

  constructor(specs: ModelSpec[] = [new DevImageSpec(), new DevVideoSpec()]) {
    for (const spec of specs) {
      this.specs.set(`${spec.key.kind}/${spec.key.provider}/${spec.key.model}`, spec)
    }
  }

  get(kind: TaskKind, provider: string, model: string): ModelSpec {
    const spec = this.specs.get(`${kind}/${provider}/${model}`)
    if (!spec) {
      throw new Error(`Missing test spec ${kind}/${provider}/${model}.`)
    }
    return spec
  }
}

const withCapabilities = (
  base: ModelSpec,
  capabilities: ModelSpec['capabilities'],
): ModelSpec => ({
  ...(base.publicDescriptor ? { publicDescriptor: base.publicDescriptor } : {}),
  capabilities,
  pricingProfile: base.pricingProfile,
  collectInputResources: (config) => base.collectInputResources(config),
  getPricingInput: (config) => base.getPricingInput(config),
  getTaskMode: (config) => base.getTaskMode(config),
  key: base.key,
  paramsSchema: base.paramsSchema,
  parseConfig: (config) => base.parseConfig(config),
  parseTask: (task) => base.parseTask(task),
  prepareConfig: (input) => base.prepareConfig(input),
})

const withMaxDuration = (
  base: ModelSpec,
  maxDurationSeconds: number,
): ModelSpec => ({
  ...(base.publicDescriptor ? { publicDescriptor: base.publicDescriptor } : {}),
  capabilities: base.capabilities,
  pricingProfile: base.pricingProfile,
  collectInputResources: (config) => base.collectInputResources(config),
  getPricingInput: (config) => base.getPricingInput(config),
  getTaskMode: (config) => base.getTaskMode(config),
  key: base.key,
  paramsSchema: base.paramsSchema,
  parseConfig: (config) => base.parseConfig(config),
  parseTask: (task) => base.parseTask(task),
  prepareConfig: (input) => {
    const config = base.prepareConfig(input)
    const duration = config.params.durationSeconds
    if (typeof duration === 'number' && duration > maxDurationSeconds) {
      throw new Error(`Short test model supports at most ${maxDurationSeconds} seconds.`)
    }
    return config
  },
})

const now = '2026-01-01T00:00:00.000Z'

const image = (
  storyAssetId: string,
  refKey: string,
  mediaObjectId: string,
  isPrimary = true,
): StoryAssetImage => ({
  createdAt: now,
  id: `${refKey}_id`,
  isPrimary,
  mediaObjectId,
  refKey,
  sortOrder: 0,
  storyAssetId,
  updatedAt: now,
  variantId: `${storyAssetId}_base`,
})

const voice = (
  storyAssetId: string,
  refKey: string,
  mediaObjectId: string,
  isPrimary = true,
): StoryAssetVoice => ({
  createdAt: now,
  id: `${refKey}_id`,
  isPrimary,
  mediaObjectId,
  refKey,
  storyAssetId,
  updatedAt: now,
})

const asset = (input: {
  assetType: StoryAsset['assetType']
  description?: string
  id: string
  images?: StoryAssetImage[]
  name: string
  refKey: StoryAsset['refKey']
  variants?: StoryAssetVariant[]
  voices?: StoryAssetVoice[]
}): StoryAsset => ({
  accountId: 'account_1',
  aliases: [],
  assetType: input.assetType,
  attributes: {},
  createdAt: now,
  description: input.description,
  id: input.id,
  images: input.images ?? [],
  name: input.name,
  refKey: input.refKey,
  scope: { id: 'project_1', type: 'project' },
  updatedAt: now,
  variants: input.variants ?? [{
    accountId: 'account_1',
    createdAt: now,
    id: `${input.id}_base`,
    isDefault: true,
    refKey: `var_${input.refKey.slice(input.refKey.indexOf('_') + 1)}-base`,
    sortOrder: 0,
    stateKey: 'base',
    storyAssetId: input.id,
    title: '默认造型',
    updatedAt: now,
  }],
  voices: input.voices ?? [],
})

const variant = (
  storyAssetId: string,
  id: string,
  refKey: `var_${string}`,
  stateKey: string,
  title: string,
  isDefault = false,
): StoryAssetVariant => ({
  accountId: 'account_1',
  createdAt: now,
  id,
  isDefault,
  refKey,
  sortOrder: isDefault ? 0 : 1,
  stateKey,
  storyAssetId,
  title,
  updatedAt: now,
})

const zhAssets = () => {
  const character = asset({
    assetType: 'character',
    description: '28-year-old male, casual style.',
    id: 'asset_lihua',
    images: [image('asset_lihua', 'img_a1b2', 'media_lihua')],
    name: '李华',
    refKey: 'char_lihua',
    voices: [voice('asset_lihua', 'voice_c3d4', 'media_voice_lihua')],
  })
  const scene = asset({
    assetType: 'scene',
    id: 'asset_livingroom',
    images: [image('asset_livingroom', 'img_77ab', 'media_livingroom')],
    name: '客厅',
    refKey: 'scene_livingroom',
  })
  const prop = asset({
    assetType: 'prop',
    id: 'asset_beanbag',
    images: [image('asset_beanbag', 'img_b8e1', 'media_beanbag')],
    name: '蚕豆袋',
    refKey: 'prop_beanbag',
  })
  return { character, prop, scene, storyAssets: [character, scene, prop] }
}

const enAssets = () => {
  const character = asset({
    assetType: 'character',
    id: 'asset_lihua',
    images: [image('asset_lihua', 'img_a1b2', 'media_lihua')],
    name: 'Li Hua',
    refKey: 'char_lihua',
    voices: [voice('asset_lihua', 'voice_c3d4', 'media_voice_lihua')],
  })
  return { character, storyAssets: [character] }
}

const devProfile = (overrides: Partial<GenerationProfile['videoDefaults']> = {}): GenerationProfile => {
  const base = getDefaultGenerationProfile()
  return {
    ...base,
    imageDefaults: {
      providerName: 'dev',
      model: 'dev-image',
      params: {
        count: 1,
        size: '1024x1024',
      },
      size: '1024x1024',
    },
    videoDefaults: {
      providerName: 'dev',
      model: 'dev-video',
      resolution: '720p',
      defaultDurationSeconds: 5,
      characterImageFallback: false,
      params: {
        durationSeconds: 5,
        resolution: '720p',
      },
      ...overrides,
    },
  }
}

const compile = (input: {
  envelope: ParsedShotProduction
  locale?: 'en' | 'zh-Hans'
  modelRegistry?: CompilerModelRegistry
  profile?: GenerationProfile
  sourceText?: string
  sourceShot?: { body: string }
  storyAssets?: StoryAsset[]
}) => compileShot({
  chainKey: 'production.storyboard_to_video',
  envelope: input.envelope,
  generationProfile: input.profile ?? devProfile(),
  itemKey: 'shot-1',
  locale: input.locale ?? 'zh-Hans',
  modelRegistry: input.modelRegistry ?? new TestModelRegistry(),
  sourceText: input.sourceText ?? input.envelope.body,
  storyAssets: input.storyAssets ?? [],
  title: 'Shot 1',
  ...(input.sourceShot ? { sourceShot: input.sourceShot } : {}),
})

describe('agent compiler envelope parser', () => {
  test('prepares Seedance 2.5 plans with native ratio parameters and 30-second multimodal capabilities', () => {
    const spec = new VolcengineSeedance25Spec()
    const profile = devProfile({ providerName: spec.key.provider, model: spec.key.model, aspectRatio: 'adaptive', params: {}, defaultDurationSeconds: 5 })
    const probe = createVideoCapabilityProbe(new TestModelRegistry([new DevImageSpec(), spec]), profile)
    expect(probe.maxImages).toBe(30)
    expect(probe.canPrepareVideo({ durationSeconds: 30, mode: 'text_to_video' })).toBe(true)
    expect(probe.canPrepareVideo({ durationSeconds: 30, mode: 'reference_images', imageCount: 30, audioCount: 10 })).toBe(true)
    expect(probe.canPrepareVideo({ durationSeconds: 5, mode: 'text_to_video', audioCount: 1 })).toBe(true)
    expect(probe.canPrepareVideo({ durationSeconds: 30, mode: 'first_frame', imageCount: 1 })).toBe(true)
    expect(probe.videoTaskDraft({ durationSeconds: 30, mode: 'text_to_video', prompt: 'A forest' }).params).toMatchObject({ ratio: 'adaptive', durationSeconds: 30 })
  })

  test('parses storyboard and shot production envelopes with markdown fences', () => {
    const storyboard = parseStoryboardProtocol(`
\`\`\`text
#shot 1
duration: 3s
---
Opening hook.

#shot 2 - CTA
duration: default
---
Recommendation.
\`\`\`
`)

    expect(storyboard.ok).toBe(true)
    expect(storyboard.value?.map((shot) => [shot.index, shot.duration?.kind, shot.title])).toEqual([
      [1, 'seconds', undefined],
      [2, 'default', 'CTA'],
    ])

    const production = parseShotProductionProtocol(`
duration: 12s
aspect: 9:16
plan: i2v
---
Prompt body.
`, { requirePlan: true })

    expect(production.ok).toBe(true)
    expect(production.value).toMatchObject({
      aspect: '9:16',
      plan: 'reference_images',
    })
    expect(production.value).not.toHaveProperty('keyframe')
  })

  test('a zero-width space a relay puts before the header does not hide it', () => {
    const parsed = parseShotProductionProtocol(' \u200bduration: 5s\n---\n\u200b人物走进洗手间。')
    expect(parsed.ok).toBe(true)
    expect(parsed.value?.body).toBe('人物走进洗手间。')
    expect(parseStoryboardProtocol('\ufeff\u200b#shot 1 [sh_a001]\nduration: 4s\n---\n镜头。').ok).toBe(true)
  })

  test('splits an opening keyframe section and its stated reason out of the video body', () => {
    const parsed = parseShotProductionProtocol(`duration: 8s
keyframe: Li stands at the door while Chen sits at the desk
---
@keyframe opens the shot. Li steps in.
--- keyframe ---
Wide frame at second 0: Li in the doorway, Chen at the desk facing him.
`)
    expect(parsed.ok).toBe(true)
    expect(parsed.value?.body).toBe('@keyframe opens the shot. Li steps in.')
    expect(parsed.value?.keyframe).toEqual({
      prompt: 'Wide frame at second 0: Li in the doorway, Chen at the desk facing him.',
      reason: 'Li stands at the door while Chen sits at the desk',
    })
    // A keyframe that was announced or opened but never written is a shot without one, not a broken reply.
    for (const unwritten of ['duration: 8s\nkeyframe: why\n---\nBody only.', 'duration: 8s\n---\nBody.\n--- keyframe ---\n']) {
      const shot = parseShotProductionProtocol(unwritten)
      expect(shot.errors).toEqual([])
      expect(shot.value).not.toHaveProperty('keyframe')
      expect(shot.value?.body).toMatch(/^Body/)
    }
    // Two still sections are one still described in parts, not a broken reply.
    const twoStills = parseShotProductionProtocol('duration: 8s\n---\nBody.\n--- keyframe ---\nA.\n--- keyframe ---\nB.')
    expect(twoStills.errors).toEqual([])
    expect(twoStills.value?.keyframe?.prompt).toBe('A.\nB.')
    // An unreadable plan is no plan; only a step that needs one reports it missing.
    expect(parseShotProductionProtocol('duration: 8s\nplan: i2i+video\n---\nBody.', { requirePlan: true }).errors.map(error => error.code))
      .toEqual(['missing_plan'])
  })

  test('reads settings the way people write them and never refuses an unreadable value', () => {
    const parsed = parseShotProductionProtocol('duration: soon\n---\nBody', { requirePlan: true })
    expect(parsed.errors.map((error) => error.code)).toEqual(['missing_plan'])
    const loose = parseShotProductionProtocol('时长：5.5秒\n画幅：9：16 竖屏\n模式：i2v\n---\nBody')
    expect(loose.ok).toBe(true)
    expect(loose.value).toMatchObject({ duration: { kind: 'seconds', seconds: 6 }, aspect: '9:16', plan: 'reference_images', body: 'Body' })
    expect(parseShotProductionProtocol('duration: 5 s\naspect: wide\n---\nBody').value).toMatchObject({ duration: { kind: 'seconds', seconds: 5 } })
    expect(parseShotProductionProtocol('duration: 5 s\naspect: wide\n---\nBody').value).not.toHaveProperty('aspect')
    // Without "---" the setting lines on top are the header and the rest is the prompt.
    const bare = parseShotProductionProtocol('duration: 6s\nA worker crosses the station.')
    expect(bare.ok).toBe(true)
    expect(bare.value).toMatchObject({ duration: { kind: 'seconds', seconds: 6 }, body: 'A worker crosses the station.' })
    expect(parseShotProductionProtocol('Body with no delimiter').value?.body).toBe('Body with no delimiter')
    expect(parseShotProductionProtocol('   ').errors.map((error) => error.code)).toEqual(['missing_body'])
  })

  test('reads the envelope a reply fences and ignores the words around it', () => {
    const envelope = 'duration: 14s\nkeyframe: the opening still\n---\n@keyframe opens. The prince lifts the dome.\n--- keyframe ---\nWide low angle, the prince kneels.'
    const bare = parseShotProductionProtocol(envelope)
    const wrapped = parseShotProductionProtocol(`编译完成。当前镜头 sh_a108 共14秒，3个镜头。\n\n\`\`\`text\n${envelope}\n\`\`\`\n\n备注：台词偏紧，已按源分镜保留时长。`)
    expect(wrapped.ok).toBe(true)
    expect({ ...wrapped.value, raw: undefined }).toEqual({ ...bare.value, raw: undefined })

    // Without a fence, lines above the delimiter that are not this protocol's headers decide nothing.
    const preamble = parseShotProductionProtocol(`Here is the shot.\nnote: kept the source timing\n${envelope}`)
    expect(preamble.ok).toBe(true)
    expect(preamble.value?.duration).toEqual({ kind: 'seconds', seconds: 14 })
    expect(preamble.value?.keyframe?.reason).toBe('the opening still')
  })
})

describe('production shot duration precedence', () => {
  test('preserves the confirmed storyboard duration even when production tries to replace it', () => {
    const shot = {
      body: 'Opening hook.',
      duration: { kind: 'seconds' as const, seconds: 13 },
      index: 1,
      raw: '#shot 1\nduration: 13s\n---\nOpening hook.',
    }

    expect(mergeStoryboardDuration({
      body: 'Production prompt.',
      raw: '---\nProduction prompt.',
    }, shot).duration).toEqual({ kind: 'seconds', seconds: 13 })

    expect(mergeStoryboardDuration({
      body: 'Production prompt.',
      duration: { kind: 'seconds', seconds: 15 },
      raw: 'duration: 15s\n---\nProduction prompt.',
    }, shot).duration).toEqual({ kind: 'seconds', seconds: 13 })
  })
})

describe('asset variant image resolution', () => {
  const base = variant('asset_hero', 'variant_base', 'var_hero-base', 'base', 'Default', true)
  const wet = variant('asset_hero', 'variant_wet', 'var_hero-wet', 'wet', 'Rain Soaked')
  const formal = variant('asset_hero', 'variant_formal', 'var_hero-formal', 'formal', 'Formal Suit')
  const hero = asset({
    assetType: 'character',
    id: 'asset_hero',
    images: [
      { ...image('asset_hero', 'img_base', 'media_base'), variantId: base.id },
      { ...image('asset_hero', 'img_wet', 'media_wet'), variantId: wet.id },
      { ...image('asset_hero', 'img_formal', 'media_formal'), variantId: formal.id },
    ],
    name: 'Hero',
    refKey: 'char_hero',
    variants: [base, wet, formal],
  })

  test('uses explicit variant before the episode usage records and default', () => {
    const resolved = resolveAssetImage(hero, {
      episodeUsagesByAssetId: new Map([[hero.id, [{ variantId: formal.id }]]]),
      explicitVariantId: wet.id,
    })

    expect(resolved.variant?.id).toBe(wet.id)
    expect(resolved.image?.mediaObjectId).toBe('media_wet')
  })

  test.each(['Do not use Rain Soaked.', 'Rain Soaked is only mentioned in dialogue.', '不要战损造型。'])(
    'does not infer required state images from prose: %s', description => {
      const damaged = variant(hero.id, 'damaged', 'var_hero-damaged', 'damaged', '战损')
      const report = createCompileReport()
      const resolved = resolveReferences({
        episodeUsagesByAssetId: new Map([[hero.id, [{ variantId: formal.id }]]]),
        report, text: `Hero @char_hero enters. ${description}`,
        storyAssets: [{ ...hero, variants: [...hero.variants, damaged], images: hero.images.filter(image => image.variantId !== wet.id) }],
      })
      expect(resolved.promptRefs[0]?.source).toEqual({ type: 'media_object', mediaObjectId: 'media_formal' })
      expect(report.blockedRefs).toEqual([])
    },
  )

  test('keeps shot-specific bindings and rejects an unknown explicit variant', () => {
    const resolved = resolveAssetImage(hero, {
      episodeUsagesByAssetId: new Map([[hero.id, [{ variantId: formal.id }, { shotId: 'sh_test', variantId: wet.id }]]]),
      shotId: 'sh_test',
    })
    expect(resolved.image?.mediaObjectId).toBe('media_wet')
    expect(resolveAssetImage(hero, { explicitVariantId: 'missing' }).image).toBeUndefined()
  })

  test('uses the episode\'s single recorded state without an explicit shot state', () => {
    const resolved = resolveAssetImage(hero, {
      episodeUsagesByAssetId: new Map([[hero.id, [{ variantId: formal.id, segmentKey: '1-2' }]]]),
    })

    expect(resolved.variant?.id).toBe(formal.id)
    expect(resolved.ambiguousState).toBeUndefined()
  })

  test('several recorded states without a shot choice fall back to the first and warn, like the prompt says', () => {
    const usages = new Map([[hero.id, [{ variantId: wet.id, segmentKey: '1-1' }, { variantId: formal.id, segmentKey: '1-2' }]]])
    const resolved = resolveAssetImage(hero, { episodeUsagesByAssetId: usages })
    expect(resolved.variant?.id).toBe(wet.id)
    expect(resolved.ambiguousState).toBe(true)
    const report = createCompileReport()
    resolveReferences({ episodeUsagesByAssetId: usages, report, text: 'Hero @char_hero enters.', storyAssets: [hero] })
    expect(report.issues.map(issue => issue.code)).toEqual(['episode_state_ambiguous'])
    const explicit = createCompileReport()
    resolveReferences({ episodeUsagesByAssetId: usages, report: explicit, text: 'Hero @var_hero-formal enters.', storyAssets: [hero] })
    expect(explicit.issues).toEqual([])
  })

  test('a linked asset with no usage records uses its default state', () => {
    expect(resolveAssetImage(hero, { episodeUsagesByAssetId: new Map([[hero.id, []]]) }).variant?.id).toBe(base.id)
  })

  test('a state stands for its primary image, including when its brief has changed', () => {
    const side: StoryAsset['images'][number] = { ...image('asset_hero', 'img_side', 'media_side'), variantId: base.id, isPrimary: true, profile: { renderKey: 'side', tags: [] } }
    const front = { ...image('asset_hero', 'img_front', 'media_front'), variantId: base.id, isPrimary: false }
    const withViews = { ...hero, variants: [{ ...base, productionContext: { references: [{ renderKey: 'side', title: 'Side', description: 'Left profile' }] } }, wet, formal],
      images: [front, side] }
    expect(resolveAssetImage(withViews, {}).image?.id).toBe(side.id)
    side.profile = { renderKey: 'side', sourceRevision: 'asset-v1-outdated', tags: [] }
    expect(resolveAssetImage(withViews, {})).toMatchObject({ image: { id: side.id }, outdated: ['description'] })
  })

  test('the person\'s own picture stays the state\'s image when the description or the style changes', () => {
    const own: StoryAsset['images'][number] = { ...image('asset_hero', 'img_own', 'media_own'), variantId: base.id, isPrimary: true, supplied: true,
      profile: { sourceRevision: 'asset-v1-before-the-rewrite', styleRevision: 'style-v1-old', tags: [] } }
    const rendered = { ...image('asset_hero', 'img_rendered', 'media_rendered'), variantId: base.id, isPrimary: false }
    const withOwn = { ...hero, variants: [base, wet, formal], images: [rendered, own] }
    expect(resolveAssetImage(withOwn, {}).image?.id).toBe(own.id)
    const anchor = assetReferenceRequirements(withOwn, base)[0]!
    expect(imageMatchesAssetReference(withOwn, base, anchor, own, 'style-v1-new')).toBe(true)
    expect(imageMatchesAssetReference(withOwn, base, anchor, { ...own, supplied: false }, 'style-v1-new')).toBe(false)
  })

  test('an image made under an earlier style is still bound, with what changed said as a warning (design 35)', () => {
    const style = {
      id: 'style_test', accountId: 'account_1', scope: { id: 'project_1', type: 'project' as const },
      summary: 'Night street.', referenceNotes: [],
      image: { prompt: 'night street, low saturation', negativePrompt: 'subtitles' },
      video: { prompt: 'night street', negativePrompt: 'subtitles' },
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const earlier: StoryAsset['images'][number] = { ...image('asset_hero', 'img_earlier', 'media_earlier'), variantId: base.id, isPrimary: true,
      profile: { renderKey: 'identity_anchor', styleRevision: 'style-v1-before-signage-was-allowed', tags: [] } }
    const withEarlier = { ...hero, variants: [base, wet, formal], images: [earlier] }
    const report = createCompileReport()
    const resolved = resolveReferences({ report, styleRevision: assetStyleRevision(style.image), text: 'Hero @var_hero-base walks.', storyAssets: [withEarlier] })
    expect(resolved.promptRefs[0]?.source).toEqual({ type: 'media_object', mediaObjectId: 'media_earlier' })
    expect(resolved.promptRefs[0]?.imageOutdated).toEqual(['style'])
    expect(report.blockedRefs).toEqual([])

    const parsed = parseShotProductionProtocol('duration: 5s\n---\nHero @var_hero-base walks.')
    if (!parsed.value) throw new Error('fixture should parse')
    const result = compileShot({
      chainKey: 'production.storyboard_to_video', envelope: parsed.value, generationProfile: devProfile(), itemKey: 'shot-1', locale: 'zh-Hans',
      modelRegistry: new TestModelRegistry(), sourceText: parsed.value.body, sourceShot: { body: parsed.value.body }, storyAssets: [withEarlier], styleProfile: style, title: 'Shot 1',
    })
    const codes = result.report.issues.map(issue => issue.code)
    expect(codes).toContain('reference_image_outdated')
    expect(codes).not.toContain('reference_without_image')
    expect(result.item.nodes.at(-1)?.mediaSlots.map(slot => slot.source)).toEqual([{ mediaObjectId: 'media_earlier', type: 'media_object' }])
    expect(result.item.compileInputs?.refs).toEqual([{ ref: 'var_hero-base', media: 'media_earlier' }])
  })

  test('uses the default variant outside an episode host', () => {
    const resolved = resolveAssetImage(hero, {})

    expect(resolved.variant?.id).toBe(base.id)
    expect(resolved.image?.mediaObjectId).toBe('media_base')
  })

  test('resolves a registered variant without requiring its owner name in prose', () => {
    const withOwner = parseShotProductionProtocol('duration: 5s\n---\nHero @var_hero-wet enters.')
    const withoutOwner = parseShotProductionProtocol('duration: 5s\n---\nA silhouette @var_hero-wet enters.')
    if (!withOwner.value || !withoutOwner.value) {
      throw new Error('fixtures should parse')
    }

    const accepted = compile({ envelope: withOwner.value, locale: 'en', storyAssets: [hero] })
    const pronoun = compile({ envelope: withoutOwner.value, locale: 'en', storyAssets: [hero] })
    expect(accepted.item.nodes.at(-1)?.mediaSlots[0]?.source).toEqual({
      mediaObjectId: 'media_wet',
      type: 'media_object',
    })
    expect(pronoun.item.nodes.at(-1)?.mediaSlots[0]?.source).toEqual({ type: 'media_object', mediaObjectId: 'media_wet' })
    expect(pronoun.report.adjustments).toEqual([])
    const report = createCompileReport()
    expect(resolveReferences({ text: 'He @var_unknown enters; @var_unknown remains outside.', storyAssets: [hero], report }).promptRefs).toEqual([])
    expect(report.adjustments).toContainEqual({ code: 'unknown_reference_removed', params: { refKey: 'var_unknown' } })
    expect(report.issues).toContainEqual(expect.objectContaining({ code: 'unknown_reference', severity: 'warning', params: { refKey: 'var_unknown' } }))
    expect(report.issues.filter(issue => issue.code === 'unknown_reference')).toHaveLength(1)
  })
})

describe('asset image plan compiler', () => {
  test('chains generated variants through node output slots for continuity', () => {
    const storyAsset = asset({
      assetType: 'character',
      id: 'asset_alian',
      name: '阿莲',
      refKey: 'char_alian',
    })
    const capability = createVideoCapabilityProbe(new TestModelRegistry(), devProfile())

    const item = compileAssetImagePlan({
      asset: storyAsset,
      capability,
      locale: 'zh-Hans',
      targetVariant: storyAsset.variants[0]!,
      variants: [
        { key: 'identity_anchor', prompt: '三视图，同一角色', title: '三视图' },
        { key: 'rain_state', prompt: '夜雨状态，同一角色', title: '夜雨' },
      ],
    })

    expect(item.group?.containerType).toBe('flow_group')
    expect(item.nodes).toHaveLength(2)
    expect(item.nodes[0]?.mediaSlots).toEqual([])
    expect(item.nodes[1]?.mediaSlots).toEqual([{
      key: 'slot-image-previous-output',
      label: '阿莲',
      order: 0,
      required: true,
      slot: 'inputImages',
      source: { nodeKey: 'asset-char_alian-var_alian-base-identity_anchor', type: 'plan_node_output' },
    }])
    expect(item.edges).toEqual([{
      fromNodeKey: 'asset-char_alian-var_alian-base-identity_anchor',
      toNodeKey: 'asset-char_alian-var_alian-base-rain_state',
    }])
    const first = item.nodes[0]
    const second = item.nodes[1]
    if (first?.nodeType !== 'image_generation' || second?.nodeType !== 'image_generation') {
      throw new Error('expected image generation nodes')
    }
    expect(first.assetBinding).toMatchObject({ isPrimary: true })
    expect(second.assetBinding).toMatchObject({ isPrimary: false })
  })

  test('uses the inherited variant primary image as the input for a non-default variant', () => {
    const storyAsset = asset({
      assetType: 'character',
      id: 'asset_lihua',
      images: [image('asset_lihua', 'img_lihua', 'media_lihua')],
      name: '李华',
      refKey: 'char_lihua',
    })
    const baseVariant = storyAsset.variants[0]!
    const battleVariant = {
      ...baseVariant,
      id: 'asset_lihua_battle',
      inheritsFromVariantId: baseVariant.id,
      isDefault: false,
      refKey: 'var_lihua-battle',
      sortOrder: 1,
      stateKey: 'battle',
      title: '战斗',
    }
    storyAsset.variants.push(battleVariant)
    const capability = createVideoCapabilityProbe(new TestModelRegistry(), devProfile())

    const item = compileAssetImagePlan({
      asset: storyAsset,
      capability,
      locale: 'zh-Hans',
      targetVariant: battleVariant,
      variants: [{ key: 'battle_state', prompt: '战斗状态，同一角色', title: '战斗' }],
    })

    expect(item.group).toBeUndefined()
    expect(item.nodes).toHaveLength(1)
    expect(item.edges).toEqual([])
    const node = item.nodes[0]
    if (node?.nodeType !== 'image_generation') {
      throw new Error('expected image generation node')
    }
    expect(node.key).toBe('asset-char_lihua-var_lihua-battle-battle_state')
    expect(node.assetBinding).toMatchObject({
      isPrimary: true,
      refKey: 'char_lihua',
      storyAssetId: 'asset_lihua',
      variantId: 'asset_lihua_battle',
    })
    expect(node.mediaSlots).toEqual([{
      key: 'slot-image-existing-asset',
      label: '李华',
      order: 0,
      required: true,
      slot: 'inputImages',
      source: { mediaObjectId: 'media_lihua', type: 'media_object' },
    }])
  })

  test('a remake that keeps the picture edits the state\'s current image, stale or not, instead of drawing from words', () => {
    const storyAsset = asset({
      assetType: 'prop',
      id: 'asset_bottle',
      images: [image('asset_bottle', 'img_bottle', 'media_bottle')],
      name: '洗发水',
      refKey: 'prop_bottle',
    })
    const capability = createVideoCapabilityProbe(new TestModelRegistry(), devProfile())
    const editBase = currentReferenceImage(storyAsset, storyAsset.variants[0]!, 'object_anchor')
    expect(editBase?.mediaObjectId).toBe('media_bottle')
    const item = compileAssetImagePlan({
      asset: storyAsset, capability, locale: 'zh-Hans', force: true, editBase: editBase!,
      targetVariant: storyAsset.variants[0]!,
      variants: [{ key: 'object_anchor', prompt: '瓶身改为磨砂黑，其余保持不变', title: '磨砂黑' }],
    })
    const node = item.nodes[0]
    if (node?.nodeType !== 'image_generation') throw new Error('Expected an image node')
    expect(node.mediaSlots).toEqual([expect.objectContaining({ key: 'slot-image-edit-base', slot: 'inputImages', source: { mediaObjectId: 'media_bottle', type: 'media_object' } })])
    expect(item.report.issues).toEqual([])
  })

  test('links a missing state to the base node planned in the same run and persists image semantics', () => {
    const storyAsset = asset({
      assetType: 'character',
      id: 'asset_rongdai',
      name: '容黛',
      refKey: 'char_1',
    })
    const baseVariant = storyAsset.variants[0]!
    const modernVariant = variant(
      storyAsset.id,
      'variant_rongdai_modern',
      'var_1-modern',
      'modern',
      '现代便装',
    )
    modernVariant.inheritsFromVariantId = baseVariant.id
    storyAsset.variants.push(modernVariant)
    const capability = createVideoCapabilityProbe(new TestModelRegistry(), devProfile())
    const inheritedSourceNodeKey = 'asset-char_1-var_1-base-identity_anchor'

    const item = compileAssetImagePlan({
      asset: storyAsset,
      capability,
      inheritedSourceNodeKey,
      locale: 'zh-Hans',
      targetVariant: modernVariant,
      variants: [{
        key: 'modern_state',
        prompt: '在同一身份基础上改为现代都市日常便装',
        tags: ['daily'],
        title: '现代便装',
      }],
    })

    expect(item.status).toBe('planned')
    expect(item.report.issues.some((issue) => issue.code === 'variant_source_image_missing')).toBe(false)
    expect(item.edges).toEqual([{
      fromNodeKey: inheritedSourceNodeKey,
      toNodeKey: 'asset-char_1-var_1-modern-modern_state',
    }])
    const node = item.nodes[0]
    if (node?.nodeType !== 'image_generation') throw new Error('expected image generation node')
    expect(node.mediaSlots[0]?.source).toEqual({ nodeKey: inheritedSourceNodeKey, type: 'plan_node_output' })
    expect(node.assetBinding?.profile).toMatchObject({
      tags: ['daily'],
    })
  })
})

describe('agent compiler phases', () => {
  test('does not inject audio generation when the selected model declares no such default', () => {
    const capability = createVideoCapabilityProbe(new TestModelRegistry(), devProfile())
    const draft = capability.videoTaskDraft({
      durationSeconds: 5,
      mode: 'text_to_video',
      prompt: 'A silent test shot.',
    })

    expect(Object.hasOwn(draft.params, 'generateAudio')).toBe(false)
  })

  test('compiles the worked example in zh-Hans', () => {
    const { storyAssets } = zhAssets()
    const parsed = parseShotProductionProtocol(`duration: 15s
---
【第①段 0-3秒】🎥 李华 @img_a1b2 手持手机自拍，斜靠在沙发上，
背景是亮着的电视 @img_77ab，手里拿着一把蚕豆 @img_b8e1，有点慌乱感
🎙️ 口播(李华 @voice_c3d4)：（边嚼边说）"我就说……追个剧怎么把这一袋全嗑完了……"
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const result = compile({ envelope: parsed.value, storyAssets })
    const video = result.item.nodes[0]

    expect(result.item.status).toBe('planned')
    expect(result.report.mode).toBe('reference_images')
    expect(result.report.durationSeconds).toBe(15)
    expect(video?.prompt).toContain('李华(图1)手持手机自拍')
    expect(video?.prompt).toContain('电视(图2)')
    expect(video?.prompt).toContain('蚕豆(图3)')
    expect(video?.prompt).toContain('口播(李华，声音参考音频1)')
    expect(video?.mediaSlots.map((slot) => [slot.key, slot.slot, slot.source])).toEqual([
      ['slot-image-1', 'referenceImages', { mediaObjectId: 'media_lihua', type: 'media_object' }],
      ['slot-image-2', 'referenceImages', { mediaObjectId: 'media_livingroom', type: 'media_object' }],
      ['slot-image-3', 'referenceImages', { mediaObjectId: 'media_beanbag', type: 'media_object' }],
      ['slot-audio-1', 'referenceAudios', { mediaObjectId: 'media_voice_lihua', type: 'media_object' }],
    ])
    expect(video?.promptMentions).toEqual([
      { slotItemKey: 'slot-image-1', token: '图1' },
      { slotItemKey: 'slot-image-2', token: '图2' },
      { slotItemKey: 'slot-image-3', token: '图3' },
      { slotItemKey: 'slot-audio-1', token: '音频1' },
    ])
  })

  test('renders the same references in English locale', () => {
    const { storyAssets } = enAssets()
    const parsed = parseShotProductionProtocol(`duration: 8s
---
Li Hua @img_a1b2 holds the phone for a selfie.
Dialogue(Li Hua @voice_c3d4): "I finished the whole bag."
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const result = compile({ envelope: parsed.value, locale: 'en', storyAssets })
    const video = result.item.nodes[0]

    expect(video?.prompt).toContain('Li Hua (image1) holds the phone')
    expect(video?.prompt).toContain('Dialogue(Li Hua, voice ref audio1)')
    expect(video?.promptMentions).toContainEqual({ slotItemKey: 'slot-image-1', token: 'image1' })
    expect(video?.promptMentions).toContainEqual({ slotItemKey: 'slot-audio-1', token: 'audio1' })
  })

  test('uses generation profile video aspect ratio instead of model envelope aspect', () => {
    const parsed = parseShotProductionProtocol(`duration: 12s
aspect: 9:16
---
Simple text prompt.
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const profile = devProfile({
      aspectRatio: '16:9',
      defaultDurationSeconds: 12,
      model: 'doubao-seedance-2-0-260128',
      params: {
        durationSeconds: 12,
        resolution: '720p',
        ratio: '16:9',
      },
      providerName: 'volcengine',
      resolution: '720p',
    })
    const result = compileShot({
      chainKey: 'production.storyboard_to_video',
      envelope: parsed.value,
      generationProfile: profile,
      itemKey: 'shot-1',
      locale: 'en',
      modelRegistry: new TestModelRegistry([new DevImageSpec(), new VolcengineSeedanceSpec()]),
      sourceText: parsed.value.body,
      storyAssets: [],
      title: 'Shot 1',
    })
    const video = result.item.nodes[0]
    if (video?.nodeType !== 'video_generation') {
      throw new Error('expected video generation node')
    }

    expect(video.taskDraft?.params).toMatchObject({
      generateAudio: true,
      ratio: '16:9',
    })
    expect(video.taskDraft?.params.ratio).not.toBe('9:16')

    const optedOut = compileShot({
      chainKey: 'production.storyboard_to_video',
      envelope: parsed.value,
      generationProfile: {
        ...profile,
        videoDefaults: {
          ...profile.videoDefaults,
          generateAudio: false,
        },
      },
      itemKey: 'shot-2',
      locale: 'en',
      modelRegistry: new TestModelRegistry([new DevImageSpec(), new VolcengineSeedanceSpec()]),
      sourceText: parsed.value.body,
      storyAssets: [],
      title: 'Shot 2',
    })
    const optedOutVideo = optedOut.item.nodes[0]
    expect(optedOutVideo?.taskDraft?.params.generateAudio).toBe(false)
  })

  test('a bound reference clip becomes the video\'s reference video and reads as its token', () => {
    const spec = (videos: number) => withCapabilities(new DevVideoSpec(), {
      media: { referenceAudios: { max: 3 }, referenceImages: { max: 9 }, ...(videos ? { referenceVideos: { max: videos } } : {}) },
      output: { video: true },
    })
    const parsed = parseShotProductionProtocol(`duration: 5s
---
The courier walks to the counter, camera as in @upload_ref-r1-r2, holding @upload_1.
`)
    if (!parsed.value) throw new Error('fixture should parse')
    const compile = (videos: number, locale: 'en' | 'zh-Hans' = 'en') => compileShot({
      chainKey: 'production.storyboard_to_video', envelope: parsed.value!, generationProfile: devProfile(), itemKey: 'shot-1', locale,
      modelRegistry: new TestModelRegistry([new DevImageSpec(), spec(videos)]), sourceText: parsed.value!.body, storyAssets: [], title: 'Shot 1',
      uploads: [
        { kind: 'image', mediaObjectId: 'media_letter', refKey: 'upload_1' },
        { kind: 'video', mediaObjectId: 'media_clip', refKey: 'upload_ref-r1-r2', label: 'reference R1-R2' },
      ],
    })
    const video = compile(1).item.nodes.find(node => node.nodeType === 'video_generation')
    expect(video?.mediaSlots.map(slot => [slot.slot, slot.source])).toEqual([
      ['referenceImages', { mediaObjectId: 'media_letter', type: 'media_object' }],
      ['referenceVideos', { mediaObjectId: 'media_clip', type: 'media_object' }],
    ])
    expect(video?.prompt).toContain('camera as in (reference video1)')
    expect(video?.prompt).not.toContain('@upload_ref')
    expect(video?.promptMentions).toContainEqual({ slotItemKey: 'slot-video-1', token: 'video1' })
    expect(compile(1, 'zh-Hans').item.nodes.find(node => node.nodeType === 'video_generation')?.prompt).toContain('（参考视频1）')
    // A model without video inputs: the clip is left out of the slots and the prompt alike.
    const without = compile(0).item.nodes.find(node => node.nodeType === 'video_generation')
    expect(without?.mediaSlots.some(slot => slot.slot === 'referenceVideos')).toBe(false)
    expect(without?.prompt).not.toContain('upload_ref')
  })

  test('removes unknown refs and truncates refs beyond model caps', () => {
    const nineImageVideoSpec = withCapabilities(
      new DevVideoSpec(),
      {
        media: {
          referenceAudios: { max: 16 },
          referenceImages: { max: 9 },
          referenceVideos: { max: 16 },
        },
        output: {
          video: true,
        },
      },
    )
    const storyAssets = Array.from({ length: 10 }, (_unused, index) => {
      const id = `asset_${index}`
      return asset({
        assetType: 'prop',
        id,
        images: [image(id, `img_${index + 1}`, `media_${index + 1}`)],
        name: `Prop ${index + 1}`,
        refKey: `prop_${index + 1}`,
      })
    })
    const prompt = `${storyAssets.map((item) => `${item.name} @${item.images[0]?.refKey}`).join(' ')} @img_missing`
    const parsed = parseShotProductionProtocol(`duration: 5s
---
${prompt}
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const result = compileShot({
      chainKey: 'production.storyboard_to_video',
      envelope: parsed.value,
      generationProfile: devProfile(),
      itemKey: 'shot-1',
      locale: 'zh-Hans',
      modelRegistry: new TestModelRegistry([new DevImageSpec(), nineImageVideoSpec]),
      sourceText: parsed.value.body,
      storyAssets,
      title: 'Shot 1',
    })
    const video = result.item.nodes[0]

    expect(video?.mediaSlots.filter((slot) => slot.slot === 'referenceImages')).toHaveLength(9)
    expect(result.report.adjustments).toContainEqual({
      code: 'unknown_reference_removed',
      params: { refKey: 'img_missing' },
    })
    expect(result.report.issues).toContainEqual(expect.objectContaining({
      code: 'unknown_reference',
      severity: 'warning',
      params: { refKey: 'img_missing' },
    }))
    expect(result.item.status).not.toBe('failed')
    expect(result.report.adjustments).toContainEqual({
      code: 'reference_cap_truncated',
      params: { refKey: 'img_10' },
    })
  })

  test('does not inject voice when a speaker has no voice asset', () => {
    const character = asset({
      assetType: 'character',
      id: 'asset_speaker',
      images: [image('asset_speaker', 'img_speaker', 'media_speaker')],
      name: 'Speaker',
      refKey: 'char_speaker',
    })
    const parsed = parseShotProductionProtocol(`duration: 5s
---
Dialogue(Speaker @char_speaker): "No voice reference exists."
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const result = compile({ envelope: parsed.value, locale: 'en', storyAssets: [character] })
    const video = result.item.nodes[0]

    expect(video?.prompt).toContain('Speaker (image1)')
    expect(video?.prompt).not.toContain('voice ref audio')
    expect(video?.mediaSlots.map((slot) => slot.slot)).toEqual(['referenceImages'])
  })

  test('plain names and dialogue labels never bind media or create missing-image blockers', () => {
    const { storyAssets } = zhAssets()
    const missing = asset({ assetType: 'character', id: 'missing', name: '王严', refKey: 'char_wang' })
    const body = '不要旁白(李华)。对白(李华)也不需要声音参考。全班学生留在画外。台词提及王严但他不出镜。'
    const report = createCompileReport()
    const result = resolveReferences({ text: body, storyAssets: [...storyAssets, missing], report })
    expect(result.text).toBe(body)
    expect(result.promptRefs).toEqual([])
    expect(report.blockedRefs).toEqual([])
    const explicit = resolveReferences({ text: `${body} @voice_c3d4`, storyAssets, report: createCompileReport() })
    expect(explicit.promptRefs.map(ref => ref.kind)).toEqual(['audio'])
    expect(explicit.promptRefs[0]?.source).toEqual({ type: 'media_object', mediaObjectId: 'media_voice_lihua' })
  })

  test('an omitted source visual ref is diagnostic only and leaves creative output runnable', () => {
    const worker = asset({
      assetType: 'character',
      id: 'asset_worker',
      images: [image('asset_worker', 'img_worker', 'media_worker')],
      name: 'Worker',
      refKey: 'char_worker',
    })
    const parsed = parseShotProductionProtocol('duration: 5s\n---\nA worker crosses the station.')
    if (!parsed.value) throw new Error('fixture should parse')
    const result = compile({
      envelope: parsed.value,
      sourceText: '年轻上班族@char_worker 走过候车区。',
      storyAssets: [worker],
    })
    expect(result.item.status).toBe('planned')
    expect(result.report.issues).toContainEqual(expect.objectContaining({
      code: 'source_reference_omitted',
      severity: 'warning',
      params: { refKey: 'char_worker' },
    }))
  })

  test('a stale source ref is reported but never fails the shot', () => {
    const parsed = parseShotProductionProtocol('duration: 5s\n---\nA worker crosses the station.')
    if (!parsed.value) throw new Error('fixture should parse')
    const result = compile({
      envelope: parsed.value,
      sourceText: '年轻上班族@char_missing 走过候车区。',
    })
    expect(result.item.status).not.toBe('failed')
    expect(result.report.issues).toContainEqual(expect.objectContaining({ code: 'source_reference_stale', severity: 'warning', params: { refKey: 'char_missing' } }))
  })

  test('a hallucinated ref in the generated prompt is dropped with a warning and the shot still compiles', () => {
    const parsed = parseShotProductionProtocol('duration: 5s\n---\nA worker @char_ghost crosses the station.')
    if (!parsed.value) throw new Error('fixture should parse')
    const result = compile({ envelope: parsed.value, sourceText: 'A worker crosses the station.' })
    expect(result.item.status).not.toBe('failed')
    expect(result.report.issues).toContainEqual(expect.objectContaining({ code: 'unknown_reference', severity: 'warning', params: { refKey: 'char_ghost' } }))
    expect(result.item.nodes.at(-1)?.prompt ?? '').not.toContain('@char_ghost')
  })

  test('a more specific ref for the same asset is not reported as omitted', () => {
    const worker = asset({
      assetType: 'character',
      id: 'asset_worker',
      images: [image('asset_worker', 'img_worker', 'media_worker')],
      name: 'Worker',
      refKey: 'char_worker',
    })
    const parsed = parseShotProductionProtocol('duration: 5s\n---\nA worker crosses the station @var_worker-base.')
    if (!parsed.value) throw new Error('fixture should parse')
    const result = compile({
      envelope: parsed.value,
      sourceText: 'Worker @char_worker crosses the station.',
      storyAssets: [worker],
    })
    expect(result.item.status).toBe('planned')
    expect(result.report.issues.some(issue => issue.code === 'source_reference_omitted')).toBe(false)
  })

  test('an asset without an image takes no image slot: the shot runs from its words and says so', () => {
    const character = asset({
      assetType: 'character',
      id: 'asset_missing_image',
      name: 'Missing Image',
      refKey: 'char_missing',
    })
    const parsed = parseShotProductionProtocol(`duration: 5s
---
Missing Image @char_missing enters the room.
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const profile = devProfile({ characterImageFallback: true })
    const input = { envelope: parsed.value, locale: 'en' as const, storyAssets: [character], sourceShot: { body: 'Missing Image enters the room.' } }
    const result = compile({ ...input, profile: shotCompilationProfile(profile, true) })
    expect(result.item.nodes.map(node => node.nodeType)).toEqual(['video_generation'])
    expect(shotCompilationProfile(profile, false)).toBe(profile)
    expect(compile({ ...input, profile }).item.nodes.some(node => node.nodeType === 'image_generation')).toBe(true)
    const video = result.item.nodes[0]

    expect(result.item.status).toBe('planned')
    expect(result.report.blockedRefs).toEqual([])
    expect(video?.mediaSlots).toEqual([])
    expect(video?.prompt).toContain('Missing Image enters the room.')
    expect(video?.prompt).not.toContain('@char_missing')
    expect(result.report.mode).toBe('text_to_video')
    expect(result.report.issues).toContainEqual(expect.objectContaining({ code: 'reference_without_image', severity: 'warning' }))
    expect(result.item.compileInputs?.refs).toContainEqual({ ref: 'char_missing', media: NO_IMAGE_MEDIA })
  })

  test('an imageless asset never shifts the numbering of the images that exist', () => {
    const character = asset({ assetType: 'character', id: 'asset_lin', name: '林岚', refKey: 'char_lin' })
    const scene = asset({ assetType: 'scene', id: 'asset_station', images: [image('asset_station', 'img_station', 'media_station')], name: '站台', refKey: 'scene_station' })
    const parsed = parseShotProductionProtocol('duration: 5s\n---\n林岚@char_lin 走进站台@scene_station。')
    if (!parsed.value) throw new Error('fixture should parse')
    const result = compile({ envelope: parsed.value, locale: 'zh-Hans', storyAssets: [character, scene] })
    const video = result.item.nodes.at(-1)
    expect(video?.mediaSlots.map(slot => slot.source)).toEqual([{ type: 'media_object', mediaObjectId: 'media_station' }])
    expect(video?.prompt).toContain('林岚走进站台(图1)')
    expect(video?.prompt).not.toContain('图2')
  })

  test('uses generative character fallback when enabled', () => {
    const character = asset({
      assetType: 'character',
      description: 'A determined founder in a navy jacket.',
      id: 'asset_founder',
      name: 'Founder',
      refKey: 'char_founder',
    })
    const parsed = parseShotProductionProtocol(`duration: 5s
---
Founder @char_founder looks into the camera.
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const result = compile({
      envelope: parsed.value,
      locale: 'en',
      profile: devProfile({
        characterImageFallback: true,
        defaultDurationSeconds: 5,
        params: {
          durationSeconds: 5,
          resolution: '720p',
        },
        providerName: 'dev',
        model: 'dev-video',
        resolution: '720p',
      }),
      storyAssets: [character],
    })

    expect(result.item.status).toBe('planned')
    expect(result.item.nodes.map((node) => node.nodeType)).toEqual(['image_generation', 'video_generation'])
    expect(result.item.edges).toEqual([{ fromNodeKey: 'fallback-image-char_founder', toNodeKey: 'shot-1-video' }])
    expect(result.item.nodes[0]?.prompt).toContain('Founder')
    expect(result.item.nodes[1]?.mediaSlots[0]?.source).toEqual({
      nodeKey: 'fallback-image-char_founder',
      type: 'plan_node_output',
    })
  })

  test('creates one image node per imageless character in generative fallback', () => {
    const founder = asset({
      assetType: 'character',
      description: 'A determined founder in a navy jacket.',
      id: 'asset_founder',
      name: 'Founder',
      refKey: 'char_founder',
    })
    const rival = asset({
      assetType: 'character',
      description: 'A skeptical rival investor.',
      id: 'asset_rival',
      name: 'Rival',
      refKey: 'char_rival',
    })
    const parsed = parseShotProductionProtocol(`duration: 5s
---
Founder @char_founder argues with Rival @char_rival across the table.
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const result = compile({
      envelope: parsed.value,
      locale: 'en',
      profile: devProfile({ characterImageFallback: true }),
      storyAssets: [founder, rival],
    })
    const imageNodes = result.item.nodes.filter((node) => node.nodeType === 'image_generation')
    const videoNode = result.item.nodes.find((node) => node.nodeType === 'video_generation')

    expect(result.item.status).toBe('planned')
    expect(imageNodes.map((node) => node.key).sort()).toEqual([
      'fallback-image-char_founder',
      'fallback-image-char_rival',
    ])
    expect(imageNodes.find((node) => node.key.endsWith('char_founder'))?.prompt).toContain('Founder')
    expect(imageNodes.find((node) => node.key.endsWith('char_rival'))?.prompt).toContain('Rival')
    expect(videoNode?.mediaSlots.map((slot) => slot.source)).toEqual([
      { nodeKey: 'fallback-image-char_founder', type: 'plan_node_output' },
      { nodeKey: 'fallback-image-char_rival', type: 'plan_node_output' },
    ])
    expect(result.item.edges).toHaveLength(2)
  })

  test('deduplicates generalized asset fallback nodes across a storyboard run and keeps variant bindings', () => {
    const character = asset({
      assetType: 'character',
      description: 'A field reporter.',
      id: 'asset_reporter',
      name: 'Reporter',
      refKey: 'char_reporter',
    })
    const scene = asset({
      assetType: 'scene',
      description: 'A rain-soaked plaza.',
      id: 'asset_plaza',
      name: 'Plaza',
      refKey: 'scene_plaza',
    })
    const prop = asset({
      assetType: 'prop',
      description: 'A red umbrella.',
      id: 'asset_umbrella',
      name: 'Umbrella',
      refKey: 'prop_umbrella',
    })
    const parsed = parseShotProductionProtocol(`duration: 5s
---
Reporter @char_reporter crosses Plaza @scene_plaza with Umbrella @prop_umbrella.
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }
    const fallbackNodeByRefKey = new Map<string, string>()
    const first = compileShot({
      chainKey: 'production.storyboard_to_video',
      envelope: parsed.value,
      fallbackNodeByRefKey,
      generationProfile: devProfile({ characterImageFallback: true }),
      itemKey: 'shot-1',
      locale: 'en',
      modelRegistry: new TestModelRegistry(),
      sourceText: parsed.value.body,
      storyAssets: [character, scene, prop],
      title: 'Shot 1',
    })
    const second = compileShot({
      chainKey: 'production.storyboard_to_video',
      envelope: parsed.value,
      fallbackNodeByRefKey,
      generationProfile: devProfile({ characterImageFallback: true }),
      itemKey: 'shot-2',
      locale: 'en',
      modelRegistry: new TestModelRegistry(),
      sourceText: parsed.value.body,
      storyAssets: [character, scene, prop],
      title: 'Shot 2',
    })
    const firstFallbacks = first.item.nodes.filter((node) => node.nodeType === 'image_generation')
    const secondFallbacks = second.item.nodes.filter((node) => node.nodeType === 'image_generation')

    expect(firstFallbacks).toHaveLength(3)
    expect(firstFallbacks.map((node) => node.assetBinding?.variantId).sort()).toEqual([
      character.variants[0]?.id,
      prop.variants[0]?.id,
      scene.variants[0]?.id,
    ].sort())
    expect(secondFallbacks).toHaveLength(0)
    expect(second.item.nodes.find((node) => node.nodeType === 'video_generation')?.mediaSlots.map((slot) => slot.source))
      .toEqual([
        { nodeKey: 'fallback-image-char_reporter', type: 'plan_node_output' },
        { nodeKey: 'fallback-image-scene_plaza', type: 'plan_node_output' },
        { nodeKey: 'fallback-image-prop_umbrella', type: 'plan_node_output' },
      ])
  })

  test('preserves Seedream size for generated character fallback image tasks', () => {
    const founder = asset({
      assetType: 'character',
      description: 'A determined founder in a navy jacket.',
      id: 'asset_founder',
      name: 'Founder',
      refKey: 'char_founder',
    })
    const parsed = parseShotProductionProtocol(`duration: 5s
---
Founder @char_founder looks into the camera.
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const base = getDefaultGenerationProfile()
    const result = compile({
      envelope: parsed.value,
      locale: 'en',
      profile: {
        ...base,
        imageDefaults: {
          ...base.imageDefaults,
          aspectRatio: '16:9',
          resolution: '2848x1600',
          params: {
            count: 1,
            size: '2048x2048',
          },
          size: '2048x2048',
        },
        videoDefaults: {
          ...base.videoDefaults,
          characterImageFallback: true,
        },
      },
      modelRegistry: new TestModelRegistry([new VolcengineSeedreamProSpec(), new VolcengineSeedanceSpec()]),
      storyAssets: [founder],
    })
    const imageNode = result.item.nodes.find((node) => node.nodeType === 'image_generation')

    expect(result.item.status).toBe('planned')
    expect(imageNode?.taskDraft.params.size).toBe('2048x2048')
    expect(imageNode?.taskDraft.params).not.toHaveProperty('aspectRatio')
    expect(imageNode?.taskDraft.params).not.toHaveProperty('imageSize')
    expect(imageNode?.taskDraft.params).not.toHaveProperty('resolution')
  })

  test('compiles a keyframe into an image node from its own refs, read by the video as image 1', () => {
    const parsed = parseShotProductionProtocol(`duration: 5s
plan: i2v
keyframe: the courier hands over the letter across the counter
---
@keyframe is the opening composition. The courier slides @upload_2 forward.
--- keyframe ---
Second 0, medium wide: the post room @upload_1, the courier behind the counter holding @upload_2.
`, { requirePlan: true })
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const result = compileShot({
      chainKey: 'production.single_shot',
      envelope: parsed.value,
      generationProfile: devProfile(),
      itemKey: 'single',
      locale: 'en',
      modelRegistry: new TestModelRegistry(),
      sourceText: parsed.value.body,
      storyAssets: [],
      styleProfile: {
        id: 'style_test', accountId: 'account_1', scope: { id: 'project_1', type: 'project' },
        summary: 'Painted world.', referenceNotes: [],
        image: { prompt: 'painted materials, clear silhouette', negativePrompt: 'plastic texture' },
        video: { prompt: 'painted materials, continuous lighting', negativePrompt: 'exposure pumping' },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      },
      title: 'Single shot',
      uploads: [
        { kind: 'image', mediaObjectId: 'media_room', refKey: 'upload_1' },
        { kind: 'image', mediaObjectId: 'media_letter', refKey: 'upload_2' },
      ],
    })
    const [keyframeNode, videoNode] = result.item.nodes

    expect(result.item.nodes.map(node => [node.key, node.nodeType])).toEqual([
      ['single-keyframe', 'image_generation'],
      ['single-video', 'video_generation'],
    ])
    expect(result.report.mode).toBe('reference_images')
    expect(result.report.keyframe).toEqual({ reason: 'the courier hands over the letter across the counter' })
    expect(keyframeNode?.title).toBe('Keyframe · Single shot')
    expect(keyframeNode?.mediaSlots.map(slot => [slot.slot, slot.source])).toEqual([
      ['inputImages', { mediaObjectId: 'media_room', type: 'media_object' }],
      ['inputImages', { mediaObjectId: 'media_letter', type: 'media_object' }],
    ])
    expect(keyframeNode?.prompt).toContain('the post room(image1)')
    expect(keyframeNode?.prompt).toContain('Style: painted materials, clear silhouette')
    expect(keyframeNode?.prompt).not.toContain('slides')
    expect(videoNode?.mediaSlots.map(slot => [slot.slot, slot.source])).toEqual([
      ['referenceImages', { nodeKey: 'single-keyframe', type: 'plan_node_output' }],
      ['referenceImages', { mediaObjectId: 'media_letter', type: 'media_object' }],
    ])
    expect(videoNode?.prompt).toContain('(image1) is the opening composition')
    expect(videoNode?.prompt).toContain('slides(image2) forward')
    expect(videoNode?.prompt).not.toContain('Second 0')
    expect(videoNode?.prompt).not.toContain('clear silhouette')
    expect(result.item.edges).toEqual([{ fromNodeKey: 'single-keyframe', toNodeKey: 'single-video' }])
  })

  test('compiles a keyframe for an image model that rejects an empty prompt, and states the frame only when the image would not draw it', () => {
    const parsed = parseShotProductionProtocol(`duration: 5s
---
@keyframe 起幅，小王子托起玻璃罩。
--- keyframe ---
全景低机位，小王子蹲在草地中央，双手托起玻璃罩。
`)
    if (!parsed.value) throw new Error('fixture should parse')
    const pro = new VolcengineSeedreamProSpec()
    const base = getDefaultGenerationProfile()
    const keyframePrompt = (size: string) => {
      const profile: GenerationProfile = {
        ...base,
        imageDefaults: { providerName: pro.key.provider, model: pro.key.model, size, params: { size, count: 1, background: 'opaque', layerDecomposition: false } },
        videoDefaults: { ...base.videoDefaults, aspectRatio: '16:9', characterImageFallback: false },
      }
      const registry = new TestModelRegistry([pro, new VolcengineSeedanceSpec()])
      expect(createVideoCapabilityProbe(registry, profile).imageDrawsVideoFrame).toBe(size === '2816x1584')
      const result = compile({ envelope: parsed.value!, modelRegistry: registry, profile })
      expect(result.item.status).toBe('planned')
      const node = result.item.nodes.find(node => node.key === 'shot-1-keyframe')
      expect(node?.taskDraft?.params.size).toBe(size)
      return node?.prompt ?? ''
    }
    expect(keyframePrompt('2816x1584')).not.toContain('画幅')
    expect(keyframePrompt('2048x2048')).toContain('画幅：16:9。')
  })

  test('every registered image and video model answers the capability questions without a failed probe', () => {
    const registry = registerTaskModels(new ModelRegistry())
    const base = getDefaultGenerationProfile()
    const images = registry.list().filter(spec => spec.key.kind === 'image_generation')
    const videos = registry.list().filter(spec => spec.key.kind === 'video_generation')
    expect(images.length).toBeGreaterThan(0)
    expect(videos.length).toBeGreaterThan(0)
    for (const image of images) for (const video of videos) {
      const profile: GenerationProfile = {
        ...base,
        imageDefaults: { providerName: image.key.provider, model: image.key.model, params: { ...image.publicDescriptor?.defaults } },
        videoDefaults: { ...base.videoDefaults, providerName: video.key.provider, model: video.key.model, params: { ...video.publicDescriptor?.defaults }, aspectRatio: '16:9' },
      }
      const label = `${image.key.model} + ${video.key.model}`
      // A probe that throws would take a whole compile down with it; one that cannot tell says so.
      const probe = (() => { try { return createVideoCapabilityProbe(registry, profile) } catch (error) { throw new Error(`${label}: ${String(error)}`) } })()
      expect(typeof probe.imageDrawsVideoFrame, label).toBe('boolean')
      expect(probe.imageTaskDraft({ prompt: 'A still.', aspectRatio: '16:9' }).prompt, label).toBe('A still.')
    }
  })

  test('names an unnamed keyframe for the video, drops a stray @keyframe, and keeps it as the first frame of a first-frame model', () => {
    const compile = (text: string, registry = new TestModelRegistry()) => {
      const parsed = parseShotProductionProtocol(text)
      if (!parsed.value) throw new Error('fixture should parse')
      return compileShot({ chainKey: 'production.storyboard_to_video', envelope: parsed.value, generationProfile: devProfile(),
        itemKey: 'shot-1', locale: 'zh-Hans', modelRegistry: registry, sourceText: parsed.value.body, storyAssets: zhAssets().storyAssets, title: '镜头 1' })
    }
    const unnamed = compile(`duration: 5s
---
李华 @img_a1b2 推门进来。
--- keyframe ---
第 0 秒：李华 @img_a1b2 站在门口，电视 @img_77ab 在画面右侧。
`)
    const video = unnamed.item.nodes.find(node => node.nodeType === 'video_generation')
    expect(video?.prompt.startsWith('(图1)是本镜的起幅构图')).toBe(true)
    expect(unnamed.report.keyframe).toEqual({})
    expect(unnamed.item.nodes.find(node => node.key === 'shot-1-keyframe')?.prompt).toContain('李华(图1)站在门口')

    const stray = compile(`duration: 5s
---
@keyframe 李华 @img_a1b2 推门进来。
`)
    expect(stray.item.nodes.map(node => node.nodeType)).toEqual(['video_generation'])
    expect(stray.item.nodes[0]?.prompt).not.toContain('@keyframe')
    expect(stray.report.keyframe).toBeUndefined()

    const firstFrameOnly = compile(`duration: 5s
---
@keyframe 起幅，李华 @img_a1b2 推门进来。
--- keyframe ---
第 0 秒：李华 @img_a1b2 站在门口。
`, new TestModelRegistry([new DevImageSpec(), withCapabilities(new DevVideoSpec(), { media: { firstFrame: true }, output: { video: true } })]))
    expect(firstFrameOnly.report.mode).toBe('first_frame')
    expect(firstFrameOnly.item.nodes.find(node => node.nodeType === 'video_generation')?.mediaSlots.map(slot => [slot.slot, slot.source]))
      .toEqual([['firstFrame', { nodeKey: 'shot-1-keyframe', type: 'plan_node_output' }]])
  })

  test('one image takes one slot even when two refs name it', () => {
    const { storyAssets } = zhAssets()
    const report = createCompileReport()
    const primary = storyAssets.flatMap(asset => asset.images).find(image => image.refKey === 'img_a1b2')!
    const owner = storyAssets.find(asset => asset.images.includes(primary))!
    const resolved = resolveReferences({ text: `${owner.name} @${owner.refKey} 与 @img_a1b2 同框。`, storyAssets, report })
    const sameMedia = resolved.promptRefs.filter(ref => ref.source.type === 'media_object' && ref.source.mediaObjectId === primary.mediaObjectId)
    expect(sameMedia).toHaveLength(1)
    expect(resolved.text).not.toContain('@img_a1b2')
    expect(report.adjustments).toContainEqual({ code: 'duplicate_reference_merged', params: { refKey: 'img_a1b2' } })
  })

  test('falls back from reference images to first frame when reference images are unsupported', () => {
    const firstFrameOnlyVideoSpec = withCapabilities(
      new DevVideoSpec(),
      {
        media: {
          firstFrame: true,
        },
        output: {
          video: true,
        },
      },
    )
    const registry = new TestModelRegistry([new DevImageSpec(), firstFrameOnlyVideoSpec])
    const { storyAssets } = zhAssets()
    const parsed = parseShotProductionProtocol(`duration: 5s
---
李华 @img_a1b2 看向电视 @img_77ab。
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const result = compileShot({
      chainKey: 'production.storyboard_to_video',
      envelope: parsed.value,
      generationProfile: devProfile(),
      itemKey: 'shot-1',
      locale: 'zh-Hans',
      modelRegistry: registry,
      sourceText: parsed.value.body,
      storyAssets,
      title: 'Shot 1',
    })

    expect(result.report.mode).toBe('first_frame')
    expect(result.report.adjustments).toContainEqual({
      code: 'mode_fallback',
      params: { from: 'reference_images', to: 'first_frame' },
    })
    expect(result.item.nodes[0]?.mediaSlots.map((slot) => slot.slot)).toEqual(['firstFrame'])
  })

  test('the clip lengths a model offers are read from the model itself', () => {
    const range = (spec: ModelSpec) => createVideoCapabilityProbe(new TestModelRegistry([new DevImageSpec(), spec]), devProfile()).durationRange()
    expect(range(withMaxDuration(new DevVideoSpec(), 6))?.max).toBe(6)
    const seedance = createVideoCapabilityProbe(registerTaskModels(new ModelRegistry()), { ...devProfile(), videoDefaults: { ...getDefaultGenerationProfile().videoDefaults } }).durationRange()
    // A real model: shots shorter than its minimum cannot be rendered as written.
    expect(seedance?.min).toBeGreaterThan(1)
    expect(seedance!.max).toBeGreaterThanOrEqual(seedance!.min)
  })

  test('clamps invalid requested duration through the model spec', () => {
    const parsed = parseShotProductionProtocol(`duration: 121s
---
Simple text prompt.
`)
    if (!parsed.value) {
      throw new Error('fixture should parse')
    }

    const result = compileShot({
      chainKey: 'production.storyboard_to_video',
      envelope: parsed.value,
      generationProfile: devProfile(),
      itemKey: 'shot-1',
      locale: 'en',
      modelRegistry: new TestModelRegistry([new DevImageSpec(), withMaxDuration(new DevVideoSpec(), 6)]),
      sourceText: parsed.value.body,
      storyAssets: [],
      title: 'Shot 1',
    })

    expect(result.report.durationSeconds).toBe(6)
    expect(result.report.adjustments).toContainEqual({
      code: 'duration_clamped',
      params: { from: 121, to: 6 },
    })
    // A length the model does not offer is moved, never a reason to refuse the shot.
    expect(result.report.issues.filter(issue => issue.severity === 'error')).toEqual([])
  })
})

describe('classroom production references', () => {
  test('a scene image never takes a character image, even from story presence or a legacy composition reference', () => {
    const hero = asset({ id: 'hero', refKey: 'char_hero', name: '陈尘', assetType: 'character' })
    const school = asset({ id: 'school', refKey: 'scene_school', name: '教室', assetType: 'scene' })
    const base = school.variants[0]!
    const population = { mode: 'subjects' as const, subjects: [{ assetRef: hero.refKey }] }
    base.productionContext = { population }
    const presenceOnly = { asset: school, capability: createVideoCapabilityProbe(new TestModelRegistry(), devProfile()),
      locale: 'zh-Hans' as const, targetVariant: base, variants: [{ key: 'space_anchor', prompt: '有同学的教室。' }] }
    expect(compileAssetImagePlan(presenceOnly).nodes[0]?.mediaSlots).toEqual([])
    const reference = { renderKey: 'space_anchor', kind: 'composition' as const, title: '上课', description: '有同学的教室', population }
    base.productionContext = { population, references: [reference] }
    const legacy = compileAssetImagePlan({ ...presenceOnly, reference })
    expect(legacy.status).toBe('planned')
    expect(legacy.nodes[0]?.mediaSlots).toEqual([])
    const node = legacy.nodes[0]
    if (node?.nodeType !== 'image_generation') throw new Error('Expected image node')
    expect(node.assetBinding?.profile?.population).toEqual({ mode: 'unknown' })
  })
  test('a populated default is valid; explicit state/view requirements never fall back to an empty image', () => {
    const school = asset({ id: 'classroom', refKey: 'scene_classroom', name: '教室', assetType: 'scene', images: [image('classroom', 'img_empty', 'empty')] })
    const base = school.variants[0]!
    base.productionContext = { population: { mode: 'empty' } }
    school.images[0]!.profile = { renderKey: 'space_anchor', population: { mode: 'empty' }, tags: [] }
    const occupied = { ...variant(school.id, 'occupied', 'var_classroom-occupied', 'occupied', '学生在场'), productionContext: {
      population: { mode: 'extras' as const, description: '同班学生按座位分布' }, references: [{ renderKey: 'blackboard', title: '黑板正面', description: '黑板与讲台' }],
    } }
    school.variants.push(occupied)
    expect(resolveAssetImage(school, {}).image?.refKey).toBe('img_empty')
    expect(resolveAssetImage(school, { explicitVariantId: 'occupied' }).variant?.id).toBe('occupied')
    const full = { ...image(school.id, 'img_occupied', 'occupied_full'), variantId: occupied.id,
      profile: { renderKey: 'space_anchor', population: { mode: 'extras' as const }, tags: [] } }
    school.images.push(full)
    const report = createCompileReport()
    const neutral = resolveReferences({ text: '教室 @var_classroom-occupied，不要黑板正面视角。', storyAssets: [school], report })
    expect(neutral.promptRefs[0]?.source).toEqual({ type: 'media_object', mediaObjectId: 'occupied_full' })
    expect(report.blockedRefs).toEqual([])
    expect(resolveAssetImage(school, { explicitVariantId: occupied.id, renderKey: 'blackboard' }).image).toBeUndefined()
    const board = { ...full, id: 'board', mediaObjectId: 'board_media', refKey: 'img_board', isPrimary: false,
      profile: { ...full.profile, renderKey: 'blackboard' } }
    school.images.push(board)
    expect(resolveAssetImage(school, { explicitVariantId: occupied.id, renderKey: 'blackboard' }).image?.id).toBe('board')
  })

  test('compile populated default and reuse a canvas producer for another view without rebuilding the base', () => {
    const school = asset({ id: 'classroom', refKey: 'scene_classroom', name: '教室', assetType: 'scene' })
    const base = school.variants[0]!
    base.productionContext = { population: { mode: 'extras', description: '同班学生按座位分布' } }
    const capability = createVideoCapabilityProbe(new TestModelRegistry(), devProfile())
    const anchor = compileAssetImagePlan({ asset: school, capability, locale: 'zh-Hans', targetVariant: base,
      imageStyle: { prompt: '日漫', negativePrompt: '人物，群像，水印，3D渲染' },
      variants: [{ key: 'space_anchor', prompt: '教室坐满学生，木质桌椅。' }] })
    expect(anchor.status).toBe('planned')
    expect(anchor.nodes[0]?.mediaSlots).toHaveLength(0)
    expect(anchor.nodes[0]?.prompt).toContain('水印')
    expect(anchor.nodes[0]?.prompt).toContain('Avoid: 人物')
    const view = compileAssetImagePlan({ asset: school, capability, locale: 'zh-Hans', targetVariant: base,
      inheritedCanvasNodeId: 'existing_classroom', reference: { renderKey: 'blackboard', title: '黑板正面', description: '讲台与黑板' },
      variants: [{ key: 'blackboard', prompt: '保持原教室布局和学生，转向黑板正面。' }] })
    expect(view.nodes).toHaveLength(1)
    expect(view.nodes[0]?.mediaSlots[0]?.source).toEqual({ type: 'canvas_node_output', nodeId: 'existing_classroom' })
    expect(view.identity).toMatchObject({ variantId: base.id, renderKey: 'blackboard' })
  })
})

describe('character self depiction', () => {
  test('the selected portrait and then the generated character are required inputs, including on a scene', () => {
    const hero = asset({ id: 'lead', refKey: 'char_lead', name: '阿林', assetType: 'character' })
    const scene = asset({ id: 'school', refKey: 'scene_school', name: '校园', assetType: 'scene' })
    const capability = createVideoCapabilityProbe(new TestModelRegistry(), devProfile())
    const conflict = compileAssetImagePlan({ asset: hero,
      capability: { maxImageInputs: 2, imageTaskDraft: capability.imageTaskDraft.bind(capability) },
      locale: 'zh-Hans', targetVariant: hero.variants[0]!,
      selectedPictures: ['a', 'b'].map(mediaObjectId => ({ role: 'base', label: mediaObjectId, source: { type: 'media_object', mediaObjectId } })),
      variants: [{ key: 'identity_anchor', prompt: '阿林正面' }] })
    expect(conflict).toMatchObject({ status: 'failed', report: { issues: [{ code: 'image_base_conflict' }] } })
    const portrait = compileAssetImagePlan({ asset: hero, capability, locale: 'zh-Hans', targetVariant: hero.variants[0]!,
      selectedPictures: [{ role: 'base', label: '肖像', source: { type: 'media_object', mediaObjectId: 'upload' } }],
      variants: [{ key: 'identity_anchor', prompt: '阿林正面' }] })
    expect(portrait.nodes[0]?.mediaSlots[0]).toMatchObject({ required: true, role: 'base',
      source: { type: 'media_object', mediaObjectId: 'upload' } })
    const source = { type: 'plan_node_output' as const, nodeKey: portrait.nodes[0]!.key }
    const makeScene = (maxImageInputs: number) => compileAssetImagePlan({ asset: scene,
      capability: { maxImageInputs, imageTaskDraft: capability.imageTaskDraft.bind(capability) }, locale: 'zh-Hans',
      targetVariant: scene.variants[0]!, selectedPictures: [{ role: 'reference', label: hero.name, source }],
      variants: [{ key: 'space_anchor', prompt: '阿林在校园门口' }] })
    expect(makeScene(1).nodes[0]?.mediaSlots[0]).toMatchObject({ required: true, role: 'reference', source })
    expect(makeScene(0)).toMatchObject({ status: 'failed', report: { issues: [{ code: 'image_input_capacity' }] } })
  })

  test('a character reference is drawn from its own lineage only, never from another character', () => {
    const hero = asset({ id: 'hero', refKey: 'char_hero', name: '陈尘', assetType: 'character' })
    const teacher = asset({ id: 'teacher', refKey: 'char_teacher', name: '老师', assetType: 'character' })
    const base = hero.variants[0]!
    const reference = { renderKey: 'identity_anchor', title: '陈尘', description: '正面', population: { mode: 'subjects' as const,
      subjects: [{ assetRef: hero.refKey, stateKey: 'base' }, { assetRef: teacher.refKey }] } }
    base.productionContext = { references: [reference] }
    const planned = compileAssetImagePlan({ asset: hero, capability: createVideoCapabilityProbe(new TestModelRegistry(), devProfile()),
      locale: 'zh-Hans', targetVariant: base, reference, variants: [{ key: 'identity_anchor', prompt: '陈尘正面' }] })
    expect(planned.status).toBe('planned')
    expect(planned.edges).toHaveLength(0)
    expect(planned.nodes[0]?.mediaSlots).toHaveLength(0)
  })

  test('appends the frame-decided sheet layout to a character main reference', () => {
    const hero = asset({ id: 'hero', refKey: 'char_hero', name: '陈尘', assetType: 'character' })
    const layoutLine = '版式：一张角色设定图。'
    const plan = compileAssetImagePlan({ asset: hero, capability: createVideoCapabilityProbe(new TestModelRegistry(), devProfile()), layoutLine,
      locale: 'zh-Hans', targetVariant: hero.variants[0]!, variants: [{ key: 'identity_anchor', prompt: '陈尘，清瘦，短发' }] })
    expect(plan.nodes[0]?.prompt).toContain('陈尘，清瘦，短发\n\n版式：一张角色设定图。')
    const already = compileAssetImagePlan({ asset: hero, capability: createVideoCapabilityProbe(new TestModelRegistry(), devProfile()), layoutLine,
      locale: 'zh-Hans', targetVariant: hero.variants[0]!, variants: [{ key: 'identity_anchor', prompt: `陈尘。${layoutLine}` }] })
    expect(already.nodes[0]?.prompt.match(/版式/g)).toHaveLength(1)
  })
})

test('spatial scene references preserve story presence without named-character dependencies or false image coverage', () => {
  const hero = asset({ id: 'hero', refKey: 'char_hero', name: '陈尘', assetType: 'character' })
  const school = asset({ id: 'school', refKey: 'scene_school', name: '教室', assetType: 'scene' })
  const base = school.variants[0]!
  const population = { mode: 'subjects' as const, description: '学生在座，陈尘在教室。', subjects: [{ assetRef: hero.refKey }] }
  const reference = { kind: 'spatial' as const, renderKey: 'space_anchor', title: '教室空间', description: '桌椅、门窗与学生分布' }
  base.productionContext = { population, references: [reference] }
  const planned = compileAssetImagePlan({ asset: school, reference,
    capability: createVideoCapabilityProbe(new TestModelRegistry(), devProfile()), locale: 'zh-Hans',
    targetVariant: base, variants: [{ key: 'space_anchor', prompt: '教室空间，学生在座' }] })
  expect(planned.status).toBe('planned')
  expect(planned.edges).toHaveLength(0)
  expect(planned.nodes[0]?.mediaSlots).toHaveLength(0)
  expect(base.productionContext.population).toEqual(population)
  const imageNode = planned.nodes[0]
  if (imageNode?.nodeType !== 'image_generation') throw new Error('Expected image node')
  expect(imageNode.assetBinding?.profile?.population).toEqual({ mode: 'unknown', description: population.description })
  school.images.push({ ...image(school.id, 'space-image', 'space-media'), variantId: base.id, profile: imageNode.assetBinding!.profile })
  expect(resolveAssetImage(school, {}).image?.id).toBe(school.images[0]!.id)
})

test('a video that ends up reading no image drops the keyframe and its stated reason', () => {
  const textOnly = withCapabilities(new DevVideoSpec(), { media: {}, output: { video: true } })
  const parsed = parseShotProductionProtocol(`duration: 5s
keyframe: two people across the room
---
@keyframe 两人对视。
--- keyframe ---
第 0 秒：两人隔着房间对视。
`)
  if (!parsed.value) throw new Error('fixture should parse')
  const result = compileShot({ chainKey: 'production.storyboard_to_video', envelope: parsed.value, generationProfile: devProfile(),
    itemKey: 'shot-1', locale: 'zh-Hans', modelRegistry: new TestModelRegistry([new DevImageSpec(), textOnly]),
    sourceText: parsed.value.body, storyAssets: [], title: '镜头 1' })
  expect(result.report.mode).toBe('text_to_video')
  expect(result.item.nodes.map(node => node.nodeType)).toEqual(['video_generation'])
  expect(result.report.keyframe).toBeUndefined()
  expect(result.report.issues.map(issue => issue.code)).toContain('keyframe_unused')
  expect(result.item.nodes[0]?.prompt.trim().startsWith('两人对视')).toBe(true)
})

describe('shot continuity (design 36)', () => {
  const hero = asset({ id: 'hero', refKey: 'char_hero', name: '陈尘', assetType: 'character', images: [image('hero', 'img_hero', 'media_hero')] })
  const compileContinued = (body: string, continuation?: { shotId: string; label: string }) => {
    const parsed = parseShotProductionProtocol(`duration: 5s\n---\n${body}`)
    if (!parsed.value) throw new Error('fixture should parse')
    return compileShot({
      chainKey: 'production.storyboard_to_video', envelope: parsed.value, generationProfile: devProfile(), itemKey: 'shot-2', locale: 'zh-Hans',
      modelRegistry: new TestModelRegistry(), sourceText: parsed.value.body, sourceShot: { body: parsed.value.body }, storyAssets: [hero], title: 'Shot 2',
      ...(continuation ? { continuation } : {}),
    })
  }

  test('the previous shot\'s last frame is image 1, ahead of the asset references, and is recorded', () => {
    const result = compileContinued('@prev 里的 @char_hero 继续往前走。', { shotId: 'sh_prev', label: '第1镜' })
    const video = result.item.nodes.at(-1)!
    expect(video.mediaSlots.map(slot => slot.source)).toEqual([{ type: 'shot_output', shotId: 'sh_prev', role: 'last_frame' }, { type: 'media_object', mediaObjectId: 'media_hero' }])
    expect(video.mediaSlots[0]?.slot).toBe(video.mediaSlots[1]?.slot)
    expect(result.item.compileInputs?.continues).toBe('sh_prev')
  })

  test('a body that does not name @prev still gets the frame, with a line saying what image 1 is', () => {
    const result = compileContinued('@char_hero 继续往前走。', { shotId: 'sh_prev', label: '第1镜' })
    const video = result.item.nodes.at(-1)!
    expect(video.mediaSlots[0]?.source).toEqual({ type: 'shot_output', shotId: 'sh_prev', role: 'last_frame' })
    expect(video.prompt).toContain('上一镜的最后一帧')
  })

  test('without a continuation, @prev is not a reference and nothing is recorded', () => {
    const result = compileContinued('@prev @char_hero 走进来。')
    const video = result.item.nodes.at(-1)!
    expect(video.mediaSlots.map(slot => slot.source)).toEqual([{ type: 'media_object', mediaObjectId: 'media_hero' }])
    expect(video.prompt).not.toContain('@prev')
    expect(result.item.compileInputs?.continues).toBeUndefined()
  })
})
