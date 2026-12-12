import { createHash } from 'node:crypto'
import { z } from 'zod'
import { assetAnchorRenderKey, StoryAssetTypeSchema, type StoryAssetProductionContext } from '@mina/contracts/modules/story-assets'
import type { EntityExtraction } from './schema'

const text = z.string().trim().min(1).max(10_000)
const key = z.string().trim().min(1).max(160)
const population = z.object({
  mode: z.enum(['unknown', 'empty', 'extras', 'subjects']),
  description: z.string().trim().max(4_000).optional(),
  // A subject written as a bare ref names that character and says nothing more about them.
  subjects: z.array(z.preprocess(value => typeof value === 'string' ? { assetRef: value } : value,
    z.object({ assetRef: key, stateKey: key.optional(), placement: z.string().trim().max(1_000).optional() }))).max(80).optional(),
})

/** Model-only facts. No database IDs, recipes, task drafts or repeated cross-table deltas. */
export const AssetFactSchema = z.object({
  ref: key,
  assetType: StoryAssetTypeSchema,
  name: z.string().trim().min(1).max(160),
  description: text,
  aliases: z.array(key).max(80).default([]),
  states: z.array(z.object({
    key,
    title: z.string().trim().min(1).max(160),
    description: text,
    // An empty parent is no parent.
    inheritsFrom: z.preprocess(value => value === '' ? undefined : value, key.optional()),
    population: population.optional(),
    excerpt: z.string().trim().min(1).max(8_000).optional(),
    // What the description supplies that the source does not state.
    assumed: z.string().trim().max(600).optional(),
    segments: z.array(key).max(100).default([]),
    // The main image is supplied automatically; only its visual brief is optional.
    imageDescription: z.string().trim().max(8_000).optional(),
    views: z.array(z.object({
      title: z.string().trim().min(1).max(160),
      description: text,
      purpose: z.string().trim().min(1).max(2_000),
      excerpt: z.string().trim().min(1).max(8_000),
      population: population.optional(),
    })).max(12).default([]),
  })).max(80),
})
export const AssetFactsSchema = z.object({
  assets: z.array(AssetFactSchema).max(80),
  unresolved: z.array(z.string().trim().min(1).max(300)).max(40).default([]),
})
export type AssetFact = z.infer<typeof AssetFactSchema>
export type AssetFacts = z.infer<typeof AssetFactsSchema>
export interface ExtractionInventoryAsset {
  refKey: string
  assetType: string
  name?: string
  aliases?: string[]
  description?: string | undefined
  variantStateKeys?: string[]
  variantSummaries?: Array<{ id?: string; isDefault?: boolean; stateKey: string; description?: string | undefined; title: string; refKey: string; inheritsFromVariantId?: string | undefined; productionContext?: StoryAssetProductionContext | undefined }>
  variants?: Array<{ id?: string; isDefault?: boolean; stateKey: string; description?: string | undefined; title?: string; refKey?: string; inheritsFromVariantId?: string | undefined; productionContext?: StoryAssetProductionContext | undefined }>
}

/** An asset image depicts only its own asset; named people in a view are shot material, not view content. */
const imagePopulation = (value: AssetFact['states'][number]['views'][number]['population']) => value && value.mode !== 'subjects'
  ? { mode: value.mode, ...(value.description ? { description: value.description } : {}) }
  : undefined

/** The state an asset's other states derive from. */
export const defaultStateKey = (asset: ExtractionInventoryAsset | undefined): string => {
  const variants = asset?.variantSummaries ?? asset?.variants ?? []
  return variants.find(variant => variant.isDefault)?.stateKey
    ?? (asset?.variantStateKeys?.includes('base') || variants.some(variant => variant.stateKey === 'base') ? 'base' : variants[0]?.stateKey ?? asset?.variantStateKeys?.[0] ?? 'base')
}

/** Convert facts to the durable internal delta; legacy plans continue to use that same shape. */
export function factsToExtraction(facts: AssetFacts, inventory: readonly ExtractionInventoryAsset[]): EntityExtraction {
  const result: EntityExtraction = { newEntities: [], identityLinks: [], updates: [], stateChanges: [],
    referenceRequests: [], usages: [], mentions: [], unresolved: facts.unresolved }
  for (const fact of facts.assets) {
    const existing = inventory.find(asset => asset.refKey === fact.ref)
    if (existing) {
      result.mentions.push(existing.refKey)
      if (fact.description !== existing.description) result.updates.push({ refKey: existing.refKey, description: fact.description })
      for (const alias of [fact.name, ...fact.aliases].filter(alias => alias !== existing.name && !existing.aliases?.includes(alias))) {
        result.identityLinks.push({ existingRefKey: existing.refKey, alias, reason: 'Source identifies this name as the same existing asset.' })
      }
    } else result.newEntities.push({ tempRef: fact.ref, assetType: fact.assetType, name: fact.name, description: fact.description, aliases: fact.aliases })
    for (const state of fact.states) {
      const current = (existing?.variantSummaries ?? existing?.variants)?.find(variant => variant.stateKey === state.key)
      const registered = (!existing && state.key === 'base') || current || existing?.variantStateKeys?.includes(state.key)
      // The default state is where the others start, and a state is not its own parent: neither has one to record.
      const parent = state.key === defaultStateKey(existing) || state.inheritsFrom === state.key ? undefined : state.inheritsFrom
      const assumed = state.assumed ?? ''
      const unchanged = current && current.description === state.description && current.title === state.title
        && (!state.population || JSON.stringify(state.population) === JSON.stringify(current.productionContext?.population))
        && assumed === (current.productionContext?.assumed ?? '')
      result.stateChanges.push({ refKey: fact.ref, stateKey: state.key, title: state.title, description: state.description,
        action: unchanged ? 'reuse' : registered ? 'update' : 'create', ...(parent ? { inheritsFrom: parent } : {}),
        // A look once marked as assumed stays marked until an extraction or the author says otherwise.
        ...((state.population || state.excerpt || assumed || current?.productionContext?.assumed) ? { productionContext: {
          ...(assumed || current?.productionContext?.assumed ? { assumed } : {}),
          ...(state.population ? { population: state.population } : {}),
          ...(state.excerpt ? { evidence: [{ excerpt: state.excerpt }] } : {}),
        } } : {}),
      })
      const anchor = assetAnchorRenderKey(fact.assetType)
      const storedAnchor = current?.productionContext?.references?.find(reference => reference.renderKey === anchor)
      // Re-extraction must not replace a hand-edited reference merely to adopt the new protocol.
      if (!unchanged || state.imageDescription || !current) result.referenceRequests!.push({ refKey: fact.ref, stateKey: state.key,
        ...(storedAnchor ?? { renderKey: anchor,
          title: state.title, description: state.imageDescription || state.description,
          ...(state.excerpt ? { evidence: { excerpt: state.excerpt } } : {}),
        }),
        ...(state.imageDescription ? { description: state.imageDescription } : {}),
      })
      for (const view of state.views) {
        const digest = createHash('sha256').update(JSON.stringify([view.title, view.description])).digest('hex').slice(0, 16)
        const population = imagePopulation(view.population)
        result.referenceRequests!.push({ refKey: fact.ref, stateKey: state.key, renderKey: `view-${digest}`,
          title: view.title, description: view.description, purpose: view.purpose, evidence: { excerpt: view.excerpt },
          ...(population ? { population } : {}),
        })
      }
      for (const segmentKey of state.segments.length ? state.segments : [undefined]) result.usages!.push({
        refKey: fact.ref, stateKey: state.key, renderKeys: [anchor], ...(segmentKey ? { segmentKey } : {}),
        ...(state.excerpt ? { evidence: { excerpt: state.excerpt } } : {}),
      })
    }
  }
  return result
}

const identity = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase()

/** Reconcile only exact unambiguous identity names; no similarity-based guesses. */
export function reconcileAssetFacts(facts: AssetFact[], inventory: readonly ExtractionInventoryAsset[]): AssetFact[] {
  const refs = new Map<string, string>()
  const baseKeys = new Map<string, string>()
  for (const fact of facts) {
    const exact = inventory.find(asset => asset.refKey === fact.ref)
    const matches = inventory.filter(asset => asset.assetType === fact.assetType && [asset.name ?? '', ...(asset.aliases ?? [])].some(name => identity(name) === identity(fact.name)))
    const existing = exact ?? (matches.length === 1 ? matches[0] : undefined)
    refs.set(fact.ref, existing?.refKey ?? fact.ref)
    if (!existing && fact.states.length && !fact.states.some(state => state.key === 'base')) baseKeys.set(fact.ref, fact.states[0]!.key)
  }
  const key = (ref: string, value: string) => baseKeys.get(ref) === value ? 'base' : value
  const population = (value: AssetFact['states'][number]['population']) => value && ({ ...value,
    ...(value.subjects ? { subjects: value.subjects.map(subject => ({ ...subject, assetRef: refs.get(subject.assetRef) ?? subject.assetRef,
      ...(subject.stateKey ? { stateKey: key(subject.assetRef, subject.stateKey) } : {}) })) } : {}),
  })
  return facts.map(fact => ({ ...fact, ref: refs.get(fact.ref)!, states: (fact.states.length ? fact.states
    : inventory.some(asset => asset.refKey === refs.get(fact.ref)) ? [] : [{ key: 'base', title: fact.name, description: fact.description, segments: [], views: [] }])
    .map(state => ({ ...state, key: key(fact.ref, state.key),
      ...(state.inheritsFrom ? { inheritsFrom: key(fact.ref, state.inheritsFrom) } : {}),
      ...(state.population ? { population: population(state.population)! } : {}),
      views: state.views.map(view => ({ ...view, ...(view.population ? { population: population(view.population)! } : {}) })),
    })),
  }))
}
