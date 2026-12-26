/** Pure presentation helpers for story assets: stable @ref/@var previews, inheritance chains, filtering, and error mapping. */
import type { MediaObjectId } from '@hua/ids'
import type {
  AssetDetail,
  AssetErrorCode,
  AssetId,
  AssetImage,
  AssetType,
  AssetVariant,
  AssetView,
  VariantId,
} from '@hua/story-assets/types'
import { MAX_ASSET_IMAGE_UPLOAD_BYTES } from '../types.ts'
import type { AssetsLocaleKey } from './locales.ts'

/** Same-origin prefix served by `@hua/media-store`'s `mediaRoute`. */
export const ASSET_MEDIA_ROUTE_PREFIX = '/hua/media'

/** Thumbnail recipe revision matching `@hua/media-store`. */
export const ASSET_MEDIA_THUMB_REV = '1'

/**
 * Build the same-origin thumbnail route URL for a persisted media object.
 * @param id - Stable media object ID.
 * @returns Same-origin `/hua/media/<id>?v=thumb&rev=1` URL.
 */
export function assetMediaThumbUrl(id: MediaObjectId): string {
  return `${ASSET_MEDIA_ROUTE_PREFIX}/${encodeURIComponent(id)}?v=thumb&rev=${ASSET_MEDIA_THUMB_REV}`
}

/** Ordered asset categories rendered in filters and creation controls. */
export const ASSET_TYPES: readonly AssetType[] = ['character', 'scene', 'prop']

const REF_PREFIXES: Record<AssetType, string> = {
  character: 'char',
  scene: 'scene',
  prop: 'prop',
}

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

function slug(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/**
 * Predict the stable `@ref` key assigned by the Host story-assets store.
 * @param type - Asset category (`character`, `scene`, or `prop`).
 * @param name - User-entered asset name.
 * @param takenRefKeys - Known refKeys already present in the active scope.
 * @returns The bare `refKey` (without leading `@`), or `null` when name is blank.
 */
export function previewAssetRefKey(
  type: AssetType,
  name: string,
  takenRefKeys: ReadonlySet<string> = new Set(),
): string | null {
  const normalized = name.normalize('NFKC').trim()
  if (!normalized) return null
  const base = `${REF_PREFIXES[type]}_${slug(normalized) || '1'}`
  let candidate = base
  for (let suffix = 2; takenRefKeys.has(candidate); suffix += 1) {
    candidate = `${base}-${suffix}`
  }
  return candidate
}

/**
 * Predict the stable `var_*` reference key assigned by the Host for a new variant.
 * @param assetRefKey - Bare `refKey` of the owning asset (without leading `@`).
 * @param stateKey - User-entered variant state key (e.g. `ep02` or `winter`).
 * @param takenRefKeys - Known reserved ref keys in the active scope.
 * @returns The bare `var_*` ref key, or `null` when `stateKey` is blank or `'base'`.
 */
export function previewVariantRefKey(
  assetRefKey: string,
  stateKey: string,
  takenRefKeys: ReadonlySet<string> = new Set(),
): string | null {
  const normalized = stateKey.normalize('NFKC').trim()
  if (!normalized || normalized === 'base') return null
  const base = `var_${slug(`${assetRefKey}-${normalized}`) || '1'}`
  let candidate = base
  for (let suffix = 2; takenRefKeys.has(candidate); suffix += 1) {
    candidate = `${base}-${suffix}`
  }
  return candidate
}

/**
 * Normalize an asset name with the Host's NFKC + trim + locale-independent lowercase rule.
 * @param name - Raw user input or stored asset name.
 * @returns Canonical key for duplicate-name comparison.
 */
export function normalizeAssetNameKey(name: string): string {
  return name.normalize('NFKC').trim().toLocaleLowerCase('und')
}

/**
 * Find an existing live asset in the same scope with the same type and normalized name.
 * @param assets - Live assets in the active scope.
 * @param type - Candidate asset category.
 * @param name - Candidate asset name.
 * @param excludeId - Asset ID to ignore when editing an existing record.
 * @returns Matching live asset, or `undefined` when no duplicate exists.
 */
export function findDuplicateStoryAsset(
  assets: readonly AssetView[],
  type: AssetType,
  name: string,
  excludeId?: AssetId,
): AssetView | undefined {
  const key = normalizeAssetNameKey(name)
  if (!key) return undefined
  return assets.find(asset =>
    asset.id !== excludeId
    && asset.type === type
    && normalizeAssetNameKey(asset.name) === key)
}

/**
 * Filter a list of story assets by optional category and free-text query.
 * Matches against `name`, `refKey` (with or without `@`), and `description`.
 * @param assets - Live assets in the current scope.
 * @param typeFilter - Active category filter, or `'all'` for all types.
 * @param search - Free-text search query.
 * @returns Filtered assets preserving Host order.
 */
export function filterStoryAssets(
  assets: readonly AssetView[],
  typeFilter: AssetType | 'all',
  search: string,
): readonly AssetView[] {
  const needle = search.trim().toLocaleLowerCase('und')
  const bareNeedle = needle.startsWith('@') ? needle.slice(1) : needle
  return assets.filter(asset => {
    if (typeFilter !== 'all' && asset.type !== typeFilter) return false
    if (!needle) return true
    if (asset.name.toLocaleLowerCase('und').includes(bareNeedle)) return true
    if (asset.refKey.toLocaleLowerCase('und').includes(bareNeedle)) return true
    if (`@${asset.refKey}`.toLocaleLowerCase('und').includes(needle)) return true
    if (asset.description?.toLocaleLowerCase('und').includes(needle)) return true
    return false
  })
}

/**
 * Count assets in each category for header summaries and filter chips.
 * @param assets - Live assets in the current scope.
 * @returns Per-type totals.
 */
export function countAssetsByType(assets: readonly AssetView[]): Record<AssetType, number> {
  const counts: Record<AssetType, number> = { character: 0, scene: 0, prop: 0 }
  for (const asset of assets) counts[asset.type] += 1
  return counts
}

/**
 * Resolve the localized label key for an asset category.
 * @param type - Asset category.
 * @returns Matching `huaAssets` locale key.
 */
export function assetTypeLocaleKey(type: AssetType): AssetsLocaleKey {
  switch (type) {
    case 'character': return 'typeCharacter'
    case 'scene': return 'typeScene'
    case 'prop': return 'typeProp'
  }
}

/**
 * Order variants with the default (`base`) state first while preserving Host order for others.
 * @param variants - Live variants belonging to one asset.
 * @param defaultVariantId - Asset's default variant ID.
 * @returns Ordered variants.
 */
export function orderAssetVariants(
  variants: readonly AssetVariant[],
  defaultVariantId: VariantId,
): readonly AssetVariant[] {
  const base: AssetVariant[] = []
  const others: AssetVariant[] = []
  for (const variant of variants) {
    if (variant.id === defaultVariantId || variant.stateKey === 'base') base.push(variant)
    else others.push(variant)
  }
  return [...base, ...others]
}

/**
 * Walk a variant's inheritance chain from child to root, guarded against cycles.
 * @param variants - All live variants of the asset.
 * @param variantId - Starting variant ID.
 * @returns Ordered chain `[variant, parent, ..., root]`.
 */
export function resolveVariantInheritanceChain(
  variants: readonly AssetVariant[],
  variantId: VariantId,
): readonly AssetVariant[] {
  const byId = new Map(variants.map(variant => [variant.id, variant]))
  const chain: AssetVariant[] = []
  const visited = new Set<VariantId>()
  let cursor = byId.get(variantId)
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id)
    chain.push(cursor)
    cursor = cursor.inheritsFromVariantId ? byId.get(cursor.inheritsFromVariantId) : undefined
  }
  return chain
}

/**
 * Sort variant images with the primary image first, preserving relative order for the rest.
 * @param images - Images bound to a single variant.
 * @returns Ordered images.
 */
export function sortVariantImages(images: readonly AssetImage[]): readonly AssetImage[] {
  const primary: AssetImage[] = []
  const rest: AssetImage[] = []
  for (const image of images) {
    if (image.isPrimary) primary.push(image)
    else rest.push(image)
  }
  return [...primary, ...rest]
}

/** One image inherited from an ancestor variant along the inheritance chain. */
export interface InheritedVariantImage {
  /** Image binding owned by an ancestor variant. */
  readonly image: AssetImage
  /** Ancestor variant that owns this image. */
  readonly fromVariant: AssetVariant
}

/** Resolved own and inherited images for a selected variant. */
export interface VariantImageResolution {
  /** Images directly bound to the selected variant (primary first). */
  readonly own: readonly AssetImage[]
  /** Images inherited from ancestor variants in nearest-parent-first order. */
  readonly inherited: readonly InheritedVariantImage[]
  /** Inheritance chain starting at the selected variant. */
  readonly chain: readonly AssetVariant[]
}

/**
 * Resolve own images and inherited preview images for a variant.
 * @param detail - Hydrated asset detail.
 * @param variantId - Selected variant ID.
 * @returns Own images, inherited ancestor images, and inheritance chain.
 */
export function resolveVariantImages(
  detail: AssetDetail,
  variantId: VariantId,
): VariantImageResolution {
  const chain = resolveVariantInheritanceChain(detail.variants, variantId)
  const own = sortVariantImages(detail.images.filter(image => image.variantId === variantId))
  const inherited: InheritedVariantImage[] = []
  for (const ancestor of chain.slice(1)) {
    const ancestorImages = sortVariantImages(detail.images.filter(image => image.variantId === ancestor.id))
    for (const image of ancestorImages) {
      inherited.push({ image, fromVariant: ancestor })
    }
  }
  return { own, inherited, chain }
}

/**
 * Check whether a MIME type is accepted for local asset image upload.
 * @param mime - File MIME type string.
 * @returns `true` for PNG, JPEG, WebP, or GIF.
 */
export function isAllowedAssetImageMime(mime: string): boolean {
  return ALLOWED_IMAGE_MIMES.has(mime)
}

/**
 * Check whether a picked image file size is within the allowed binary upload limit (> 0 and <= 20 MiB).
 * @param bytes - File byte size (`File.size`).
 * @returns `true` when non-empty and within {@link MAX_ASSET_IMAGE_UPLOAD_BYTES}.
 */
export function isAllowedAssetImageSize(bytes: number): boolean {
  return Number.isFinite(bytes) && bytes > 0 && bytes <= MAX_ASSET_IMAGE_UPLOAD_BYTES
}

const KNOWN_CODES: Readonly<Record<AssetErrorCode, AssetsLocaleKey>> = {
  HUA_ASSET_CONFLICT: 'errorConflict',
  HUA_ASSET_INVALID_INPUT: 'errorInvalidInput',
  HUA_ASSET_NOT_FOUND: 'errorNotFound',
  HUA_ASSET_VARIANT_NOT_FOUND: 'errorNotFound',
  HUA_ASSET_MEDIA_INVALID: 'errorMediaInvalid',
  HUA_ASSET_STORAGE_FAILED: 'errorStorage',
}

/**
 * Map a thrown remote or domain error to a localized `huaAssets` error key.
 * @param error - Error caught from a mutation or query.
 * @returns Localized message key.
 */
export function mapAssetErrorKey(error: unknown): AssetsLocaleKey {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && code in KNOWN_CODES) {
      return KNOWN_CODES[code as AssetErrorCode]
    }
    for (const [knownCode, localeKey] of Object.entries(KNOWN_CODES) as [AssetErrorCode, AssetsLocaleKey][]) {
      if (error.message.includes(knownCode)) return localeKey
    }
  }
  return 'errorGeneric'
}
