import { extractReferences } from '@mina/contracts/modules/agent/reference'
import type { StoryAsset, StoryAssetSummary } from '@mina/contracts/modules/story-assets'
import type { MinaLocale } from '@mina/i18n'

import type { CompileUploadReference } from '../../compiler/compiler-types'
import {
  buildAssetCatalog,
  buildAssetIdentityIndex,
  buildAssetIndex,
  buildAssetManifest,
  buildUploadsListing,
  type AssetIdentityIndexEpisodeContext,
  type AssetManifestOptions,
} from './asset-manifest'

/**
 * How the selected assets are rendered for the model.
 *
 * `full` carries descriptions, images, and voices for production;
 * `identity` carries names, aliases, identity summaries, and states for
 * extraction reconciliation; `index` carries type, ref, and name only.
 */
export type AssetContextMode = 'full' | 'identity' | 'index'

/**
 * Budget for index-mode chains: how much of the scope reaches the model,
 * not how much reaches matching.
 *
 * Matching always runs over the whole scope, because `buildChainContext`
 * loads summaries without a cap, so ranking is trustworthy at any
 * library size and a literal mention can never be ranked out. That is
 * what keeps an extraction chain from re-creating an asset it already
 * has — `uniqueAssetRefKey` resolves a ref-key collision by suffixing,
 * so a duplicate would land silently. The budget only decides how much
 * of the tail is worth spending attention on.
 */
export const ASSET_INDEX_LIMIT = 400

/**
 * Names shorter than this match on ref keys only. Chinese has no word
 * boundaries, so a single-character asset name is a substring of most
 * longer words containing it: 箭 matches 断箭, 图 matches 江防图, 帐
 * matches 军帐. Two characters is the floor rather than a stricter
 * guard, because ordinary Chinese names are two characters (周瑜,
 * 鲁肃) and excluding them would disable name matching almost
 * everywhere.
 */
const MIN_MATCHABLE_NAME_LENGTH = 2

export interface SelectAssetContextInput {
  assets: StoryAssetSummary[]
  /** Assets the previous shot selected; decisive for pronoun-only shots. */
  carryOverRefKeys?: string[]
  /**
   * Identity mode only: which state this episode is on and where each
   * state came from, so an extraction can tell an inherited costume
   * state from one this episode established.
   */
  episode?: AssetIdentityIndexEpisodeContext
  /** The text this selection is for: one shot, or the whole user request. */
  focusText: string
  limit: number
  locale: MinaLocale
  mode: AssetContextMode
  /**
   * Text covering the whole run, such as an entire storyboard. An asset
   * named once in an establishing shot stays available to every later
   * shot that only refers to it indirectly.
   */
  poolText?: string
  /**
   * Ref keys a semantic recall pass judged this run to use. Ranked
   * below every literal signal and above library order: it never
   * displaces evidence, it only replaces arbitrary filler.
   */
  semanticRefKeys?: string[]
  uploads?: CompileUploadReference[]
}

export interface SelectedAssetContext {
  /** The selected summaries, in rank order; hydrate these when rendering full. */
  assets: StoryAssetSummary[]
  /**
   * Assets some signal actually pointed at, as opposed to filler taken
   * in library order. Callers use it to tell a saturated selection from
   * one that is padding.
   */
  matchedCount: number
  /** Rendered manifest plus the current-message uploads listing. */
  text: string
  /** Assets the budget could not carry, for quality reporting. */
  truncatedCount: number
  /**
   * Per shot only: why an asset is in the manifest. `named` — the shot's text names it;
   * `previous` — the shot before used it and this one does not name it. Unmarked assets are the
   * episode's others, offered so the model can match a person, place or object by meaning when
   * the text does not use its name.
   */
  evidence?: Map<string, 'named' | 'previous'>
}

const normalize = (text: string): string => text.toLowerCase()

const mentionsRefKey = (asset: StoryAssetSummary, normalized: string): boolean =>
  normalized.includes(asset.refKey.toLowerCase()) ||
  asset.imageRefKeys.some((refKey) => normalized.includes(refKey.toLowerCase())) ||
  asset.variantRefKeys.some((refKey) => normalized.includes(refKey.toLowerCase())) ||
  asset.voiceRefKeys.some((refKey) => normalized.includes(refKey.toLowerCase()))

const mentionsName = (asset: StoryAssetSummary, normalized: string): boolean =>
  [asset.name, ...asset.aliases].some((name) =>
    name.length >= MIN_MATCHABLE_NAME_LENGTH && normalized.includes(name.toLowerCase()))

const mentions = (asset: StoryAssetSummary, normalized: string): boolean =>
  mentionsRefKey(asset, normalized) || mentionsName(asset, normalized)

const explicitRefKeys = (text: string): Set<string> =>
  new Set(extractReferences(text).map((reference) => reference.refKey))

const isExplicit = (asset: StoryAssetSummary, refKeys: Set<string>): boolean =>
  refKeys.has(asset.refKey) ||
  asset.imageRefKeys.some((refKey) => refKeys.has(refKey)) ||
  asset.variantRefKeys.some((refKey) => refKeys.has(refKey)) ||
  asset.voiceRefKeys.some((refKey) => refKeys.has(refKey))

/** Priority ladder; lower ranks survive truncation. */
const EXPLICIT_RANK = 0
const FOCUS_RANK = 1
const CARRY_OVER_RANK = 2
const POOL_RANK = 3
const SEMANTIC_RANK = 4
const REMAINDER_RANK = 5

/**
 * The single place asset context is built for a prompt.
 *
 * A dropped asset is unrecoverable — chains forbid inventing ref keys,
 * so an asset the manifest omits is one the model cannot reference at
 * all and the shot silently loses its reference image. Selection
 * therefore ranks before it truncates, so the budget is spent on the
 * best-evidenced assets rather than on whatever `listAssets` happened
 * to order first.
 *
 * Selection is responsible for recall, not resolution: a shot that
 * says "she turns and walks to the door" matches nothing by name and
 * fills its slots from carry-over, leaving the pronoun for the model
 * that is writing the shot and holds the neighbouring shots.
 */
export const selectAssetContext = (input: SelectAssetContextInput): SelectedAssetContext => {
  const explicit = explicitRefKeys(input.focusText)
  const carryOver = new Set(input.carryOverRefKeys ?? [])
  const semantic = new Set(input.semanticRefKeys ?? [])
  const focus = normalize(input.focusText)
  const pool = input.poolText === undefined ? undefined : normalize(input.poolText)

  const rank = (asset: StoryAssetSummary): number => {
    if (isExplicit(asset, explicit)) {
      return EXPLICIT_RANK
    }
    if (mentions(asset, focus)) {
      return FOCUS_RANK
    }
    if (carryOver.has(asset.refKey)) {
      return CARRY_OVER_RANK
    }
    if (pool !== undefined && mentions(asset, pool)) {
      return POOL_RANK
    }
    if (semantic.has(asset.refKey)) {
      return SEMANTIC_RANK
    }
    return REMAINDER_RANK
  }

  const ranked = input.assets
    .map((asset) => ({ asset, rank: rank(asset) }))
    .sort((left, right) => left.rank - right.rank)

  // Explicit refs are the director's declaration, so the window widens
  // rather than dropping one.
  const explicitCount = ranked.filter((entry) => entry.rank === EXPLICIT_RANK).length
  const selected = ranked.slice(0, Math.max(input.limit, explicitCount)).map((entry) => entry.asset)

  return {
    assets: selected,
    matchedCount: ranked.filter((entry) => entry.rank < REMAINDER_RANK).length,
    text: [
      selected.length > 0 && input.mode === 'index' ? buildAssetIndex(selected, input.locale).text : undefined,
      selected.length > 0 && input.mode === 'identity'
        ? buildAssetIdentityIndex(selected, input.locale, input.episode ?? {}).text
        : undefined,
      buildUploadsListing(input.uploads ?? [], input.locale),
    ].filter(Boolean).join('\n\n'),
    truncatedCount: input.assets.length - selected.length,
  }
}

/**
 * Full-mode rendering, which needs hydrated assets. Kept separate from
 * selection because hydration is asynchronous and only the handful of
 * assets a shot renders should pay for it.
 */
export const renderAssetManifest = (
  assets: StoryAsset[],
  locale: MinaLocale,
  uploads: CompileUploadReference[] = [],
  options: AssetManifestOptions = {},
): string =>
  [
    assets.length > 0 ? buildAssetManifest(assets, locale, options).text : undefined,
    buildUploadsListing(uploads, locale),
  ].filter(Boolean).join('\n\n')

/**
 * Storyboard rendering after bounded hydration. Keep the selected order and
 * scope; assets without hydrated details remain available in the name index.
 */
export const renderAssetCatalog = (
  selectedAssets: StoryAssetSummary[],
  hydratedAssets: StoryAsset[],
  locale: MinaLocale,
  uploads: CompileUploadReference[] = [],
  options: AssetManifestOptions = {},
): string => {
  const hydratedById = new Map(hydratedAssets.map(asset => [asset.id, asset]))
  const catalogAssets = selectedAssets.flatMap(asset => hydratedById.get(asset.id) ?? [])
  const indexOnlyAssets = selectedAssets.filter(asset => !hydratedById.has(asset.id))
  return [
    catalogAssets.length ? buildAssetCatalog(catalogAssets, locale, options) : undefined,
    indexOnlyAssets.length ? buildAssetIndex(indexOnlyAssets, locale).text : undefined,
    buildUploadsListing(uploads, locale),
  ].filter(Boolean).join('\n\n')
}

export interface SelectShotAssetContextsInput {
  assets: StoryAssetSummary[]
  limit: number
  locale: MinaLocale
  /** Ref keys from a semantic recall pass over the whole run. */
  semanticRefKeys?: string[]
  /** Shot bodies in storyboard order. */
  shotTexts: string[]
  uploads?: CompileUploadReference[]
}

/**
 * Selection for a whole fanned-out run, in shot order.
 *
 * Carry established context forward for implicit scenes and pronouns, but
 * never fill unused slots with subjects from future scenes. Compute this
 * before fan-out so concurrent shots and partial revisions agree.
 */
export const selectShotAssetContexts = (
  input: SelectShotAssetContextsInput,
): SelectedAssetContext[] => {
  const poolText = input.shotTexts.join('\n\n')
  const contexts: SelectedAssetContext[] = []
  // When the whole episode fits the budget, every shot sees every asset (ranked, and marked by
  // what the shot's text says), so a person, place or object written differently from its asset
  // name can still be chosen by meaning. Literal matching decides order, never availability.
  const wholeLibrary = input.assets.length <= input.limit
  const allScenes = input.assets.filter(asset => asset.assetType === 'scene')
  // What each shot established, for the next one to carry over: its selection, or with the whole
  // library on offer, only what its text named and what it carried itself.
  const established: StoryAssetSummary[][] = []
  for (const [index, focusText] of input.shotTexts.entries()) {
    const explicit = explicitRefKeys(focusText)
    const normalized = normalize(focusText)
    const direct = input.assets.filter(asset => isExplicit(asset, explicit) || mentionsName(asset, normalized))
    const scenes = direct.filter(asset => asset.assetType === 'scene')
    const previous = established[index - 1] ?? []
    const changedScene = scenes.length > 0 && !scenes.some(scene => previous.some(asset => asset.id === scene.id))
    const hasCharacters = direct.some(asset => asset.assetType === 'character')
    const carryOver = previous.filter(asset => asset.assetType === 'character'
      ? !hasCharacters || !changedScene
      : !changedScene && (asset.assetType !== 'scene' || !scenes.length))
    // A budget is a ceiling, not a requirement to fill the manifest with cast
    // from later scenes. Preserve inherited context for pronoun-only shots.
    // A shot that names no known place also sees every scene of the episode: the previous
    // shot's scene is only one candidate, so a place written in other words is not forced
    // onto the last location.
    const semantic = input.assets.filter(asset => input.semanticRefKeys?.includes(asset.refKey))
    const available = wholeLibrary
      ? input.assets
      : [...new Map([
          ...direct, ...carryOver,
          ...(scenes.length ? [] : allScenes),
          ...(direct.length || carryOver.length ? [] : semantic),
        ].map(asset => [asset.id, asset])).values()]
    const selected = selectAssetContext({
      assets: available,
      carryOverRefKeys: carryOver.map(asset => asset.refKey),
      focusText,
      limit: input.limit,
      locale: input.locale,
      mode: 'full',
      poolText,
      ...(input.semanticRefKeys ? { semanticRefKeys: input.semanticRefKeys } : {}),
      ...(input.uploads ? { uploads: input.uploads } : {}),
    })
    const directIds = new Set(direct.map(asset => asset.id))
    const evidence = new Map<string, 'named' | 'previous'>()
    for (const asset of selected.assets) {
      if (directIds.has(asset.id)) evidence.set(asset.refKey, 'named')
      else if (carryOver.some(entry => entry.id === asset.id)) evidence.set(asset.refKey, 'previous')
    }
    contexts.push({ ...selected, evidence })
    established.push(wholeLibrary ? [...new Map([...direct, ...carryOver].map(asset => [asset.id, asset])).values()] : selected.assets)
  }
  return contexts
}
