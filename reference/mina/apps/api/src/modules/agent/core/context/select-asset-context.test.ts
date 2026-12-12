import { describe, expect, test } from 'bun:test'

import { assetReferenceRevision, type StoryAsset, type StoryAssetSummary } from '@mina/contracts/modules/story-assets'

import {
  ASSET_INDEX_LIMIT,
  renderAssetCatalog,
  renderAssetManifest,
  selectAssetContext,
  selectShotAssetContexts,
} from './select-asset-context'

const now = '2026-01-01T00:00:00.000Z'

interface AssetInput {
  aliases?: string[]
  assetType?: StoryAsset['assetType']
  description?: string
  imageRefKey?: string
  name: string
  refKey: string
  voiceRefKey?: string
}

/** Selection ranks summaries, so fixtures are summaries by default. */
const asset = (input: AssetInput): StoryAssetSummary => ({
  aliases: input.aliases ?? [],
  assetType: input.assetType ?? 'character',
  ...(input.description ? { description: input.description } : {}),
  id: `asset_${input.refKey}`,
  imageRefKeys: input.imageRefKey ? [input.imageRefKey] : [],
  name: input.name,
  refKey: input.refKey,
  variantRefKeys: [],
  variantStateKeys: [],
  variantSummaries: [],
  voiceRefKeys: input.voiceRefKey ? [input.voiceRefKey] : [],
})

/** Full-mode rendering needs hydrated assets. */
const hydrated = (input: AssetInput): StoryAsset => ({
  accountId: 'account_1',
  aliases: [],
  assetType: input.assetType ?? 'character',
  attributes: {},
  createdAt: now,
  description: input.description,
  id: `asset_${input.refKey}`,
  images: input.imageRefKey
    ? [{
        createdAt: now,
        id: `${input.imageRefKey}_id`,
        isPrimary: true,
        mediaObjectId: `media_${input.imageRefKey}`,
        refKey: input.imageRefKey,
        sortOrder: 0,
        storyAssetId: `asset_${input.refKey}`,
        updatedAt: now,
        variantId: `variant_${input.refKey}`,
      }]
    : [],
  name: input.name,
  refKey: input.refKey,
  scope: { id: 'project_1', type: 'project' },
  updatedAt: now,
  variants: [{
    accountId: 'account_1',
    createdAt: now,
    id: `variant_${input.refKey}`,
    isDefault: true,
    refKey: `var_${input.refKey.slice(input.refKey.indexOf('_') + 1)}-base`,
    sortOrder: 0,
    stateKey: 'base',
    storyAssetId: `asset_${input.refKey}`,
    title: '默认造型',
    updatedAt: now,
  }],
  voices: input.voiceRefKey
    ? [{
        createdAt: now,
        id: `${input.voiceRefKey}_id`,
        isPrimary: true,
        mediaObjectId: `media_${input.voiceRefKey}`,
        refKey: input.voiceRefKey,
        storyAssetId: `asset_${input.refKey}`,
        updatedAt: now,
      }]
    : [],
})

const filler = (count: number): StoryAssetSummary[] =>
  Array.from({ length: count }, (_, index) => asset({
    name: `临时角色${index}`,
    refKey: `char_filler_${index}`,
  }))

const refKeysOf = (assets: { refKey: string }[]): string[] => assets.map((entry) => entry.refKey)

const select = (
  input: Partial<Parameters<typeof selectAssetContext>[0]> & { assets: StoryAssetSummary[]; focusText: string },
) => selectAssetContext({ limit: 9, locale: 'zh-Hans', mode: 'full', ...input })

describe('selectAssetContext ranking', () => {
  test('keeps explicit refs even when they exceed the limit', () => {
    const assets = [
      asset({ name: '周瑜', refKey: 'char_zhouyu' }),
      asset({ name: '诸葛亮', refKey: 'char_zhugeliang' }),
      asset({ assetType: 'prop', name: '断箭', refKey: 'prop_duanjian' }),
      ...filler(20),
    ]

    const selected = select({
      assets,
      focusText: '@char_zhouyu @char_zhugeliang @prop_duanjian 同框。',
      limit: 2,
    })

    expect(refKeysOf(selected.assets)).toEqual(['char_zhouyu', 'char_zhugeliang', 'prop_duanjian'])
  })

  test('resolves an explicit ref that points at an image or a voice', () => {
    const assets = [
      asset({ imageRefKey: 'img_dj01', assetType: 'prop', name: '断箭', refKey: 'prop_duanjian' }),
      asset({ name: '鲁肃', refKey: 'char_lusu', voiceRefKey: 'voice_lusu' }),
      ...filler(20),
    ]

    const selected = select({ assets, focusText: '@img_dj01 @voice_lusu', limit: 2 })

    expect(refKeysOf(selected.assets)).toEqual(['prop_duanjian', 'char_lusu'])
  })

  test('orders named mentions ahead of the truncation boundary', () => {
    // The mentioned asset sits last, so an unranked slice would drop it.
    const assets = [...filler(20), asset({ name: '周瑜', refKey: 'char_zhouyu' })]

    const selected = select({ assets, focusText: '周瑜抬眼开口。', limit: 3 })

    expect(selected.assets).toHaveLength(3)
    expect(selected.assets[0]?.refKey).toBe('char_zhouyu')
    expect(selected.truncatedCount).toBe(18)
  })

  test('gives a pronoun-only shot the previous shot’s assets', () => {
    const assets = [...filler(20), asset({ name: '林照月', refKey: 'char_linzhaoyue' })]

    const selected = select({
      assets,
      carryOverRefKeys: ['char_linzhaoyue'],
      focusText: '她转身走向门口，脚步停在门槛外。',
      limit: 2,
    })

    expect(selected.assets[0]?.refKey).toBe('char_linzhaoyue')
  })

  test('keeps a scene named once in the storyboard available to later shots', () => {
    const assets = [...filler(20), asset({ assetType: 'scene', name: '东吴军帐', refKey: 'scene_junzhang' })]

    // The shot itself only says "behind the desk"; the pool carries the scene.
    const selected = select({
      assets,
      focusText: '周瑜在案几后抬眼，视线落在帐中央。',
      limit: 3,
      poolText: '东吴军帐内，周瑜立在案几后。\n\n周瑜在案几后抬眼，视线落在帐中央。',
    })

    expect(refKeysOf(selected.assets)).toContain('scene_junzhang')
  })

  test('ranks focus mentions above carry-over and pool matches', () => {
    const assets = [
      asset({ assetType: 'scene', name: '东吴军帐', refKey: 'scene_junzhang' }),
      asset({ name: '诸葛亮', refKey: 'char_zhugeliang' }),
      asset({ name: '周瑜', refKey: 'char_zhouyu' }),
      ...filler(20),
    ]

    const selected = select({
      assets,
      carryOverRefKeys: ['char_zhugeliang'],
      focusText: '周瑜抬眼开口。',
      limit: 3,
      poolText: '东吴军帐内。周瑜抬眼开口。',
    })

    expect(refKeysOf(selected.assets)).toEqual(['char_zhouyu', 'char_zhugeliang', 'scene_junzhang'])
  })
})

describe('selectAssetContext semantic recall', () => {
  test('replaces arbitrary filler but never displaces a literal match', () => {
    const assets = [
      ...filler(20),
      asset({ name: '林照月', refKey: 'char_linzhaoyue' }),
      asset({ assetType: 'scene', name: '东吴军帐', refKey: 'scene_junzhang' }),
      asset({ name: '周瑜', refKey: 'char_zhouyu' }),
    ]

    const selected = select({
      assets,
      focusText: '周瑜抬眼开口。',
      limit: 3,
      poolText: '东吴军帐内。周瑜抬眼开口。小月站在门边。',
      semanticRefKeys: ['char_linzhaoyue'],
    })

    // Literal evidence first, judgment last, filler not at all.
    expect(refKeysOf(selected.assets)).toEqual(['char_zhouyu', 'scene_junzhang', 'char_linzhaoyue'])
  })

  test('outranks library order when nothing literal matches', () => {
    const assets = [...filler(20), asset({ name: '林照月', refKey: 'char_linzhaoyue' })]

    const selected = select({
      assets,
      focusText: '她站在门边。',
      limit: 1,
      semanticRefKeys: ['char_linzhaoyue'],
    })

    expect(refKeysOf(selected.assets)).toEqual(['char_linzhaoyue'])
  })

  test('counts only signalled assets as matched', () => {
    const assets = [...filler(20), asset({ name: '林照月', refKey: 'char_linzhaoyue' })]

    const selected = select({ assets, focusText: '她站在门边。', limit: 5, semanticRefKeys: ['char_linzhaoyue'] })

    expect(selected.matchedCount).toBe(1)
  })
})

describe('selectAssetContext name matching', () => {
  test('matches an identity alias as strongly as the display name', () => {
    const assets = [
      asset({ aliases: ['皇后', '娘娘'], name: '容黛', refKey: 'char_1' }),
      ...filler(20),
    ]

    expect(select({ assets, focusText: '娘娘走进金銮殿。', limit: 1 }).assets[0]?.refKey).toBe('char_1')
  })

  test('does not let a short name match a longer word', () => {
    const assets = [
      asset({ assetType: 'prop', name: '箭', refKey: 'prop_jian' }),
      asset({ assetType: 'prop', name: '断箭', refKey: 'prop_duanjian' }),
      ...filler(20),
    ]

    expect(refKeysOf(select({ assets, focusText: '他手中拿起断箭轻轻转动。', limit: 1 }).assets))
      .toEqual(['prop_duanjian'])
  })

  test('still matches a short name through its ref key', () => {
    const assets = [asset({ assetType: 'prop', name: '箭', refKey: 'prop_jian' }), ...filler(20)]

    expect(refKeysOf(select({ assets, focusText: '插入镜头 @prop_jian', limit: 1 }).assets)).toEqual(['prop_jian'])
  })

  test('matches case-insensitively', () => {
    const assets = [asset({ name: 'Li Hua', refKey: 'char_lihua' }), ...filler(20)]

    expect(select({ assets, focusText: 'LI HUA steps in.', limit: 1 }).assets[0]?.refKey).toBe('char_lihua')
  })
})

describe('selectAssetContext at scale', () => {
  const LIBRARY = 3_000

  test('matching runs over the whole scope, so a literal mention always survives', () => {
    // Matching is what stops an extraction chain re-creating an asset it
    // already has, so it must not depend on where the asset sits.
    const assets = [...filler(LIBRARY - 1), asset({ name: '林照月', refKey: 'char_linzhaoyue' })]

    const selected = select({
      assets,
      focusText: '林照月推门走进病房。',
      limit: ASSET_INDEX_LIMIT,
      mode: 'index',
    })

    expect(selected.assets[0]?.refKey).toBe('char_linzhaoyue')
    expect(selected.matchedCount).toBe(1)
  })

  test('the index budget bounds what reaches the model, not what is matched', () => {
    const selected = select({
      assets: filler(LIBRARY),
      focusText: '无人提名。',
      limit: ASSET_INDEX_LIMIT,
      mode: 'index',
    })

    expect(selected.assets).toHaveLength(ASSET_INDEX_LIMIT)
    expect(selected.truncatedCount).toBe(LIBRARY - ASSET_INDEX_LIMIT)
  })
})

describe('renderAssetManifest', () => {
  const assets = [
    hydrated({
      description: '三十余岁东吴都督，深青武将常服。',
      imageRefKey: 'img_zy01',
      name: '周瑜',
      refKey: 'char_zhouyu',
      voiceRefKey: 'voice_zy',
    }),
  ]

  test('carries descriptions, images, and voices', () => {
    const text = renderAssetManifest(assets, 'zh-Hans')

    expect(text).toContain('三十余岁东吴都督')
    expect(text).toContain('img_zy01')
    expect(text).toContain('voice_zy')
  })

  test('appends the uploads listing and stays empty with neither', () => {
    expect(renderAssetManifest(assets, 'zh-Hans', [
      { kind: 'image', label: 'street.jpg', mediaObjectId: 'media_upload_1', refKey: 'img_1' },
    ])).toContain('img_1: image (street.jpg)')

    expect(renderAssetManifest([], 'zh-Hans')).toBe('')
  })

  test('groups images beneath their variants with state semantics and provenance', () => {
    const baseAsset = hydrated({ imageRefKey: 'img_hero_base', name: 'Hero', refKey: 'char_hero' })
    const base = baseAsset.variants[0]!
    const wet = {
      ...base,
      description: 'Rain-soaked coat and hair.',
      id: 'variant_hero_wet',
      isDefault: false,
      originEpisodeId: 'episode_2',
      refKey: 'var_hero-wet' as const,
      sortOrder: 1,
      stateKey: 'wet',
      title: 'Rain Soaked',
    }
    const text = renderAssetManifest([{
      ...baseAsset,
      images: [
        baseAsset.images[0]!,
        {
          ...baseAsset.images[0]!,
          id: 'image_hero_wet',
          mediaObjectId: 'media_hero_wet',
          profile: { framing: 'full body', tags: ['night'], viewAngle: 'side' },
          refKey: 'img_hero_wet',
          variantId: wet.id,
        },
      ],
      variants: [base, wet],
    }], 'en')

    expect(text).toContain('[base] 默认造型 (default) @var_hero-base')
    expect(text).toContain('[wet] Rain Soaked @var_hero-wet (episode_2): Rain-soaked coat and hair.')
    expect(text).toContain('    - img_hero_wet (state primary) full body / side / night')
  })

  test('marks this episode\'s states, image descriptions and images made before their state changed', () => {
    const baseAsset = hydrated({ imageRefKey: 'img_hero_base', name: 'Hero', refKey: 'char_hero' })
    const base = baseAsset.variants[0]!
    const current = assetReferenceRevision(baseAsset, base, 'identity_anchor')
    const text = renderAssetManifest([{
      ...baseAsset,
      images: [
        { ...baseAsset.images[0]!, profile: { description: 'Front half-body, face clear', renderKey: 'identity_anchor', sourceRevision: current, tags: [] } },
        { ...baseAsset.images[0]!, id: 'image_hero_key', isPrimary: false, mediaObjectId: 'media_hero_key', refKey: 'img_hero_key',
          profile: { description: 'Keyframe: Hero stops at the back door, medium shot', renderKey: 'identity_anchor', sourceRevision: 'asset-v1-old', tags: [] } },
      ],
    }], 'en', [], { episodeUsagesByAssetId: new Map([[baseAsset.id, [{ variantId: base.id, shotId: 'sh_ab12' }]]]) })

    expect(text).toContain(`@${base.refKey} [used in this episode: sh_ab12]`)
    expect(text).toContain('    - img_hero_base (state primary) identity_anchor: Front half-body, face clear')
    expect(text).toContain('    - img_hero_key [needs review: description] identity_anchor: Keyframe: Hero stops at the back door, medium shot')
    expect(text).not.toContain('sourceRevision')
  })
})

describe('selectAssetContext rendering modes', () => {
  const assets = [asset({ imageRefKey: 'img_zy01', name: '周瑜', refKey: 'char_zhouyu' })]

  test('index mode carries type, ref key, and name only', () => {
    const text = select({ assets, focusText: '周瑜', mode: 'index' }).text

    expect(text).toContain('character char_zhouyu 周瑜')
    expect(text).not.toContain('img_zy01')
  })

  test('full mode leaves the manifest to renderAssetManifest', () => {
    // Hydration is asynchronous, so full-mode text carries uploads only.
    expect(select({ assets, focusText: '周瑜', mode: 'full' }).text).toBe('')
  })

  const identityAsset = () => ({
    ...asset({
      aliases: ['皇后', '娘娘'],
      description: '清瘦成年女性，凤眼，左眉尾小痣。',
      name: '容黛',
      refKey: 'char_1',
    }),
    variantRefKeys: ['var_1-base', 'var_1-modern'],
    variantStateKeys: ['base', 'modern'],
    variantSummaries: [
      {
        description: '层叠广袖宫装，发髻高挽配细簪。',
        hasImage: true,
        id: 'variant_1-base',
        isDefault: true,
        originEpisodeId: 'episode_1',
        refKey: 'var_1-base',
        stateKey: 'base',
        title: '默认造型',
      },
      {
        description: '脱去宫装，换浅色现代便装。',
        hasImage: false,
        id: 'variant_1-modern',
        isDefault: false,
        originEpisodeId: 'episode_2',
        refKey: 'var_1-modern',
        stateKey: 'modern',
        title: '现代便装',
      },
    ],
  })

  test('identity mode renders aliases, immutable description, and available states together', () => {
    const text = select({ assets: [identityAsset()], focusText: '温清澜醒来。', mode: 'identity' }).text

    expect(text).toContain('character char_1 (容黛)')
    expect(text).toContain('别名: 皇后, 娘娘')
    expect(text).toContain('身份: 清瘦成年女性，凤眼，左眉尾小痣。')
    expect(text).toContain('modern 现代便装 @var_1-modern')
  })

  test('identity mode states carry the look itself, not only its label', () => {
    // Without the description an extraction cannot tell that a modern
    // episode differs from a costume state it has never been shown.
    const text = select({ assets: [identityAsset()], focusText: '容黛醒来。', mode: 'identity' }).text

    expect(text).toContain('层叠广袖宫装，发髻高挽配细簪。')
    expect(text).toContain('脱去宫装，换浅色现代便装。')
  })

  test('identity mode marks produced states, this episode\'s usage records, and provenance', () => {
    const text = select({
      assets: [identityAsset()],
      episode: {
        currentEpisodeId: 'episode_2',
        usagesByAssetId: new Map([[identityAsset().id, [{ variantId: 'variant_1-modern', segmentKey: '2-1' }]]]),
      },
      focusText: '容黛醒来。',
      mode: 'identity',
    }).text

    const baseLine = text.split('\n').find((line) => line.includes('@var_1-base')) ?? ''
    const modernLine = text.split('\n').find((line) => line.includes('@var_1-modern')) ?? ''

    expect(baseLine).toContain('[已出图]')
    expect(baseLine).toContain('[他集建立]')
    expect(baseLine).not.toContain('[本集使用')
    expect(modernLine).toContain('[未出图]')
    expect(modernLine).toContain('[本集使用: 2-1]')
    expect(modernLine).toContain('[本集建立]')
  })

  test('identity mode keeps enough identity text to judge a costume against', () => {
    const description = `${'宫装细节'.repeat(40)}结尾标记`
    const text = select({
      assets: [{ ...identityAsset(), description }],
      focusText: '容黛。',
      mode: 'identity',
    }).text

    // The old 120-character budget severed exactly the wardrobe and era
    // detail the reuse-or-create decision depends on.
    expect(text).toContain('宫装细节'.repeat(30))
  })
})

describe('selectShotAssetContexts', () => {
  const assets = [
    ...filler(20),
    asset({ name: '周瑜', refKey: 'char_zhouyu' }),
    asset({ assetType: 'scene', name: '东吴军帐', refKey: 'scene_junzhang' }),
  ]
  const shotTexts = [
    '东吴军帐内，周瑜立在案几后低头看江防图。',
    '周瑜在案几后抬眼，视线落在帐中央。',
    '她转身走向门口，脚步停在门槛外。',
  ]

  test('carries a scene named only in the establishing shot into later shots', () => {
    const contexts = selectShotAssetContexts({ assets, limit: 4, locale: 'zh-Hans', shotTexts })

    for (const context of contexts) {
      expect(refKeysOf(context.assets)).toContain('scene_junzhang')
    }
  })

  test('carries the previous shot’s characters into a pronoun-only shot', () => {
    const contexts = selectShotAssetContexts({ assets, limit: 3, locale: 'zh-Hans', shotTexts })

    // Shot 3 names nobody; it inherits from shot 2's selection.
    expect(refKeysOf(contexts[2]?.assets ?? [])).toContain('char_zhouyu')
  })

  test('produces one context per shot and ranks both mentions of the establishing shot first', () => {
    const contexts = selectShotAssetContexts({ assets, limit: 4, locale: 'zh-Hans', shotTexts })

    expect(contexts).toHaveLength(shotTexts.length)
    // Equal ranks keep library order, so assert membership of the leading
    // pair rather than a fixed order between two focus mentions.
    expect(refKeysOf(contexts[0]?.assets.slice(0, 2) ?? []).toSorted())
      .toEqual(['char_zhouyu', 'scene_junzhang'])
  })

  test('is empty for an empty storyboard', () => {
    expect(selectShotAssetContexts({ assets, limit: 4, locale: 'zh-Hans', shotTexts: [] })).toEqual([])
  })

  test('does not fill spare reference slots with the next scene’s cast', () => {
    const office = asset({ name: '会议室', assetType: 'scene', refKey: 'scene_office' })
    const hotel = asset({ name: '宴会厅', assetType: 'scene', refKey: 'scene_hotel' })
    const manager = asset({ name: '林岚', refKey: 'char_lin' })
    const father = asset({ name: '周振邦', refKey: 'char_zhou' })
    const contexts = selectShotAssetContexts({
      assets: [office, hotel, manager, father, ...filler(20)], limit: 9, locale: 'zh-Hans',
      shotTexts: ['会议室@scene_office，林岚@char_lin 放下原稿。', '宴会厅@scene_hotel，周振邦@char_zhou 推来信函。'],
    })
    expect(refKeysOf(contexts[0]!.assets).toSorted()).toEqual(['char_lin', 'scene_office'])
    expect(refKeysOf(contexts[1]!.assets).toSorted()).toEqual(['char_zhou', 'scene_hotel'])
  })

  test('matches ref tokens exactly instead of mixing char_1 into char_10', () => {
    const contexts = selectShotAssetContexts({
      assets: [asset({ name: '角色甲', refKey: 'char_1' }), asset({ name: '角色乙', refKey: 'char_10' })],
      limit: 9, locale: 'zh-Hans', shotTexts: ['@char_10 向门外走。'],
    })
    // A small library is offered whole; only the exact token counts as named, and ranks first.
    expect(refKeysOf(contexts[0]!.assets)[0]).toBe('char_10')
    expect(contexts[0]!.evidence?.get('char_10')).toBe('named')
    expect(contexts[0]!.evidence?.has('char_1')).toBe(false)
  })

  test('keeps the current cast for pronouns when a scene ref is repeated', () => {
    const contexts = selectShotAssetContexts({
      assets, limit: 9, locale: 'zh-Hans',
      shotTexts: [shotTexts[0]!, '东吴军帐@scene_junzhang，他转身走向门口。'],
    })
    expect(refKeysOf(contexts[1]!.assets).toSorted()).toEqual(['char_zhouyu', 'scene_junzhang'])
  })

  test('offers every asset of a small episode to every shot, marked by what the shot names', () => {
    const entrance = asset({ name: '玄关', assetType: 'scene', refKey: 'scene_entrance' })
    const platform = asset({ name: '地铁站台', assetType: 'scene', refKey: 'scene_platform' })
    const worker = asset({ name: '林岚', refKey: 'char_lin' })
    const contexts = selectShotAssetContexts({
      assets: [entrance, platform, worker], limit: 9, locale: 'zh-Hans',
      shotTexts: ['玄关里，林岚换鞋出门。', '地铁候车区，她低头看手机。'],
    })
    // The second shot's place is written differently from the asset name; it is still offered.
    expect(refKeysOf(contexts[1]!.assets)).toContain('scene_platform')
    expect(contexts[1]!.evidence?.get('scene_entrance')).toBe('previous')
    expect(contexts[1]!.evidence?.get('char_lin')).toBe('previous')
    expect(contexts[1]!.evidence?.has('scene_platform')).toBe(false)
    expect(contexts[0]!.evidence?.get('scene_entrance')).toBe('named')
  })

  test('a shot naming no known place in a large library still sees the episode scenes', () => {
    const entrance = asset({ name: '玄关', assetType: 'scene', refKey: 'scene_entrance' })
    const platform = asset({ name: '地铁站台', assetType: 'scene', refKey: 'scene_platform' })
    const contexts = selectShotAssetContexts({
      assets: [entrance, platform, ...filler(30)], limit: 6, locale: 'zh-Hans',
      shotTexts: ['玄关里，她换鞋出门。', '地铁候车区，她低头看手机。'],
    })
    expect(refKeysOf(contexts[1]!.assets)).toContain('scene_platform')
  })

  test('keeps the established listener available for the next same-scene over-the-shoulder view', () => {
    const contexts = selectShotAssetContexts({
      assets: [...assets, asset({ name: '鲁肃', refKey: 'char_lusu' })], limit: 9, locale: 'zh-Hans',
      shotTexts: ['东吴军帐里，周瑜与鲁肃相对而坐。', '周瑜抬头说话，从对方肩后拍摄。'],
    })
    expect(refKeysOf(contexts[1]!.assets).toSorted()).toEqual(['char_lusu', 'char_zhouyu', 'scene_junzhang'])
  })
})


test('downstream manifests retain identity, state, individual image descriptions and reference purpose', () => {
  const hero = hydrated({ name: '陈尘', refKey: 'char_hero', description: '瘦削身形，眉尾有痣', imageRefKey: 'img_front' })
  hero.variants[0]!.description = '高中时期，蓝白校服'
  hero.variants[0]!.productionContext = { references: [{ renderKey: 'side', title: '侧面近景', description: '左侧面部与衣领',
    purpose: '为靠窗侧面对白提供脸型与衣领参考', evidence: { excerpt: '陈尘侧身对着窗外说话。' } }] }
  hero.images[0]!.profile = { description: '正面全身，站姿', tags: [] }
  hero.images.push({ ...hero.images[0]!, id: 'side', refKey: 'img_side', isPrimary: false, profile: { description: '左侧近景', tags: [] } })
  const text = renderAssetManifest([hero], 'zh-Hans')
  for (const description of ['瘦削身形，眉尾有痣', '高中时期，蓝白校服', '正面全身，站姿', '左侧近景', '为靠窗侧面对白提供脸型与衣领参考']) expect(text).toContain(description)
  expect(text).toContain('img_front')
  expect(text).toContain('img_side')
})

test('the storyboard catalog lists states and image descriptions without production requirements', () => {
  const hero = hydrated({ imageRefKey: 'img_front', name: '王严', refKey: 'char_wangyan' })
  const base = hero.variants[0]!
  base.productionContext = { references: [{ renderKey: 'identity_anchor', title: '正面', description: '正面全身', purpose: '身份参考' }] }
  hero.images[0]!.profile = { description: `关键帧：王严推门进教室，学生坐满，中景${'。'.repeat(300)}`, renderKey: 'identity_anchor', styleRevision: 'style-old', tags: [] }
  const text = renderAssetCatalog([asset({ name: hero.name, refKey: hero.refKey })], [hero], 'zh-Hans', [], {
    episodeUsagesByAssetId: new Map([[hero.id, [{ variantId: base.id, shotId: 'sh_ab12' }]]]),
    styleRevision: 'style-current',
  })
  expect(text).toContain(`@${base.refKey}`)
  expect(text).toContain('[本集使用: sh_ab12]')
  expect(text).toContain('img_front (状态主图) [待确认: 风格] identity_anchor: 关键帧：王严推门进教室，学生坐满，中景')
  expect(text).not.toContain('production requirements')
  expect(text).toContain('...')
})

test('the storyboard catalog preserves selected ranking, missing details and a single uploads listing', () => {
  const selected = [
    asset({ name: '王严', refKey: 'char_wangyan' }),
    asset({ name: '陈尘', refKey: 'char_chenchen' }),
    asset({ name: '教室', refKey: 'scene_classroom', assetType: 'scene' }),
    asset({ name: '志愿表', refKey: 'prop_form', assetType: 'prop' }),
  ]
  // Hydration can return a different order or omit an asset removed mid-run.
  const details = [
    hydrated({ name: '教室', refKey: 'scene_classroom', assetType: 'scene' }),
    hydrated({ name: '其他集人物', refKey: 'char_outside' }),
    hydrated({ name: '王严', refKey: 'char_wangyan' }),
  ]
  const text = renderAssetCatalog(selected, details, 'en', [
    { kind: 'image', label: 'reference.jpg', mediaObjectId: 'media_upload', refKey: 'img_upload' },
  ])
  expect(text.indexOf('char_wangyan')).toBeLessThan(text.indexOf('scene_classroom'))
  expect(text).toContain('character char_chenchen 陈尘')
  expect(text).toContain('prop prop_form 志愿表')
  expect(text).not.toContain('char_outside')
  expect(text.match(/char_wangyan/g)).toHaveLength(1)
  expect(text.match(/img_upload: image \(reference.jpg\)/g)).toHaveLength(1)
})

test('the storyboard catalog handles index-only, uploads-only and empty contexts', () => {
  const selected = [asset({ name: '陈尘', refKey: 'char_chenchen' })]
  expect(renderAssetCatalog(selected, [], 'zh-Hans')).toContain('character char_chenchen 陈尘')
  expect(renderAssetCatalog([], [], 'zh-Hans', [
    { kind: 'image', label: 'reference.jpg', mediaObjectId: 'media_upload', refKey: 'img_upload' },
  ])).toContain('img_upload: image (reference.jpg)')
  expect(renderAssetCatalog([], [], 'zh-Hans')).toBe('')
})
