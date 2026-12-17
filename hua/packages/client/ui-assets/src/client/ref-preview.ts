/** Pure presentation helpers for story assets: stable @ref preview, duplicate detection, filtering, and error mapping. */
import type { AssetErrorCode, AssetId, AssetType, AssetView } from '@hua/story-assets/types'
import type { AssetsLocaleKey } from './locales.ts'

/** Ordered asset categories rendered in filters and creation controls. */
export const ASSET_TYPES: readonly AssetType[] = ['character', 'scene', 'prop']

const REF_PREFIXES: Record<AssetType, string> = {
  character: 'char',
  scene: 'scene',
  prop: 'prop',
}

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
    if (asset.name.toLocaleLowerCase('und').includes(needle)) return true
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

const KNOWN_CODES: Readonly<Record<AssetErrorCode, AssetsLocaleKey>> = {
  HUA_ASSET_CONFLICT: 'errorConflict',
  HUA_ASSET_INVALID_INPUT: 'errorInvalidInput',
  HUA_ASSET_NOT_FOUND: 'errorNotFound',
  HUA_ASSET_VARIANT_NOT_FOUND: 'errorNotFound',
  HUA_ASSET_MEDIA_INVALID: 'errorInvalidInput',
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
