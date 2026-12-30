/** In-memory provider for consumers that do not load a database or media store. */
import { imageGroups, imageRequest, outdated, placement } from './image-policy.ts'
import type { StylePromptProfile } from '@hua/style-profiles'
import type { AssetVideo } from '@hua/contracts'
import type { MediaObjectId } from '@hua/ids'
import { editVoices, replacePrimary } from './voices.ts'
import { assetKey, variantRefs } from './names.ts'
import {
  AssetError, newAssetId, newAssetImageId, newVariantId,
  type AssetImageId, type ImageRequest, type AssetDetail, type AssetFilter, type AssetId, type AssetImage, type AssetScope,
  type AssetVariant, type AssetView, type StoryAssets, type VariantId, type VariantInput,
} from './contract.ts'
import { buildAssetManifest } from './manifest.ts'
import { selectAssetImage } from './image-selection.ts'

const prefixes = { character: 'char', scene: 'scene', prop: 'prop' }

function segment(text: string): string {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

// Readable keys follow mina's variant-ref convention. Numeric keys cover non-Latin names.
function allocateKey(prefix: string, slug: string, taken: Set<string>): string {
  let key = `${prefix}_${slug || 1}`
  for (let i = 2; taken.has(key); i++) key = `${prefix}_${slug ? slug + '-' : ''}${i}`
  taken.add(key)
  return key
}

function mergeVariants(
  asset: AssetView, current: readonly AssetVariant[], inputs: readonly VariantInput[], taken: Set<string>,
): AssetVariant[] {
  const variants = new Map(current.map(variant => [variant.stateKey, variant]))
  const createKey = (state: string) => allocateKey('var', `${segment(asset.refKey)}-${segment(state) || 'state'}`, taken)
  if (!variants.has('base')) {
    variants.set('base', {
      id: asset.defaultVariantId, assetId: asset.id, stateKey: 'base', title: '默认', refKey: createKey('base'),
    })
  }
  const seen = new Set<string>()
  for (const input of inputs) {
    const stateKey = input.stateKey.trim()
    const title = input.title.trim()
    if (!stateKey || !title || seen.has(stateKey)) throw new AssetError('HUA_ASSET_INVALID_INPUT')
    seen.add(stateKey)
    const prior = variants.get(stateKey)
    const parent = input.inheritsFromVariantId
    if (parent !== undefined) {
      if (!current.some(variant => variant.id === parent)) throw new AssetError('HUA_ASSET_VARIANT_NOT_FOUND')
      if (prior && prior.inheritsFromVariantId !== parent) throw new AssetError('HUA_ASSET_INVALID_INPUT')
    }
    variants.set(stateKey, prior ? { ...prior, title } : {
      id: newVariantId(), assetId: asset.id, stateKey, title, refKey: createKey(stateKey),
      ...(parent === undefined ? {} : { inheritsFromVariantId: parent }),
    })
  }
  return [...variants.values()]
}

function fakeVideo(mediaId: MediaObjectId): AssetVideo {
  return { mediaId, mime: 'video/mp4', poster: 'poster', durationMs: 1000, bytes: 1024 }
}

function summary({ videos: _videos, voices: _voices, variants, images: _images, ...view }: AssetDetail): AssetView {
  return structuredClone({ ...view, variantRefs: variantRefs(variants) })
}

/**
 * Creates a fresh story asset service. Media IDs are treated as available.
 * @returns An isolated store with the same synchronous calls as the Host service.
 */
export function createFakeStoryAssets(styleFor: (scope: AssetScope) => StylePromptProfile | undefined = () => undefined): StoryAssets {
  const completed = new Map<string, AssetImageId>()
  const revisions = new Map<AssetImageId, ImageRequest>()
  const nodes = new Map<string, NonNullable<AssetDetail['imageNodes']>[number]>()
  function selected(asset: AssetDetail, variantId: VariantId) {
    return asset.variants.map(v => v.id === variantId ? { ...v, selectionVersion: (v.selectionVersion ?? 0) + 1 } : v)
  }
  const records = new Map<AssetId, AssetDetail>()
  const reserved = new Map<string, Set<string>>()
  function keys(scope: AssetScope): Set<string> {
    const scopeKey = `${scope.kind}:${scope.id}`
    let result = reserved.get(scopeKey)
    if (!result) reserved.set(scopeKey, result = new Set())
    return result
  }
  function select(scope: AssetScope, filter?: AssetFilter) {
    return [...records.values()].filter(asset =>
      asset.scope.kind === scope.kind && asset.scope.id === scope.id &&
      (filter?.type === undefined || filter.type === asset.type))
  }

  return {
    list(scope, filter) {
      return select(scope, filter).map(summary)
    },
    reservedRefs(scope) {
      return [...keys(scope)]
    },
    get(id) {
      const record = records.get(id)
      if (!record) throw new AssetError('HUA_ASSET_NOT_FOUND')
      const images = record.images.map(image => {
        const request = revisions.get(image.id)
        const variant = record.variants.find(v => v.id === image.variantId)
        if (!request || !variant) return image
        const current = imageRequest(record, variant, styleFor(record.scope), 'primary')
        return outdated(image, current, request.descriptionRevision, request.styleRevision)
      })
      const imageNodes = [...nodes.values()].filter(node => record.variants.some(v => v.id === node.variantId))
      return structuredClone({ ...record, variantRefs: variantRefs(record.variants), ...imageGroups(images), ...(imageNodes.length && { imageNodes }) })
    },
    upsert(scope, input, origin) {
      const name = input.name.normalize('NFKC').trim()
      if (!name || (input.voiceMediaId != null && input.type !== 'character') || (input.createOnly && input.id !== undefined)) {
        throw new AssetError('HUA_ASSET_INVALID_INPUT')
      }
      const scoped = select(scope)
      const normalizedKey = name.toLocaleLowerCase('und')
      const match = scoped.find(asset => asset.type === input.type && asset.name.toLocaleLowerCase('und') === normalizedKey)
      if (input.createOnly && match) throw new AssetError('HUA_ASSET_CONFLICT')
      const prior = input.id === undefined ? match : scoped.find(asset => asset.id === input.id)
      if (input.id !== undefined && !prior) throw new AssetError('HUA_ASSET_NOT_FOUND')
      if (prior && (prior.type !== input.type || (match && match.id !== prior.id))) {
        throw new AssetError('HUA_ASSET_CONFLICT')
      }
      if (input.videoMediaId && !input.createOnly) throw new AssetError('HUA_ASSET_INVALID_INPUT')
      const videos = input.videoMediaId ? [fakeVideo(input.videoMediaId)] : prior?.videos ?? []
      const view: AssetView = {
        videoCount: videos.length,
        id: prior?.id ?? newAssetId(), scope: { ...scope }, name, type: input.type, origin: { ...origin },
        refKey: prior?.refKey ?? allocateKey(prefixes[input.type], segment(name), keys(scope)),
        defaultVariantId: prior?.defaultVariantId ?? newVariantId(),
        description: input.description === undefined ? prior?.description ?? null : input.description,
        voiceMediaId: input.voiceMediaId === undefined ? prior?.voiceMediaId ?? null : input.voiceMediaId,
      }
      const taken = keys(scope)
      const variants = mergeVariants(view, prior?.variants ?? [], input.variants ?? [], taken)
      for (const variant of variants) taken.add(variant.refKey)
      records.set(view.id, { ...view, videos, voices: replacePrimary(prior?.voices ?? [], input.voiceMediaId), variants, images: prior?.images ?? [] })
      return structuredClone({ ...view, variantRefs: variantRefs(variants) })
    },
    copy(id, scope, { name }, origin) {
      const source = this.get(id)
      const { type, description, voices, voiceMediaId, videos, videoCount } = source
      const created = this.upsert(scope, { type, name: name ?? source.name, description, createOnly: true }, origin)
      const taken = keys(scope)
      const ids = new Map(source.variants.map(item => [item.id, item.stateKey === 'base' ? created.defaultVariantId : newVariantId()]))
      const copied = (id: VariantId): VariantId => ids.get(id) ?? created.defaultVariantId
      const base = this.get(created.id).variants
      const variants = source.variants.flatMap(item => {
        if (item.stateKey === 'base') return base
        return [{
          id: copied(item.id), assetId: created.id, stateKey: item.stateKey, title: item.title,
          refKey: allocateKey('var', `${segment(created.refKey)}-${segment(item.stateKey) || 'state'}`, taken),
          ...(item.inheritsFromVariantId && { inheritsFromVariantId: copied(item.inheritsFromVariantId) }),
        }]
      })
      const images = source.images.map(item => ({
        ...item, id: newAssetImageId(), assetId: created.id, variantId: copied(item.variantId), refKey: allocateKey('img', '', taken),
      }))
      const view = { ...created, voiceMediaId, videoCount }
      records.set(created.id, { ...view, videos, voices, variants, images })
      return structuredClone({ ...view, variantRefs: variantRefs(variants) })
    },
    changeVideo(id, { mediaId, action }) {
      const asset = records.get(id)
      if (!asset) throw new AssetError('HUA_ASSET_NOT_FOUND')
      const exists = asset.videos.some(item => item.mediaId === mediaId)
      if (action === 'bind' && exists) return structuredClone(asset.videos)
      if (action === 'remove' && !exists) throw new AssetError('HUA_ASSET_INVALID_INPUT')
      const videos = action === 'bind' ? [...asset.videos, fakeVideo(mediaId)] : asset.videos.filter(item => item.mediaId !== mediaId)
      records.set(id, { ...asset, videos, videoCount: videos.length })
      return structuredClone(videos)
    },
    changeVoice(id, mediaId, action) {
      const asset = records.get(id)
      if (!asset) throw new AssetError('HUA_ASSET_NOT_FOUND')
      const voices = editVoices(asset, mediaId, action)
      records.set(id, { ...asset, voices, voiceMediaId: voices[0] ?? null })
      return [...voices]
    },
    delete(id) {
      if (!records.delete(id)) throw new AssetError('HUA_ASSET_NOT_FOUND')
    },
    deleteVariant(id) {
      const asset = [...records.values()].find(record => record.variants.some(variant => variant.id === id))
      const variant = asset?.variants.find(item => item.id === id)
      if (!asset || !variant) throw new AssetError('HUA_ASSET_VARIANT_NOT_FOUND')
      if (variant.stateKey === 'base' || asset.variants.some(item => item.inheritsFromVariantId === id)) {
        throw new AssetError('HUA_ASSET_CONFLICT')
      }
      records.set(asset.id, {
        ...asset,
        variants: asset.variants.filter(item => item.id !== id),
        images: asset.images.filter(image => image.variantId !== id),
      })
    },
    setImageNode(variantId, nodeId, resultPolicy) {
      const owner = nodes.get(nodeId)
      if (owner && owner.variantId !== variantId) throw new AssetError('HUA_ASSET_CONFLICT')
      nodes.set(nodeId, { nodeId, variantId, resultPolicy })
    },
    applyImageResults(variantId, taskId, request, outputs, link) {
      const receipt = completed.get(taskId)
      if (receipt) {
        link?.(receipt)
        return
      }
      const asset = [...records.values()].find(record => record.variants.some(v => v.id === variantId))
      const variant = asset?.variants.find(v => v.id === variantId)
      if (!asset || !variant) throw new AssetError('HUA_ASSET_VARIANT_NOT_FOUND')
      if (asset.images.some(item => outputs.includes(item.mediaId) && item.variantId !== variantId)) throw new AssetError('HUA_ASSET_CONFLICT')
      let first: AssetImageId | undefined
      let record = asset
      const generated: AssetImageId[] = []
      for (const [i, mediaId] of [...new Set(outputs)].entries()) {
        const target = placement(request, variant, i === 0)
        const matches = record.images.filter(item => item.mediaId === mediaId)
        const existing = target.candidateReason ? matches.find(item => item.candidateReason)
          : matches.find(item => !item.candidateReason) ?? matches[0]
        if (existing && !target.candidateReason && !existing.candidateReason && (!target.isPrimary || existing.isPrimary)) {
          first ??= existing.id
          continue
        }
        const image: AssetImage = {
          id: existing?.id ?? newAssetImageId(), assetId: asset.id, variantId, mediaId, ...target, caption: existing?.caption ?? null,
          refKey: existing?.refKey ?? allocateKey('img', '', keys(asset.scope)),
        }
        first ??= image.id
        generated.push(image.id)
        const images = record.images.map(item => item.id === image.id ? image
          : image.isPrimary && item.variantId === variantId ? { ...item, isPrimary: false } : item)
        if (!existing) images.push(image)
        record = { ...record, variants: image.isPrimary ? selected(record, variantId) : record.variants, images }
      }
      if (!first) throw new AssetError('HUA_ASSET_INVALID_INPUT')
      link?.(first)
      for (const id of generated) revisions.set(id, request)
      records.set(asset.id, record)
      completed.set(taskId, first)
    },
    addImage(variantId, mediaId, opts = {}) {
      const asset = [...records.values()].find(record => record.variants.some(variant => variant.id === variantId))
      if (!asset) throw new AssetError('HUA_ASSET_VARIANT_NOT_FOUND')
      const existing = asset.images.find(image => image.mediaId === mediaId && !image.candidateReason)
        ?? asset.images.find(image => image.mediaId === mediaId)
      if (existing && existing.variantId !== variantId) throw new AssetError('HUA_ASSET_CONFLICT')
      if (existing && (!opts.isPrimary || existing.isPrimary)) return { ...existing }

      if (existing) return this.updateImage(existing.id, { isPrimary: true })
      const isPrimary = opts.isPrimary === true || !asset.images.some(image => image.variantId === variantId && image.isPrimary)
      const image: AssetImage = {
        id: newAssetImageId(), assetId: asset.id, variantId, mediaId, isPrimary, caption: opts.caption ?? null,
        refKey: allocateKey('img', '', keys(asset.scope)),
      }
      const images = asset.images.map(item => {
        return isPrimary && item.variantId === variantId ? { ...item, isPrimary: false } : item
      })
      images.push(image)
      records.set(asset.id, { ...asset, images, variants: isPrimary ? selected(asset, variantId) : asset.variants })
      return { ...image }
    },
    updateImage(imageId, input) {
      const asset = [...records.values()].find(record => record.images.some(image => image.id === imageId))
      const prior = asset?.images.find(image => image.id === imageId)
      if (!asset || !prior) throw new AssetError('HUA_ASSET_NOT_FOUND')
      if (input.isPrimary && prior.candidateReason) {
        const original = asset.images.find(item => item.mediaId === prior.mediaId && !item.candidateReason)
        if (original) {
          this.removeImage(imageId)
          return this.updateImage(original.id, input)
        }
      }
      const { candidateReason: _reason, ...accepted } = prior
      const updated: AssetImage = {
        ...(input.isPrimary ? accepted : prior),
        ...(input.caption === undefined ? {} : { caption: input.caption }),
        ...(input.isPrimary === undefined ? {} : { isPrimary: input.isPrimary }),
      }
      records.set(asset.id, {
        ...asset,
        variants: updated.isPrimary === prior.isPrimary ? asset.variants : selected(asset, prior.variantId),
        images: asset.images.map(image => image.variantId === prior.variantId
          ? image.id === imageId
            ? updated
            : { ...image, isPrimary: input.isPrimary ? false : image.isPrimary }
          : image),
      })
      return { ...updated }
    },
    removeImage(imageId) {
      const asset = [...records.values()].find(record => record.images.some(image => image.id === imageId))
      if (!asset) throw new AssetError('HUA_ASSET_NOT_FOUND')
      const removed = asset.images.find(item => item.id === imageId)
      if (!removed) throw new AssetError('HUA_ASSET_NOT_FOUND')
      records.set(asset.id, {
        ...asset, images: asset.images.filter(image => image.id !== imageId),
        variants: removed.isPrimary ? selected(asset, removed.variantId) : asset.variants,
      })
    },
    manifest(scope, opts) {
      return buildAssetManifest(select(scope, opts).map(asset => this.get(asset.id)), opts)
    },
    resolveRef(scope, ref, options) {
      if (ref.startsWith('@@')) return undefined
      const key = assetKey(ref, () => select(scope))
      if (options) {
        const asset = select(scope).find(record => record.refKey === key)
        if (asset) {
          const image = selectAssetImage(this.get(asset.id), options)
          return image ? {
            kind: 'image', assetId: image.assetId, variantId: image.variantId,
            imageId: image.id, mediaId: image.mediaId,
          } : undefined
        }
        const owner = select(scope).find(record => record.images.some(image => image.refKey === key))
        const directImage = owner?.images.find(image => image.refKey === key)
        if (directImage) return {
          kind: 'image', assetId: directImage.assetId, variantId: directImage.variantId,
          imageId: directImage.id, mediaId: directImage.mediaId,
        }
        const variantOwner = select(scope).find(record => record.variants.some(variant => variant.refKey === key))
        const variant = variantOwner?.variants.find(item => item.refKey === key)
        const image = variant && variantOwner
          ? selectAssetImage(this.get(variantOwner.id), {
            ...options,
            text: `@${key}${options.text ? ` ${options.text}` : ''}`,
          })
          : undefined
        return image ? {
          kind: 'image', assetId: image.assetId, variantId: image.variantId,
          imageId: image.id, mediaId: image.mediaId,
        } : undefined
      }
      return buildAssetManifest(select(scope), { maxTokens: Number.MAX_SAFE_INTEGER }).refs.get(key)
    },
  }
}
