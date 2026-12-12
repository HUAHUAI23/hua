import { createHash } from 'node:crypto'
import type { ScenePopulation, StoryAssetProductionContext } from '@mina/contracts/modules/story-assets'
import type { EntityExtraction } from './schema'

const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24)
export const extractionStateKey = (key: string): string => /^[a-z0-9][a-z0-9-]{0,119}$/.test(key)
  ? key : `state-${digest(key)}`

export const mapPopulationRefs = (population: ScenePopulation | undefined, resolve: (ref: string) => string,
  stateKey: (key: string) => string = key => key): ScenePopulation | undefined => population && ({ ...population,
  ...(population.subjects ? { subjects: population.subjects.map(subject => ({ ...subject,
    assetRef: resolve(subject.assetRef), ...(subject.stateKey ? { stateKey: stateKey(subject.stateKey) } : {}),
  })) } : {}),
})

export const mapProductionRefs = (context: StoryAssetProductionContext | undefined, resolve: (ref: string) => string,
  stateKey: (key: string) => string = key => key): StoryAssetProductionContext | undefined => context && ({ ...context,
  ...(context.population ? { population: mapPopulationRefs(context.population, resolve, stateKey)! } : {}),
  ...(context.references ? { references: context.references.map(reference => ({ ...reference,
    ...(reference.population ? { population: mapPopulationRefs(reference.population, resolve, stateKey)! } : {}),
  })) } : {}),
})

/** Never guess identity from prose or independently rename the two ends of a reference. */
export function normalizeExtractionIdentifiers(raw: EntityExtraction): EntityExtraction {
  const refs = new Map(raw.newEntities.flatMap(entity => {
    if (!entity.tempRef) return []
    const prefix = entity.assetType === 'character' ? 'char' : entity.assetType === 'scene' ? 'scene' : 'prop'
    const canonical = new RegExp(`^${prefix}_[a-z0-9][a-z0-9-]*$`).test(entity.tempRef)
      ? entity.tempRef : `${prefix}_pending-${digest(entity.tempRef)}`
    return [[entity.tempRef, canonical] as const]
  }))
  const resolve = (ref: string) => refs.get(ref) ?? ref
  return { ...raw,
    newEntities: raw.newEntities.map(entity => ({ ...entity,
      ...(entity.tempRef ? { tempRef: resolve(entity.tempRef) } : {}),
      ...(entity.baseProductionContext ? { baseProductionContext: mapProductionRefs(entity.baseProductionContext, resolve, extractionStateKey)! } : {}),
    })),
    stateChanges: raw.stateChanges.map(change => ({ ...change, refKey: resolve(change.refKey), stateKey: extractionStateKey(change.stateKey),
      ...(change.inheritsFrom ? { inheritsFrom: change.inheritsFrom.startsWith('var_') ? change.inheritsFrom : extractionStateKey(change.inheritsFrom) } : {}),
      ...(change.productionContext ? { productionContext: mapProductionRefs(change.productionContext, resolve, extractionStateKey)! } : {}),
    })),
    ...(raw.referenceRequests ? { referenceRequests: raw.referenceRequests.map(reference => ({ ...reference,
      refKey: resolve(reference.refKey), stateKey: extractionStateKey(reference.stateKey),
      ...(reference.population ? { population: mapPopulationRefs(reference.population, resolve, extractionStateKey)! } : {}),
    })) } : {}),
    ...(raw.usages ? { usages: raw.usages.map(usage => ({ ...usage, refKey: resolve(usage.refKey), stateKey: extractionStateKey(usage.stateKey) })) } : {}),
  }
}

/** Referential integrity belongs in the existing bounded protocol repair, before writes. */
export function extractionReferenceErrors(raw: EntityExtraction, assets: Array<{ refKey: string; assetType: string }>): string[] {
  const characters = new Set([...assets.filter(asset => asset.assetType === 'character').map(asset => asset.refKey),
    ...raw.newEntities.filter(entity => entity.assetType === 'character').flatMap(entity => entity.tempRef ? [entity.tempRef] : [])])
  const errors: string[] = []
  const population = (value: ScenePopulation | undefined, path: string) => {
    for (const [index, subject] of (value?.subjects ?? []).entries()) {
      if (!characters.has(subject.assetRef)) errors.push(`${path}.subjects.${index}.assetRef "${subject.assetRef}" has no declared character. Use the EXACT newEntities.tempRef or an existing character ref; do not invent a second pending alias.`)
    }
  }
  const context = (value: StoryAssetProductionContext | undefined, path: string) => {
    population(value?.population, `${path}.population`)
    value?.references?.forEach((ref, index) => population(ref.population, `${path}.references.${index}.population`))
  }
  raw.newEntities.forEach((entity, index) => context(entity.baseProductionContext, `newEntities.${index}.baseProductionContext`))
  raw.stateChanges.forEach((change, index) => context(change.productionContext, `stateChanges.${index}.productionContext`))
  raw.referenceRequests?.forEach((ref, index) => population(ref.population, `referenceRequests.${index}.population`))
  return errors
}
