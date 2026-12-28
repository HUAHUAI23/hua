/** assets_extract 链纯逻辑单测：身份对账、差异计算、状态排序、语义校验与协议完整性。 */
import {
  assetsExtractChain, assetsExtractProtocols, chainDefinitions, ChainRegistry,
  createAssetsExtractParser, inventoryFromManifest, makeAssetCandidateId,
  MAX_EXTRACTION_ASSETS, normalizeAssetStateKey, reconcileAssetsExtraction,
  type AssetInventoryEntry,
} from '@hua/chains'
import { newAssetId, newVariantId, type AssetType, type VariantId } from '@hua/story-assets'
import { assert, describe, expect, it } from 'vitest'

function makeInventoryEntry(
  type: AssetType,
  refKey: string,
  name: string,
  description: string | null,
  extraVariants: readonly { stateKey: string; title: string; refKey: string; inheritsFromVariantId?: VariantId }[] = [],
): AssetInventoryEntry {
  const baseId = newVariantId()
  return {
    id: newAssetId(),
    type,
    refKey,
    name,
    description,
    variants: [
      { id: baseId, stateKey: 'base', title: '默认', refKey: `var_${refKey}-base` },
      ...extraVariants.map(variant => ({ id: newVariantId(), ...variant })),
    ],
  }
}

describe('assets_extract 协议与注册', () => {
  it('双语内置协议非空且不含外部产品品牌，可通过 ChainRegistry 装配', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const protocol = assetsExtractProtocols[locale]
      expect(protocol.system.trim().length).toBeGreaterThan(20)
      expect(protocol.output.trim().length).toBeGreaterThan(20)
      expect(`${protocol.system}\n${protocol.output}`).not.toMatch(/deepseek|mina/i)
    }

    const registry = new ChainRegistry(chainDefinitions.map(definition =>
      definition.key === 'assets_extract'
        ? assetsExtractChain
        : {
          key: definition.key,
          protocols: {
            en: { system: 'sys', output: 'out' },
            'zh-Hans': { system: '系统', output: '输出' },
          },
          execute: async () => ({ status: 'cancelled', usage: { currency: 'CNY', amount: 0, metrics: {} }, diagnostics: [] }),
        }))
    expect(registry.resolve('assets_extract', 'zh-Hans').protocols).toEqual(assetsExtractProtocols['zh-Hans'])
    expect(registry.resolve('assets_extract', 'en').protocols).toEqual(assetsExtractProtocols.en)
  })
})

describe('assets_extract 身份对账与差异计算', () => {
  it('对照清单返回角色、场景、道具的新增与更新差异及依据，过滤未变化项', () => {
    const lin = makeInventoryEntry('character', 'char_lin', '林晚', '清瘦，右侧眉尾有痣')
    const ferry = makeInventoryEntry('scene', 'scene_ferry', '渡口', '青石阶与木栈桥')
    const lantern = makeInventoryEntry('prop', 'prop_lantern', '铜灯', '斑驳铜提灯')
    const inventory = [lin, ferry, lantern]

    const parse = createAssetsExtractParser(inventory)
    const raw = JSON.stringify({
      assets: [
        {
          ref: '@char_lin',
          assetType: 'character',
          name: '林晚',
          description: '清瘦，右侧眉尾有痣',
          evidence: '林晚立在栈桥尽头。',
        },
        {
          ref: 'scene_ferry',
          assetType: 'scene',
          name: '渡口',
          description: '青石阶、木栈桥与风雨棚',
          evidence: '渡口搭起一排旧风雨棚，雨水顺着檐角滴落。',
          states: [
            { key: 'rainy', title: '暴雨积水', inheritsFrom: 'base', excerpt: '积水漫过青石阶。' },
          ],
        },
        {
          ref: 'new_prop_key',
          assetType: 'prop',
          name: '铜钥匙',
          description: '生锈的镂空老式铜钥匙',
          evidence: '她从袖口掏出一把生锈的镂空老式铜钥匙。',
        },
        {
          ref: 'boatman',
          assetType: 'character',
          name: '老船夫',
          description: '披蓑衣的白须老人',
          evidence: '老船夫披着蓑衣从雾中撑篙而来。',
          states: [
            { key: 'base', title: '蓑衣船夫', excerpt: '老船夫披着蓑衣。' },
            { key: 'wet-cloak', title: '湿透蓑衣', inheritsFrom: 'base', excerpt: '雨水把他的蓑衣彻底打湿。' },
          ],
        },
      ],
      unresolved: [' 岸边黑影身份不明 ', '岸边黑影身份不明'],
    })

    const result = parse(raw)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(result.value.unchangedAssetIds).toEqual([lin.id])
    expect(result.value.unresolved).toEqual(['岸边黑影身份不明'])
    expect(result.value.items).toHaveLength(3)

    const [ferryUpdate, keyCreate, boatmanCreate] = result.value.items
    expect(ferryUpdate).toEqual({
      itemId: makeAssetCandidateId('update', ferry.id),
      evidence: '渡口搭起一排旧风雨棚，雨水顺着檐角滴落。\n积水漫过青石阶。',
      input: {
        id: ferry.id,
        type: 'scene',
        name: '渡口',
        description: '青石阶、木栈桥与风雨棚',
        variants: [{ stateKey: 'rainy', title: '暴雨积水', inheritsFromVariantId: ferry.variants[0]!.id }],
      },
    })
    expect(keyCreate).toEqual({
      itemId: makeAssetCandidateId('create', 'prop:铜钥匙'),
      evidence: '她从袖口掏出一把生锈的镂空老式铜钥匙。',
      input: {
        createOnly: true,
        type: 'prop',
        name: '铜钥匙',
        description: '生锈的镂空老式铜钥匙',
      },
    })
    expect(boatmanCreate).toEqual({
      itemId: makeAssetCandidateId('create', 'character:老船夫'),
      evidence: '老船夫披着蓑衣从雾中撑篙而来。\n老船夫披着蓑衣。\n雨水把他的蓑衣彻底打湿。',
      input: {
        createOnly: true,
        type: 'character',
        name: '老船夫',
        description: '披蓑衣的白须老人',
        // 新资产省略 base 与 inheritsFromVariantId，避免推测未落库的变体 ID。
        variants: [{ stateKey: 'wet-cloak', title: '湿透蓑衣' }],
      },
    })
  })

  it('同名角色使用临时 ref 且描述不同时交给用户确认，不更新也不新建，其他条目照常返回', () => {
    const existing = makeInventoryEntry('character', 'char_lin', '阿林', '年轻送信人，穿蓝布短衫')
    const entry = { assetType: 'character', name: '阿林', description: '六十岁船夫，左眼失明', evidence: '老船夫阿林撑篙而来。' }
    const parse = createAssetsExtractParser([existing])
    const result = parse(JSON.stringify({ assets: [
      { ...entry, ref: 'boatman' },
      { ref: 'ferry', assetType: 'scene', name: '渡口', description: '雾中木栈桥', evidence: '渡口起雾。' },
    ] }))
    assert(result.ok)
    expect(result.value.items.map(item => item.input.name)).toEqual(['渡口'])
    expect(result.value.unresolved).toEqual([
      '「阿林」与已有的 @char_lin 同名但描述不同，请确认是不是同一个人。已有：年轻送信人，穿蓝布短衫。剧本：六十岁船夫，左眼失明。',
    ])
    const both = parse(JSON.stringify({ assets: [
      { ...entry, ref: 'char_lin', description: '年轻送信人，穿蓝布短衫，背信袋' }, { ...entry, ref: 'boatman' },
    ] }))
    assert(both.ok)
    expect(both.value.items.map(item => item.input.id)).toEqual([existing.id])
    expect(both.value.unresolved).toEqual(result.value.unresolved)
    const same = parse(JSON.stringify({ assets: [{ ...entry, ref: 'char_lin' }] }))
    assert(same.ok)
    expect(same.value.items.map(item => item.input.id)).toEqual([existing.id])
  })

  it('同名角色没有描述时，使用临时 ref 的条目自动归一到已有资产，不重复创建', () => {
    const existing = makeInventoryEntry('character', 'char_lin', '林晚', null)
    const parse = createAssetsExtractParser([existing])
    const result = parse(JSON.stringify({
      assets: [{
        ref: 'temp_lin_wan',
        assetType: 'character',
        name: '  林晚 ',
        description: '补充伤疤细节的新描述',
        evidence: '林晚左颊新添了一道细长划痕。',
      }],
    }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.items).toEqual([{
      itemId: makeAssetCandidateId('update', existing.id),
      evidence: '林晚左颊新添了一道细长划痕。',
      input: {
        id: existing.id,
        type: 'character',
        name: '林晚',
        description: '补充伤疤细节的新描述',
      },
    }])
  })

  it('状态键归一化、父优先排序以及已有状态按 refKey 继承与改标题', () => {
    const baseId = newVariantId()
    const rainId = newVariantId()
    const existing: AssetInventoryEntry = {
      id: newAssetId(),
      type: 'character',
      refKey: 'char_lin',
      name: '林晚',
      description: '清瘦',
      variants: [
        { id: baseId, stateKey: 'base', title: '默认', refKey: 'var_char-lin-base' },
        { id: rainId, stateKey: 'raincoat', title: '旧雨衣', refKey: 'var_char-lin-raincoat', inheritsFromVariantId: baseId },
      ],
    }

    const parse = createAssetsExtractParser([existing])
    const result = parse(JSON.stringify({
      assets: [{
        ref: 'char_lin',
        assetType: 'character',
        name: '林晚',
        description: '清瘦',
        states: [
          { key: '淋湿破损', title: '破损雨衣', inheritsFrom: '@var_char-lin-raincoat', excerpt: '雨衣被礁石划破。' },
          { key: 'raincoat', title: '透明雨衣', excerpt: '林晚换上透明雨衣。' },
        ],
      }],
    }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const expectedKey = normalizeAssetStateKey('淋湿破损')
    expect(expectedKey).toMatch(/^state-[0-9a-f]{24}$/)
    expect(result.value.items).toHaveLength(1)
    expect(result.value.items[0]!.input.variants).toEqual([
      { stateKey: 'raincoat', title: '透明雨衣' },
      { stateKey: expectedKey, title: '破损雨衣', inheritsFromVariantId: rainId },
    ])
  })

  it('允许单个 JSON 代码围栏与可选 null 字段还原，并接受上限 80 条资产', () => {
    const parse = createAssetsExtractParser([])
    const fenced = parse('```json\n{"assets":[],"unresolved":null}\n```')
    expect(fenced.ok).toBe(true)

    const assets = Array.from({ length: MAX_EXTRACTION_ASSETS }, (_, index) => ({
      ref: `prop_${index}`,
      assetType: 'prop' as const,
      name: `道具${index}`,
      description: `描述 ${index}`,
      evidence: `原文提及道具${index}`,
    }))
    const full = parse(JSON.stringify({ assets, unresolved: [] }))
    expect(full.ok).toBe(true)
    if (full.ok) expect(full.value.items).toHaveLength(MAX_EXTRACTION_ASSETS)
  })

  it('拦截类别冲突、重名冲突、重复引用、非法状态继承、继承环与缺失依据', () => {
    const baseId = newVariantId()
    const rainId = newVariantId()
    const lin: AssetInventoryEntry = {
      id: newAssetId(),
      type: 'character',
      refKey: 'char_lin',
      name: '林晚',
      description: '清瘦',
      variants: [
        { id: baseId, stateKey: 'base', title: '默认', refKey: 'var_char-lin-base' },
        { id: rainId, stateKey: 'raincoat', title: '雨衣', refKey: 'var_char-lin-raincoat', inheritsFromVariantId: baseId },
      ],
    }
    const zhou = makeInventoryEntry('character', 'char_zhou', '阿舟', '少年')

    const typeMismatch = reconcileAssetsExtraction({
      assets: [{ ref: 'char_lin', assetType: 'prop', name: '林晚', description: '错类', evidence: '原文', aliases: [], states: [] }],
      unresolved: [],
    }, [lin])
    expect(typeMismatch).toMatchObject({ ok: false, kind: 'semantic', issues: [{ code: 'ASSET_TYPE_CONFLICT' }] })

    const filterMismatch = reconcileAssetsExtraction({
      assets: [{ ref: 'p1', assetType: 'prop', name: '铜灯', description: '灯', evidence: '原文', aliases: [], states: [] }],
      unresolved: [],
    }, [], { filterType: 'character' })
    expect(filterMismatch).toMatchObject({ ok: false, kind: 'semantic', issues: [{ code: 'ASSET_TYPE_FILTER_MISMATCH' }] })

    const renameConflict = reconcileAssetsExtraction({
      assets: [{ ref: 'char_lin', assetType: 'character', name: '阿舟', description: '改名撞车', evidence: '原文', aliases: [], states: [] }],
      unresolved: [],
    }, [lin, zhou])
    expect(renameConflict).toMatchObject({ ok: false, kind: 'semantic', issues: [{ code: 'ASSET_NAME_CONFLICT' }] })

    const duplicateExisting = reconcileAssetsExtraction({
      assets: [
        { ref: 'char_lin', assetType: 'character', name: '林晚', description: '一', evidence: '原文1', aliases: [], states: [] },
        { ref: 'char_lin', assetType: 'character', name: '林晚', description: '二', evidence: '原文2', aliases: [], states: [] },
      ],
      unresolved: [],
    }, [lin])
    expect(duplicateExisting).toMatchObject({ ok: false, kind: 'semantic', issues: [{ code: 'DUPLICATE_ASSET_REF' }] })

    const duplicateNewName = reconcileAssetsExtraction({
      assets: [
        { ref: 'a', assetType: 'scene', name: '灯塔', description: '一', evidence: '原文1', aliases: [], states: [] },
        { ref: 'b', assetType: 'scene', name: '灯塔', description: '二', evidence: '原文2', aliases: [], states: [] },
      ],
      unresolved: [],
    }, [])
    expect(duplicateNewName).toMatchObject({ ok: false, kind: 'semantic', issues: [{ code: 'DUPLICATE_ASSET_NAME' }] })

    const badStates = reconcileAssetsExtraction({
      assets: [{
        ref: 'char_lin',
        assetType: 'character',
        name: '林晚',
        description: '清瘦',
        evidence: '原文',
        aliases: [],
        states: [
          { key: 'base', title: '默认', inheritsFrom: 'raincoat' },
          { key: 'damaged', title: '受伤', inheritsFrom: 'missing-state' },
          { key: 'damaged', title: '重复' },
          { key: 'raincoat', title: '雨衣', inheritsFrom: 'damaged' },
          { key: 'loop-a', title: '甲', inheritsFrom: 'loop-b' },
          { key: 'loop-b', title: '乙', inheritsFrom: 'loop-a' },
        ],
      }],
      unresolved: [],
    }, [lin])
    expect(badStates.ok).toBe(false)
    if (!badStates.ok) {
      expect(badStates.kind).toBe('semantic')
      const codes = badStates.issues.map(issue => issue.code)
      expect(codes).toEqual(expect.arrayContaining([
        'DEFAULT_STATE_INHERITS',
        'UNKNOWN_INHERITED_STATE',
        'DUPLICATE_STATE_KEY',
        'REPARENT_EXISTING_STATE',
        'CYCLIC_STATE_INHERITANCE',
      ]))
    }

    const missingEvidence = reconcileAssetsExtraction({
      assets: [{ ref: 'new_item', assetType: 'prop', name: '木桨', description: '旧木桨', aliases: [], states: [] }],
      unresolved: [],
    }, [])
    expect(missingEvidence).toMatchObject({ ok: false, kind: 'semantic', issues: [{ code: 'MISSING_EVIDENCE', path: 'assets.0.evidence' }] })
  })

  it('旧快照无 assetInventory 时可从 RemoteAssetManifest 还原基础资产条目', () => {
    const linId = newAssetId()
    const ferryId = newAssetId()
    const entries = inventoryFromManifest({
      text: [
        '@char_lin "林晚" "清瘦，\\"冷静\\""',
        '  @var_char-lin-base "默认"',
        '@scene_ferry "渡口"',
      ].join('\n'),
      refs: {
        char_lin: { kind: 'asset', assetId: linId },
        'var_char-lin-base': { kind: 'variant', assetId: linId, variantId: newVariantId() },
        scene_ferry: { kind: 'asset', assetId: ferryId },
      },
    })
    expect(entries).toEqual([
      { id: linId, type: 'character', refKey: 'char_lin', name: '林晚', description: '清瘦，"冷静"', variants: [] },
      { id: ferryId, type: 'scene', refKey: 'scene_ferry', name: '渡口', description: null, variants: [] },
    ])
    expect(inventoryFromManifest(undefined)).toEqual([])
  })
})
