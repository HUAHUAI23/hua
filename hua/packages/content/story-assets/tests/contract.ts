/** Shared behavior for the in-memory and persistent Host services. */
import { assetNames } from '@hua/story-assets/types'
import { newGenTaskId, newNodeId, isUuidV7, type CanvasId, type MediaObjectId, type ProjectId } from '@hua/ids'
import { AssetError, newAssetId, newVariantId, type StoryAssets } from '@hua/story-assets'
import { imageRequest } from '../src/image-policy.ts'
import { expect, it } from 'vitest'

interface Fixture {
  readonly assets: StoryAssets
  readonly canvas: { readonly kind: 'canvas'; readonly id: CanvasId }
  readonly project: { readonly kind: 'project'; readonly id: ProjectId }
  readonly images: readonly [MediaObjectId, MediaObjectId, MediaObjectId]
  readonly voice: MediaObjectId
}

const origin = { author: 'person' } as const
const character = { type: 'character', name: 'Li' } as const

/**
 * Registers the public service contract for a provider.
 * @param setup - creates empty scopes and distinct image and audio objects.
 */
export function storyAssetsContract(setup: () => Fixture | Promise<Fixture>): void {
  it('keeps the node owner when two assets share its output', async () => {
    const { assets, canvas, images: [one] } = await setup()
    const a = assets.upsert(canvas, character, origin)
    const b = assets.upsert(canvas, { ...character, name: 'Bo' }, origin)
    const node = newNodeId()
    assets.setImageNode(a.defaultVariantId, node, 'additional')
    for (const asset of [a, b]) assets.addImage(asset.defaultVariantId, one)
    expect(() => { assets.setImageNode(b.defaultVariantId, node, 'primary') }).toThrow(expect.objectContaining({ code: 'HUA_ASSET_CONFLICT' }))
    expect(assets.get(a.id).imageNodes).toEqual([{ nodeId: node, variantId: a.defaultVariantId, resultPolicy: 'additional' }])
    expect(assets.get(b.id).imageNodes).toBeUndefined()
  })

  it('keeps original references when late outputs match the old and current primary', async () => {
    const { assets, canvas, images: [one, two, three] } = await setup()
    const asset = assets.upsert(canvas, character, origin)
    const id = asset.defaultVariantId
    const old = assets.addImage(id, one, { caption: '原图' })
    const request = imageRequest(asset, assets.get(asset.id).variants[0]!, undefined, 'primary')
    const chosen = assets.addImage(id, two, { isPrimary: true })
    const task = newGenTaskId()
    const outputs = [one, two, three, one]
    assets.applyImageResults(id, task, request, outputs)
    const detail = assets.get(asset.id)
    expect(detail.candidates?.map(image => [image.mediaId, image.candidateReason])).toEqual(
      [one, two, three].map(media => [media, 'selection_changed']))
    expect(detail.images).toEqual([{ ...old, isPrimary: false }, chosen])
    assets.removeImage(detail.candidates![1]!.id)
    expect(assets.resolveRef(canvas, asset.refKey, {})).toMatchObject({ mediaId: two })
    expect(assets.updateImage(detail.candidates![0]!.id, { isPrimary: true })).toEqual(old)
    assets.removeImage(detail.candidates![2]!.id)
    assets.applyImageResults(id, task, request, outputs)
    expect(assets.get(asset.id).candidates).toBeUndefined()
    expect(assets.get(asset.id).images).toEqual([old, { ...chosen, isPrimary: false }])
  })

  it('does not replay an all-existing promotion after removal', async () => {
    const { assets, canvas, images: [one, two] } = await setup()
    const asset = assets.upsert(canvas, character, origin)
    const id = asset.defaultVariantId
    const original = assets.addImage(id, one)
    const promoted = assets.addImage(id, two)
    const request = imageRequest(asset, assets.get(asset.id).variants[0]!, undefined, 'primary')
    const task = newGenTaskId()
    assets.applyImageResults(id, task, request, [two, one])
    expect(assets.get(asset.id).images.filter(item => item.isPrimary)).toEqual([{ ...promoted, isPrimary: true }])
    assets.removeImage(promoted.id)
    assets.applyImageResults(id, task, request, [two, one])
    expect(assets.get(asset.id).images).toEqual([{ ...original, isPrimary: false }])
    expect(assets.get(asset.id).candidates).toBeUndefined()
  })

  it('keeps late outputs as candidates after a round trip through another primary', async () => {
    const { assets, canvas, images: [one, two, three] } = await setup()
    const asset = assets.upsert(canvas, character, origin)
    const id = asset.defaultVariantId
    const first = assets.addImage(id, one)
    const request = imageRequest(asset, assets.get(asset.id).variants[0]!, undefined, 'primary')
    assets.addImage(id, two, { isPrimary: true })
    assets.updateImage(first.id, { isPrimary: true })
    const task = newGenTaskId()
    assets.applyImageResults(id, task, request, [three])
    const detail = assets.get(asset.id)
    expect(detail.images.filter(image => image.isPrimary)).toEqual([first])
    const candidate = detail.candidates![0]!
    expect(candidate).toMatchObject({ isPrimary: false, candidateReason: 'selection_changed' })
    expect(assets.manifest(canvas).text).not.toContain(candidate.refKey)
    assets.removeImage(candidate.id)
    assets.applyImageResults(id, task, request, [three])
    expect(assets.get(asset.id).candidates).toBeUndefined()
  })

  it('selects only the first result and leaves outdated images usable', async () => {
    const { assets, canvas, images: [one, two, three] } = await setup()
    const asset = assets.upsert(canvas, character, origin)
    const id = asset.defaultVariantId
    const request = imageRequest(asset, assets.get(asset.id).variants[0]!, { prompt: '素描' }, 'primary')
    assets.applyImageResults(id, newGenTaskId(), request, [one, two, two])
    assets.applyImageResults(id, newGenTaskId(), request, [three])
    assets.upsert(canvas, { ...character, id: asset.id, description: '短发' }, origin)
    const detail = assets.get(asset.id)
    expect(detail.images).toMatchObject([{ mediaId: one, isPrimary: true, outdatedReasons: ['description', 'style'] }, { isPrimary: false }])
    expect(assets.resolveRef(canvas, asset.refKey, {})).toMatchObject({ mediaId: one })
    const candidate = detail.candidates![0]!
    expect(candidate.candidateReason).toBe('selection_changed')
    assets.updateImage(candidate.id, { isPrimary: true })
    expect(assets.get(asset.id).candidates).toBeUndefined()
    expect(assets.resolveRef(canvas, asset.refKey, {})).toMatchObject({ mediaId: three })
  })

  it('keeps candidates out of empty looks and additions out of the primary slot', async () => {
    const { assets, canvas, images: [one, two] } = await setup()
    const asset = assets.upsert(canvas, character, origin)
    const id = asset.defaultVariantId
    const request = imageRequest(asset, assets.get(asset.id).variants[0]!, undefined, 'candidate')
    assets.applyImageResults(id, newGenTaskId(), request, [one])
    expect(assets.resolveRef(canvas, asset.refKey, {})).toBeUndefined()
    expect(assets.get(asset.id).candidates).toMatchObject([{ candidateReason: 'candidate' }])
    assets.applyImageResults(id, newGenTaskId(), { ...request, resultPolicy: 'additional' }, [two])
    expect(assets.get(asset.id).images).toMatchObject([{ mediaId: two, isPrimary: false }])
  })

  it('binds voices once, selects a primary and promotes the next voice on removal', async () => {
    const { assets, canvas, voice, images: [second, missing] } = await setup()
    const { id } = assets.upsert(canvas, character, origin)
    expect(assets.changeVoice(id, voice, 'bind')).toEqual([voice])
    expect(assets.changeVoice(id, second, 'bind')).toEqual([voice, second])
    expect(assets.changeVoice(id, second, 'bind')).toEqual([voice, second])
    expect(assets.changeVoice(id, second, 'primary')).toEqual([second, voice])
    expect(assets.get(id)).toMatchObject({ voices: [second, voice], voiceMediaId: second })
    expect(() => assets.changeVoice(id, missing, 'primary')).toThrow(AssetError)
    expect(assets.changeVoice(id, second, 'remove')).toEqual([voice])
    expect(assets.list(canvas)[0]?.voiceMediaId).toBe(voice)
    const prop = assets.upsert(canvas, { type: 'prop', name: 'P' }, origin)
    expect(() => assets.changeVoice(prop.id, voice, 'bind')).toThrow(AssetError)
  })

  it('round trips old prompts through renamed and ambiguous display names', async () => {
    const { assets, canvas } = await setup()
    const scene = assets.upsert(canvas, { type: 'scene', name: '旧港口' }, origin)
    const stored = `在@${scene.refKey}等候`
    const names = () => assetNames(assets.list(canvas))
    expect(names().display(stored)).toBe('在@旧港口等候')
    expect(names().encode('在@旧港口等候').text).toBe(stored)
    expect(assets.resolveRef(canvas, '@旧港口')).toEqual({ kind: 'asset', assetId: scene.id })
    assets.upsert(canvas, { ...scene, name: '港口' }, origin)
    assets.upsert(canvas, { type: 'prop', name: '港口' }, origin)
    expect(names().display(stored)).toBe('在@港口（场景）等候')
    expect(names().encode(names().display(stored)).text).toBe(stored)
    expect(names().encode('@港口').choices.sort()).toEqual(['@港口（场景）', '@港口（道具）'].sort())
    expect(assets.resolveRef(canvas, '@港口')).toBeUndefined()
    expect(assets.resolveRef(canvas, '@港口（场景）')).toEqual(assets.resolveRef(canvas, scene.refKey))
    expect(names().display('@@scene_1 @scene_10')).toBe('@@scene_1 @scene_10')
  })

  it('round trips named looks through prompt saves, duplicate titles and renamed assets', async () => {
    const { assets, canvas } = await setup()
    const asset = assets.upsert(canvas, { ...character, name: '林岚', variants: [
      { stateKey: 'rain', title: '雨衣' }, { stateKey: 'night', title: '雨衣' },
    ] }, origin)
    const [, rain, night] = assets.get(asset.id).variants
    if (!rain || !night) throw new Error('Expected two looks')
    const names = () => assetNames(assets.list(canvas))
    const stored = `@${rain.refKey} 在码头 @${night.refKey}`
    expect(names().display(stored)).toBe('@林岚 · 雨衣 在码头 @林岚 · 雨衣（2）')
    expect(names().encode(names().display(stored)).text).toBe(stored)
    expect(assets.resolveRef(canvas, '@林岚 · 雨衣')).toEqual({ kind: 'variant', assetId: asset.id, variantId: rain.id })
    assets.upsert(canvas, { ...asset, name: '林' }, origin)
    assets.upsert(canvas, { type: 'prop', name: '林' }, origin)
    expect(names().display(stored)).toContain('@林（角色） · 雨衣')
    expect(names().encode(names().display(stored)).text).toBe(stored)
  })

  it('keeps independent scopes even when the same names and keys are used', async () => {
    const { assets, canvas, project } = await setup()
    expect(assets.list(canvas)).toEqual([])
    expect(assets.manifest(canvas)).toEqual({ text: '', refs: new Map() })
    const a = assets.upsert(canvas, character, origin)
    const b = assets.upsert(project, character, origin)
    expect(a.id).not.toBe(b.id)
    expect(a.refKey).toBe('char_li')
    expect(b.refKey).toBe(a.refKey)
    expect(assets.resolveRef(canvas, a.refKey)).toEqual({ kind: 'asset', assetId: a.id })
    expect(assets.resolveRef(project, '@' + a.refKey)).toEqual({ kind: 'asset', assetId: b.id })
    expect(() => assets.upsert(project, { ...character, id: a.id }, origin))
      .toThrow(expect.objectContaining({ code: 'HUA_ASSET_NOT_FOUND' }))
    expect(assets.list(canvas)).toEqual([a])
    expect(assets.list(project)).toEqual([b])
  })

  it('matches normalized names and preserves identities, state and references on rename', async () => {
    const { assets, canvas, voice } = await setup()
    const a = assets.upsert(canvas, { ...character, name: ' Ｌi ', voiceMediaId: voice }, origin)
    expect(isUuidV7(a.id)).toBe(true)
    expect(isUuidV7(a.defaultVariantId)).toBe(true)
    const updated = assets.upsert(canvas, { ...character, name: 'li', description: '主角' }, origin)
    expect(updated).toEqual({ ...a, name: 'li', description: '主角' })
    const initial = assets.get(a.id)
    expect(initial.variants).toEqual([expect.objectContaining({
      id: a.defaultVariantId, stateKey: 'base', refKey: 'var_char-li-base', assetId: a.id,
    })])
    const renamed = assets.upsert(canvas, {
      id: a.id, type: 'character', name: '李华', description: null, voiceMediaId: null,
    }, origin)
    expect(assets.list(canvas)).toEqual([{ ...a, name: '李华', voiceMediaId: null }])
    expect(assets.get(a.id)).toEqual({ ...renamed, variants: initial.variants, images: [], voices: [], videos: [] })
    expect(initial.name).toBe('li')
    expect(assets.resolveRef(canvas, '@var_char-li-base')).toEqual({
      kind: 'variant', assetId: a.id, variantId: a.defaultVariantId,
    })
  })

  it('merges episode states, retaining parent links and disambiguating identical reference spellings', async () => {
    const { assets, canvas } = await setup()
    const a = assets.upsert(canvas, { ...character, name: 'Li Hua' }, origin)
    const b = assets.upsert(canvas, character, origin)
    const state = { stateKey: 'hua-base', title: '雨天', inheritsFromVariantId: b.defaultVariantId }
    assets.upsert(canvas, { ...character, variants: [state] }, origin)
    const before = assets.get(b.id).variants.find(variant => variant.stateKey === state.stateKey)
    expect(before).toMatchObject({ ...state, refKey: 'var_char-li-hua-base-2' })
    assets.upsert(canvas, { ...character, variants: [{ stateKey: state.stateKey, title: '暴雨' }] }, origin)
    const detail = assets.get(b.id)
    expect(detail.variants).toHaveLength(2)
    expect(detail.variants).toContainEqual({ ...before, title: '暴雨' })
    expect(assets.resolveRef(canvas, 'var_char-li-hua-base')).toMatchObject({ assetId: a.id })
    expect(assets.resolveRef(canvas, 'var_char-li-hua-base-2')).toMatchObject({ assetId: b.id })
  })

  it('deduplicates images and elects primary images independently for each state', async () => {
    const { assets, canvas, images: [one, two, three] } = await setup()
    const asset = assets.upsert(canvas, { ...character, variants: [{ stateKey: 'wet', title: '雨天' }] }, origin)
    const base = asset.defaultVariantId
    const wet = assets.get(asset.id).variants.find(variant => variant.stateKey === 'wet')
    if (!wet) throw new Error('Missing wet state')
    const first = assets.addImage(base, one, { caption: '正面' })
    expect(isUuidV7(first.id)).toBe(true)
    expect(first.isPrimary).toBe(true)
    expect(assets.addImage(base, one)).toEqual(first)
    const other = assets.addImage(wet.id, three)
    const second = assets.addImage(base, two)
    expect(second.isPrimary).toBe(false)
    const promoted = assets.addImage(base, two, { isPrimary: true })
    expect(promoted).toEqual({ ...second, isPrimary: true })
    expect(() => assets.addImage(wet.id, one)).toThrow(expect.objectContaining({ code: 'HUA_ASSET_CONFLICT' }))
    const detail = assets.get(asset.id)
    expect(detail.images).toHaveLength(3)
    expect(detail.images).toEqual(expect.arrayContaining([{ ...first, isPrimary: false }, promoted, other]))
    expect(other.isPrimary).toBe(true)
    expect(first.isPrimary).toBe(true)
  })

  it('renders stable references in creation order and budgets whole keys including whitespace', async () => {
    const { assets, canvas, images: [media] } = await setup()
    const li = assets.upsert(canvas, { ...character, description: '雨夜\n"车站"' }, origin)
    assets.addImage(li.defaultVariantId, media, { caption: '正面' })
    const expected = [
      '@char_li "Li" "雨夜\\n\\"车站\\""',
      '  @var_char-li-base "默认"',
      '    @img_1 * "正面"',
    ].join('\n')
    const full = assets.manifest(canvas)
    expect(full.text).toBe(expected)
    expect(assets.manifest(canvas, { maxTokens: Buffer.byteLength(expected) })).toEqual(full)
    expect([...full.refs.keys()]).toEqual(['char_li', 'var_char-li-base', 'img_1'])
    const first = expected.slice(0, expected.indexOf('\n'))
    const reduced = assets.manifest(canvas, { maxTokens: Buffer.byteLength(first + '\n  @var_char-li-base') - 1 })
    expect(reduced.text).toBe(first)
    expect([...reduced.refs.keys()]).toEqual(['char_li'])
    expect(assets.manifest(canvas, { maxTokens: 0 })).toEqual({ text: '', refs: new Map() })
    for (const maxTokens of [-1, 1.5, Infinity]) {
      expect(() => assets.manifest(canvas, { maxTokens })).toThrow(expect.objectContaining({ code: 'HUA_ASSET_INVALID_INPUT' }))
    }
    assets.upsert(canvas, { ...character, description: '长'.repeat(5000) }, origin)
    expect(assets.manifest(canvas).text).toBe(expected.replace(first, '@char_li "Li"'))
  })

  it('keeps filtered manifest lines and their lookup index in sync without exposing IDs', async () => {
    const { assets, project, canvas, images: [media] } = await setup()
    const prop = assets.upsert(project, { type: 'prop', name: '钥匙', description: '铜制\n旧物' }, origin)
    const scene = assets.upsert(project, { type: 'scene', name: '门厅' }, origin)
    const image = assets.addImage(prop.defaultVariantId, media, { caption: '侧面' })
    expect(assets.list(project, { type: 'scene' })).toEqual([scene])
    const { text, refs } = assets.manifest(project, { type: 'prop' })
    expect(text).toContain('钥匙')
    expect(text).toContain('侧面')
    expect(text).not.toContain('门厅')
    expect(text).not.toContain(media)
    expect(text).not.toContain(prop.id)
    expect(text.split('\n').map(line => line.trim().split(' ')[0])).toEqual([...refs.keys()].map(key => '@' + key))
    expect(refs.size).toBe(3)
    expect(refs.get(image.refKey)).toEqual({
      kind: 'image', assetId: prop.id, variantId: prop.defaultVariantId, imageId: image.id, mediaId: media,
    })
    for (const [key, value] of refs) {
      expect(assets.resolveRef(project, '@' + key)).toEqual(value)
      expect(assets.resolveRef(canvas, key)).toBeUndefined()
    }
    const short = assets.manifest(project, { includeImages: false })
    expect(short.refs.has(image.refKey)).toBe(false)
    expect(short.text).not.toContain(image.refKey)
    expect(short.refs.has(scene.refKey)).toBe(true)
    expect(assets.resolveRef(project, '@@' + image.refKey)).toBeUndefined()
  })

  it('selects an image by explicit variant, text state, episode binding, then default state', async () => {
    const { assets, canvas, images: [baseMedia, wetMedia, formalMedia] } = await setup()
    const asset = assets.upsert(canvas, {
      ...character,
      variants: [
        { stateKey: 'wet', title: '雨天' },
        { stateKey: 'formal', title: '正装' },
        { stateKey: 'unpictured', title: '未绘制' },
      ],
    }, origin)
    const variants = assets.get(asset.id).variants
    const wet = variants.find(item => item.stateKey === 'wet')
    const formal = variants.find(item => item.stateKey === 'formal')
    const unpictured = variants.find(item => item.stateKey === 'unpictured')
    if (!wet || !formal || !unpictured) throw new Error('Missing asset state')
    const baseImage = assets.addImage(asset.defaultVariantId, baseMedia)
    const wetImage = assets.addImage(wet.id, wetMedia)
    const formalImage = assets.addImage(formal.id, formalMedia)
    const selected = (text?: string, episodeVariantId?: typeof formal.id) =>
      assets.resolveRef(canvas, asset.refKey, {
        ...(text === undefined ? {} : { text }),
        ...(episodeVariantId === undefined ? {} : { episodeVariantId }),
      })

    expect(selected(`@${wet.refKey} 正装`, formal.id)).toMatchObject({ imageId: wetImage.id })
    expect(selected('雨天', formal.id)).toMatchObject({ imageId: wetImage.id })
    expect(selected(undefined, formal.id)).toMatchObject({ imageId: formalImage.id })
    expect(selected()).toMatchObject({ imageId: baseImage.id })
    expect(selected(`@${unpictured.refKey} 雨天`, formal.id)).toMatchObject({ imageId: wetImage.id })
    expect(assets.resolveRef(canvas, `@${wet.refKey}`, { episodeVariantId: formal.id }))
      .toMatchObject({ imageId: wetImage.id })
    expect(assets.resolveRef(canvas, `@${wetImage.refKey}`, { text: '无关文本' }))
      .toMatchObject({ imageId: wetImage.id })
    expect(selected(`@@${unpictured.refKey}`, formal.id)).toMatchObject({ imageId: formalImage.id })
    expect(selected(`foo_@${unpictured.refKey}`, formal.id)).toMatchObject({ imageId: formalImage.id })
  })

  it('updates and removes image bindings without reusing their reference keys', async () => {
    const { assets, canvas, images: [one, two, three] } = await setup()
    const asset = assets.upsert(canvas, {
      ...character, variants: [{ stateKey: 'wet', title: '雨天' }],
    }, origin)
    const wet = assets.get(asset.id).variants.find(item => item.stateKey === 'wet')
    if (!wet) throw new Error('Missing wet state')
    const first = assets.addImage(asset.defaultVariantId, one)
    const second = assets.addImage(asset.defaultVariantId, two)
    expect(assets.updateImage(second.id, { caption: '背面', isPrimary: true })).toMatchObject({
      caption: '背面', isPrimary: true,
    })
    expect(assets.get(asset.id).images).toContainEqual({ ...first, isPrimary: false })
    expect(assets.get(asset.id).images).toContainEqual({ ...second, caption: '背面', isPrimary: true })
    assets.removeImage(second.id)
    expect(assets.resolveRef(canvas, second.refKey)).toBeUndefined()
    const replacement = assets.addImage(wet.id, three)
    expect(replacement.refKey).not.toBe(second.refKey)
  })

  it('rejects invalid references, renames and partial state updates without changing any records', async () => {
    const { assets, canvas, images, voice } = await setup()
    expect(() => assets.get(newAssetId())).toThrow(AssetError)
    expect(() => assets.get(newAssetId())).toThrow(expect.objectContaining({ code: 'HUA_ASSET_NOT_FOUND' }))
    expect(() => assets.addImage(newVariantId(), images[0])).toThrow(expect.objectContaining({ code: 'HUA_ASSET_VARIANT_NOT_FOUND' }))
    const a = assets.upsert(canvas, character, origin)
    const b = assets.upsert(canvas, { ...character, name: 'Bo' }, origin)
    const before = assets.get(a.id)
    expect(() => assets.upsert(canvas, { ...character, id: a.id, name: b.name }, origin))
      .toThrow(expect.objectContaining({ code: 'HUA_ASSET_CONFLICT' }))
    expect(() => assets.upsert(canvas, { ...character, name: '  ' }, origin))
      .toThrow(expect.objectContaining({ code: 'HUA_ASSET_INVALID_INPUT' }))
    expect(() => assets.upsert(canvas, { type: 'prop', name: '球', voiceMediaId: voice }, origin))
      .toThrow(expect.objectContaining({ code: 'HUA_ASSET_INVALID_INPUT' }))
    expect(() => assets.upsert(canvas, {
      ...character, description: 'changed', variants: [
        { stateKey: 'ok', title: '正常' },
        { stateKey: 'wet', title: '淋湿', inheritsFromVariantId: b.defaultVariantId },
      ],
    }, origin)).toThrow(expect.objectContaining({ code: 'HUA_ASSET_VARIANT_NOT_FOUND' }))
    expect(assets.get(a.id)).toEqual(before)
    expect(assets.list(canvas)).toHaveLength(2)
  })

  it('retains soft-deleted reference keys in reservedRefs for collision-free previews', async () => {
    const { assets, canvas, project } = await setup()
    expect(assets.reservedRefs(canvas)).toEqual([])
    const alice = assets.upsert(canvas, { type: 'character', name: 'Alice' }, origin)
    expect(assets.reservedRefs(canvas)).toContain(alice.refKey)
    expect(assets.reservedRefs(project)).toEqual([])
    assets.delete(alice.id)
    expect(assets.list(canvas)).toEqual([])
    expect(assets.reservedRefs(canvas)).toContain(alice.refKey)
    const recreated = assets.upsert(canvas, { type: 'character', name: 'Alice' }, origin)
    expect(recreated.refKey).toBe('char_alice-2')
    expect(assets.reservedRefs(canvas)).toEqual(expect.arrayContaining(['char_alice', 'char_alice-2']))
  })

  it('rejects duplicate names when createOnly is true while preserving default by-name upsert', async () => {
    const { assets, canvas } = await setup()
    const alice = assets.upsert(canvas, { type: 'character', name: 'Alice', description: 'Original' }, origin)

    expect(() => assets.upsert(canvas, {
      type: 'character', name: 'alice', description: null, createOnly: true,
    }, origin)).toThrow(expect.objectContaining({ code: 'HUA_ASSET_CONFLICT' }))
    expect(() => assets.upsert(canvas, {
      type: 'character', name: ' Ａｌｉｃｅ ', description: null, createOnly: true,
    }, origin)).toThrow(expect.objectContaining({ code: 'HUA_ASSET_CONFLICT' }))
    expect(() => assets.upsert(canvas, {
      id: alice.id, type: 'character', name: 'Alice', createOnly: true,
    }, origin)).toThrow(expect.objectContaining({ code: 'HUA_ASSET_INVALID_INPUT' }))
    expect(assets.get(alice.id).description).toBe('Original')

    // Default upsert without createOnly still updates by normalized name.
    const updated = assets.upsert(canvas, { type: 'character', name: 'alice', description: 'Updated' }, origin)
    expect(updated.id).toBe(alice.id)
    expect(updated.description).toBe('Updated')
  })

  it('copies states, images and voices into another scope and keeps both sides independent', async () => {
    const { assets, canvas, project, voice, images: [first, second, third] } = await setup()
    const source = assets.upsert(canvas, { ...character, description: '渔夫', voiceMediaId: voice }, origin)
    assets.changeVoice(source.id, third, 'bind')
    const old = () => assets.get(source.id)
    assets.upsert(canvas, { ...character, variants: [{ stateKey: 'wet', title: '淋湿' }] }, origin)
    const wet = old().variants.find(item => item.stateKey === 'wet')!
    assets.upsert(canvas, { ...character, variants: [{ stateKey: 'torn', title: '破损', inheritsFromVariantId: wet.id }] }, origin)
    assets.addImage(source.defaultVariantId, first, { caption: '正面' })
    assets.addImage(wet.id, second)
    const before = old()

    const agent = { author: 'agent', sessionId: 'copy', callId: 'call' } as const
    const copy = assets.copy(source.id, project, {}, agent as Parameters<StoryAssets['copy']>[3])
    expect(copy).toMatchObject({ name: 'Li', description: '渔夫', scope: project, voiceMediaId: voice, origin: { author: 'agent' } })
    const detail = assets.get(copy.id)
    expect(detail.voices).toEqual([voice, third])
    expect(detail.variants.map(({ stateKey, title }) => [stateKey, title])).toEqual([['base', '默认'], ['wet', '淋湿'], ['torn', '破损']])
    const copiedWet = detail.variants.find(item => item.stateKey === 'wet')!
    expect(detail.variants.find(item => item.stateKey === 'torn')?.inheritsFromVariantId).toBe(copiedWet.id)
    expect(detail.images.map(({ variantId, mediaId, caption, isPrimary }) => [variantId, mediaId, caption, isPrimary]))
      .toEqual([[copy.defaultVariantId, first, '正面', true], [copiedWet.id, second, null, true]])
    const sourceIds = new Set<string>([before.id, ...before.variants.map(item => item.id), ...before.images.map(item => item.id)])
    expect([detail.id, ...detail.variants.map(item => item.id), ...detail.images.map(item => item.id)].filter(id => sourceIds.has(id))).toEqual([])
    expect(old()).toEqual(before)

    assets.upsert(project, { id: copy.id, type: 'character', name: '阿力', description: '船夫' }, origin)
    assets.removeImage(detail.images[0]!.id)
    expect(old()).toEqual(before)
    const kept = assets.get(copy.id)
    assets.delete(source.id)
    expect(assets.get(copy.id)).toEqual(kept)
  })

  it('refuses to merge a copy into a same-name asset and accepts a new name', async () => {
    const { assets, canvas, project } = await setup()
    const source = assets.upsert(canvas, { ...character, description: '渔夫' }, origin)
    const existing = assets.upsert(project, { ...character, description: '船夫' }, origin)
    expect(() => assets.copy(source.id, project, {}, origin)).toThrow(expect.objectContaining({ code: 'HUA_ASSET_CONFLICT' }))
    expect(() => assets.copy(source.id, project, { name: ' ' }, origin)).toThrow(expect.objectContaining({ code: 'HUA_ASSET_INVALID_INPUT' }))
    expect(() => assets.copy(newAssetId(), project, {}, origin)).toThrow(expect.objectContaining({ code: 'HUA_ASSET_NOT_FOUND' }))
    expect(assets.list(project)).toEqual([existing])
    const copy = assets.copy(source.id, project, { name: 'Li 2' }, origin)
    expect(copy).toMatchObject({ name: 'Li 2', description: '渔夫' })
    expect(assets.get(existing.id).description).toBe('船夫')
  })
}
