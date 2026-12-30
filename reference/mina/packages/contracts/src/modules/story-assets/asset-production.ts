import type { ScenePopulation, AssetReferenceRequirement, StoryAsset, StoryAssetImage, StoryAssetVariant } from './story-asset.schemas'

export const assetAnchorRenderKey = (type: StoryAsset['assetType']): string =>
  type === 'character' ? 'identity_anchor' : type === 'scene' ? 'space_anchor' : 'object_anchor'

const withoutNamedSubjects = (population: ScenePopulation): ScenePopulation => ({
  mode: population.mode === 'subjects' ? 'unknown' : population.mode,
  ...(population.description ? { description: population.description } : {}),
})

/**
 * What a reference image depicts. An asset image shows only its own asset: the anonymous
 * population (mode and description) of the state or the reference still applies, but named
 * identities (subjects) are never drawn into it — a person placed in a space is a shot keyframe,
 * composed at video compile time. The named subjects stay on the state as story presence.
 */
export function assetReferencePopulation(asset: StoryAsset, variant: StoryAssetVariant,
  reference: AssetReferenceRequirement | undefined): ScenePopulation | undefined {
  const population = reference?.population ?? assetVariantPopulation(asset, variant)
  return population && withoutNamedSubjects(population)
}

export function assetReferenceRequirements(asset: StoryAsset, variant: StoryAssetVariant): AssetReferenceRequirement[] {
  const anchor = assetAnchorRenderKey(asset.assetType)
  const requested = variant.productionContext?.references ?? []
  const byKey = new Map(requested.map(item => [item.renderKey, item]))
  return [byKey.get(anchor) ?? { renderKey: anchor, title: variant.title, description: variant.description ?? asset.description ?? '' },
    ...[...byKey.values()].filter(item => item.renderKey !== anchor)]
}

export function assetVariantPopulation(asset: StoryAsset, variant: StoryAssetVariant): ScenePopulation | undefined {
  const visited = new Set<string>()
  let current: StoryAssetVariant | undefined = variant
  while (current && !visited.has(current.id)) {
    if (current.productionContext?.population) return current.productionContext.population
    visited.add(current.id)
    current = asset.variants.find(item => item.id === current?.inheritsFromVariantId)
  }
  return undefined
}

/** Content revision deliberately excludes recipe/image writes and timestamps. */
export function assetReferenceRevision(asset: StoryAsset, variant: StoryAssetVariant, renderKey: string): string {
  const visited = new Set<string>()
  const lineage: unknown[] = []
  let current: StoryAssetVariant | undefined = variant
  while (current && !visited.has(current.id)) {
    visited.add(current.id)
    // Only what the image shows: who of the cast is present in the story does not change it.
    const population = current.productionContext?.population
    lineage.push([current.stateKey, current.description ?? '', population ? withoutNamedSubjects(population) : null])
    current = asset.variants.find(item => item.id === current?.inheritsFromVariantId)
  }
  const ref = variant.productionContext?.references?.find(item => item.renderKey === renderKey)
  const source = JSON.stringify([asset.assetType, asset.description, asset.attributes, lineage,
    ref ? [ref.renderKey, ref.description, ref.population, ...(ref.kind ? [ref.kind] : [])] : renderKey])
  let hash = 2166136261
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619)
  return `asset-v1-${(hash >>> 0).toString(36)}`
}

/** An image the person supplied: their own upload (or attached picture), not one rendered here. */
export const assetImageSuppliedByPerson = (image: Pick<StoryAssetImage, 'supplied'>): boolean => image.supplied === true

export function imageMatchesAssetReference(asset: StoryAsset, variant: StoryAssetVariant,
  requirement: AssetReferenceRequirement, image: Pick<StoryAssetImage, 'variantId' | 'profile'> & Partial<Pick<StoryAssetImage, 'supplied'>>, styleRevision?: string): boolean {
  if (image.variantId !== variant.id) return false
  // The person's own picture is the fact the description retells (docs/design/agent-plaza/34 §5.3):
  // a rewritten description or a new style does not make it stale. Only their asking for a redo replaces it.
  if (assetImageSuppliedByPerson(image)) return (image.profile?.renderKey ?? assetAnchorRenderKey(asset.assetType)) === requirement.renderKey
  if (styleRevision && image.profile?.styleRevision && image.profile.styleRevision !== styleRevision) return false
  const key = image.profile?.renderKey ?? assetAnchorRenderKey(asset.assetType)
  if (key !== requirement.renderKey) return false
  if (image.profile?.sourceRevision && image.profile.sourceRevision !== assetReferenceRevision(asset, variant, key)) return false
  const population = assetReferencePopulation(asset, variant, requirement)
  if (population && population.mode !== 'unknown') {
    if (image.profile?.population?.mode !== population.mode) return false
    if (population.subjects?.some(subject => !image.profile?.population?.subjects?.some(candidate =>
      candidate.assetRef === subject.assetRef && (!subject.stateKey || candidate.stateKey === subject.stateKey)))) return false
  }
  return true
}

/**
 * Whether an image still depicts its state as the state is now: made for the
 * current identity/state/view content and style. An image made before a later edit
 * needs a human to confirm it before it is used by default.
 */
export function assetImageIsCurrent(asset: StoryAsset, variant: StoryAssetVariant,
  image: Pick<StoryAssetImage, 'variantId' | 'profile'> & Partial<Pick<StoryAssetImage, 'supplied'>>, options: { styleRevision?: string | undefined } = {}): boolean {
  const key = image.profile?.renderKey ?? assetAnchorRenderKey(asset.assetType)
  const requirement = assetReferenceRequirements(asset, variant).find(ref => ref.renderKey === key)
  if (!requirement) return false
  return imageMatchesAssetReference(asset, variant, requirement, image, options.styleRevision)
}

/** What about an image is older than its state is now; empty when it is current. */
export type AssetImageOutdatedReason = 'style' | 'description' | 'population' | 'view'

/**
 * Why an image no longer matches its state as the state is now. These are facts for whoever
 * uses the image (docs/design/agent-plaza/35): an outdated image is still the image the state
 * has, never "no image". The person's own picture is never outdated (34 §5.3).
 */
export function assetImageOutdatedReasons(asset: StoryAsset, variant: StoryAssetVariant,
  image: Pick<StoryAssetImage, 'variantId' | 'profile'> & Partial<Pick<StoryAssetImage, 'supplied'>>,
  options: { styleRevision?: string | undefined } = {}): AssetImageOutdatedReason[] {
  const key = image.profile?.renderKey ?? assetAnchorRenderKey(asset.assetType)
  const requirement = assetReferenceRequirements(asset, variant).find(ref => ref.renderKey === key)
  if (!requirement) return ['view']
  if (assetImageSuppliedByPerson(image)) return []
  const reasons: AssetImageOutdatedReason[] = []
  if (options.styleRevision && image.profile?.styleRevision && image.profile.styleRevision !== options.styleRevision) reasons.push('style')
  if (image.profile?.sourceRevision && image.profile.sourceRevision !== assetReferenceRevision(asset, variant, key)) reasons.push('description')
  const population = assetReferencePopulation(asset, variant, requirement)
  if (population && population.mode !== 'unknown' && (image.profile?.population?.mode !== population.mode
    || population.subjects?.some(subject => !image.profile?.population?.subjects?.some(candidate =>
      candidate.assetRef === subject.assetRef && (!subject.stateKey || candidate.stateKey === subject.stateKey))))) reasons.push('population')
  return reasons
}

/** The image a state reference binds, and what about it is outdated (empty when current). */
export interface AssetStateBinding {
  image: StoryAssetImage
  outdated: AssetImageOutdatedReason[]
}

/**
 * Default references follow the chosen image, including a supplementary picture
 * promoted by the author. A revision mismatch is reported without changing faces.
 * A named supplementary request can only use its own pictures.
 */
export function assetStateBinding(asset: StoryAsset, variant: StoryAssetVariant,
  options: { styleRevision?: string | undefined; renderKey?: string | undefined } = {}): AssetStateBinding | undefined {
  const view = options.renderKey && options.renderKey !== assetAnchorRenderKey(asset.assetType) ? options.renderKey : undefined
  const candidates = asset.images.filter(image => image.variantId === variant.id && (!view || image.profile?.renderKey === view))
  const chosen = candidates.find(image => image.isPrimary)
    ?? candidates.findLast(image => assetImageIsCurrent(asset, variant, image, options)) ?? candidates.at(-1)
  return chosen ? { image: chosen, outdated: assetImageOutdatedReasons(asset, variant, chosen, options) } : undefined
}

/** {@link assetStateBinding}'s image: what a state reference resolves to. */
export function assetStateDefaultImage(asset: StoryAsset, variant: StoryAssetVariant,
  options: { styleRevision?: string | undefined } = {}): StoryAssetImage | undefined {
  return assetStateBinding(asset, variant, options)?.image
}

/**
 * Whether a recorded binding of a state reference (`@var_…`) still is what the reference binds
 * now, judged by {@link assetStateBinding} itself so a compiled shot and its staleness can never
 * disagree. `unknown` when the ref is not a state of these assets.
 */
export function assetStateBindingChanged(assets: readonly StoryAsset[], ref: string, media: string,
  options: { styleRevision?: string | undefined; noImageMedia: string }): 'same' | 'changed' | 'unknown' {
  for (const asset of assets) {
    const variant = asset.variants.find(item => item.refKey === ref)
    if (!variant) continue
    if (media === options.noImageMedia) return assetStateBinding(asset, variant, options) ? 'changed' : 'same'
    const bound = assetStateBinding(asset, variant, options)
    return bound?.image.mediaObjectId === media ? 'same' : 'changed'
  }
  return 'unknown'
}

/** Planned additional views of a state that no current image covers yet; suggestions, never readiness blockers. */
export function assetStateSuggestedReferences(asset: StoryAsset, variant: StoryAssetVariant, styleRevision?: string): AssetReferenceRequirement[] {
  const anchor = assetAnchorRenderKey(asset.assetType)
  return assetReferenceRequirements(asset, variant).filter(ref => ref.renderKey !== anchor
    && !asset.images.some(image => imageMatchesAssetReference(asset, variant, ref, image, styleRevision)))
}

export function assetReferenceCoverage(asset: StoryAsset, variant: StoryAssetVariant, renderKeys?: readonly string[], styleRevision?: string) {
  return assetReferenceRequirements(asset, variant).filter(ref => !renderKeys?.length || renderKeys.includes(ref.renderKey))
    .map(requirement => {
      const bound = assetStateBinding(asset, variant, { renderKey: requirement.renderKey, styleRevision })
      return { requirement, images: bound ? [bound.image] : [], outdated: bound?.outdated ?? [] }
    })
}

export function assetStyleRevision(style: { prompt: string; negativePrompt?: string | undefined } | undefined): string {
  const source = JSON.stringify([style?.prompt ?? '', style?.negativePrompt ?? ''])
  let hash = 2166136261
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619)
  return `style-v1-${(hash >>> 0).toString(36)}`
}
