/** In-memory provider for consumers that do not load a database or media store. */
import {
  AssetError, newAssetId, newAssetImageId, newVariantId,
  type AssetDetail, type AssetFilter, type AssetId, type AssetImage, type AssetScope,
  type AssetVariant, type AssetView, type StoryAssets, type VariantInput,
} from './contract.ts'
import { buildAssetManifest } from './manifest.ts'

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

function summary({ variants: _variants, images: _images, ...view }: AssetDetail): AssetView {
  return structuredClone(view)
}

/**
 * Creates a fresh story asset service. Media IDs are treated as available.
 * @returns An isolated store with the same synchronous calls as the Host service.
 */
export function createFakeStoryAssets(): StoryAssets {
  const records = new Map<AssetId, AssetDetail>()
  function select(scope: AssetScope, filter?: AssetFilter) {
    return [...records.values()].filter(asset =>
      asset.scope.kind === scope.kind && asset.scope.id === scope.id &&
      (filter?.type === undefined || filter.type === asset.type))
  }

  return {
    list(scope, filter) {
      return select(scope, filter).map(summary)
    },
    get(id) {
      const record = records.get(id)
      if (!record) throw new AssetError('HUA_ASSET_NOT_FOUND')
      return structuredClone(record)
    },
    upsert(scope, input, origin) {
      const name = input.name.normalize('NFKC').trim()
      if (!name || (input.voiceMediaId != null && input.type !== 'character')) {
        throw new AssetError('HUA_ASSET_INVALID_INPUT')
      }
      const scoped = select(scope)
      const match = scoped.find(asset => asset.type === input.type && asset.name.toLowerCase() === name.toLowerCase())
      const prior = input.id === undefined ? match : scoped.find(asset => asset.id === input.id)
      if (input.id !== undefined && !prior) throw new AssetError('HUA_ASSET_NOT_FOUND')
      if (prior && (prior.type !== input.type || (match && match.id !== prior.id))) {
        throw new AssetError('HUA_ASSET_CONFLICT')
      }
      const view: AssetView = {
        id: prior?.id ?? newAssetId(), scope: { ...scope }, name, type: input.type, origin: { ...origin },
        refKey: prior?.refKey ?? allocateKey(prefixes[input.type], segment(name), new Set(scoped.map(asset => asset.refKey))),
        defaultVariantId: prior?.defaultVariantId ?? newVariantId(),
        description: input.description === undefined ? prior?.description ?? null : input.description,
        voiceMediaId: input.voiceMediaId === undefined ? prior?.voiceMediaId ?? null : input.voiceMediaId,
      }
      const taken = new Set(scoped.flatMap(asset => asset.variants.map(variant => variant.refKey)))
      const variants = mergeVariants(view, prior?.variants ?? [], input.variants ?? [], taken)
      records.set(view.id, { ...view, variants, images: prior?.images ?? [] })
      return structuredClone(view)
    },
    addImage(variantId, mediaId, opts = {}) {
      const asset = [...records.values()].find(record => record.variants.some(variant => variant.id === variantId))
      if (!asset) throw new AssetError('HUA_ASSET_VARIANT_NOT_FOUND')
      const existing = asset.images.find(image => image.mediaId === mediaId)
      if (existing && existing.variantId !== variantId) throw new AssetError('HUA_ASSET_CONFLICT')
      if (existing && (!opts.isPrimary || existing.isPrimary)) return { ...existing }

      const isPrimary = opts.isPrimary === true || !asset.images.some(image => image.variantId === variantId)
      const image: AssetImage = existing ? { ...existing, isPrimary } : {
        id: newAssetImageId(), assetId: asset.id, variantId, mediaId, isPrimary, caption: opts.caption ?? null,
        refKey: allocateKey('img', '', new Set(select(asset.scope).flatMap(row => row.images.map(item => item.refKey)))),
      }
      const images = asset.images.map(item => {
        if (item.id === image.id) return image
        return isPrimary && item.variantId === variantId ? { ...item, isPrimary: false } : item
      })
      if (!existing) images.push(image)
      records.set(asset.id, { ...asset, images })
      return { ...image }
    },
    manifest(scope, opts) {
      return buildAssetManifest(select(scope, opts), opts?.includeImages)
    },
    resolveRef(scope, ref) {
      return buildAssetManifest(select(scope)).refs.get(ref.replace(/^@/, ''))
    },
  }
}
