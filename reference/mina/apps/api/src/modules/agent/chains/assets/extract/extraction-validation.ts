import { assetAnchorRenderKey, type ScenePopulation, type StoryAssetProductionContext } from '@mina/contracts/modules/story-assets'
import { defaultStateKey, type ExtractionInventoryAsset } from './asset-facts'
import type { EntityExtraction } from './schema'

export interface ExtractionIssue { refKey: string; path: string; message: string }
const stateId = (ref: string, state: string) => `${ref}/${state}`

/** Validate before any write. Model-local refs have already been normalized together. */
export function extractionIssues(raw: EntityExtraction, inventory: readonly ExtractionInventoryAsset[]): ExtractionIssue[] {
  const issues: ExtractionIssue[] = []
  const add = (refKey: string, path: string, message: string) => issues.push({ refKey, path, message })
  const types = new Map(inventory.map(asset => [asset.refKey, asset.assetType]))
  const states = new Set<string>()
  const defaults = new Map<string, string>()
  const variantRefs = new Map<string, string>()
  const edges = new Map<string, Set<string>>()
  const owners = new Map<string, string>()
  const edge = (from: string, to: string) => { edges.set(from, new Set([...(edges.get(from) ?? []), to])) }
  for (const asset of inventory) {
    const defaultKey = defaultStateKey(asset)
    defaults.set(asset.refKey, defaultKey)
    states.add(stateId(asset.refKey, defaultKey))
    for (const key of asset.variantStateKeys ?? []) states.add(stateId(asset.refKey, key))
    for (const variant of asset.variantSummaries ?? asset.variants ?? []) {
      states.add(stateId(asset.refKey, variant.stateKey))
      if (variant.refKey) variantRefs.set(variant.refKey, stateId(asset.refKey, variant.stateKey))
      const parent = variant.inheritsFromVariantId ? (asset.variantSummaries ?? asset.variants ?? []).find(candidate => candidate.id === variant.inheritsFromVariantId) : undefined
      if (parent) edge(stateId(asset.refKey, variant.stateKey), stateId(asset.refKey, parent.stateKey))
    }
  }
  raw.newEntities.forEach((entity, index) => {
    const ref = entity.tempRef ?? entity.name
    if (types.has(ref)) add(ref, `newEntities.${index}`, 'Asset ref is already declared; reuse that identity.')
    types.set(ref, entity.assetType)
    defaults.set(ref, 'base')
    states.add(stateId(ref, 'base'))
  })
  const existingStates = new Set(states)
  const declared = new Map<string, string>()
  raw.stateChanges.forEach((change, index) => {
    const key = stateId(change.refKey, change.stateKey)
    const signature = JSON.stringify(change)
    if ((change.action === 'update' || change.action === 'reuse') && !existingStates.has(key)) add(change.refKey, `stateChanges.${index}`, 'Cannot update or reuse a state that is not registered.')
    if (declared.has(key) && declared.get(key) !== signature) add(change.refKey, `stateChanges.${index}`, 'Conflicting duplicate state.')
    declared.set(key, signature)
    states.add(key)
    owners.set(key, change.refKey)
  })
  const target = (ref: string, state: string | undefined, path: string) => {
    if (!types.has(ref)) add(ref, path, `Undeclared asset ${ref}.`)
    else if (state && !states.has(stateId(ref, state))) add(ref, path, `Undeclared state ${ref}/${state}.`)
  }
  // Named presence is story information; asset images never draw other identities, so it creates no edge.
  const populations = (owner: string, population: ScenePopulation | undefined, path: string) => {
    for (const [index, subject] of (population?.subjects ?? []).entries()) {
      const key = stateId(subject.assetRef, subject.stateKey ?? defaults.get(subject.assetRef) ?? 'base')
      if (types.get(subject.assetRef) !== 'character' || !states.has(key)) {
        add(owner, `${path}.subjects.${index}`, `Use a declared character and state: ${key}.`)
      }
    }
  }
  const references = (ref: string, state: string, context: StoryAssetProductionContext | undefined, path: string) => {
    const incoming = (raw.referenceRequests ?? []).filter(item => item.refKey === ref && item.stateKey === state)
    const type = types.get(ref)
    const anchor = assetAnchorRenderKey(type === 'scene' || type === 'prop' ? type : 'character')
    const keys = new Map<string, string>()
    for (const [index, request] of incoming.entries()) {
      const signature = JSON.stringify(request)
      if (keys.has(request.renderKey) && keys.get(request.renderKey) !== signature) add(ref, `${path}.references.${index}`, 'Conflicting duplicate reference.')
      keys.set(request.renderKey, signature)
    }
    const byKey = new Map([...(context?.references ?? []), ...incoming].map(request => [request.renderKey, request]))
    if (!byKey.has(anchor)) byKey.set(anchor, { renderKey: anchor, title: state, description: '' })
    populations(ref, context?.population, `${path}.population`)
    for (const [index, request] of [...byKey.values()].entries()) populations(ref, request.population, `${path}.references.${index}.population`)
  }
  raw.newEntities.forEach((entity, index) => references(entity.tempRef ?? entity.name, 'base', entity.baseProductionContext, `newEntities.${index}`))
  raw.stateChanges.forEach((change, index) => {
    const path = `stateChanges.${index}`
    target(change.refKey, undefined, path)
    const defaultKey = defaults.get(change.refKey) ?? 'base'
    if (change.stateKey === defaultKey && change.inheritsFrom) add(change.refKey, path, 'The default state cannot inherit another state.')
    const existing = inventory.find(asset => asset.refKey === change.refKey)
    const variants = existing?.variantSummaries ?? existing?.variants ?? []
    const variant = variants.find(variant => variant.stateKey === change.stateKey)
    const storedParent = variant?.inheritsFromVariantId ? variants.find(candidate => candidate.id === variant.inheritsFromVariantId)?.stateKey : undefined
    if (change.stateKey !== defaultKey) {
      const parent = variantRefs.get(change.inheritsFrom ?? '') ?? stateId(change.refKey, change.inheritsFrom ?? storedParent ?? defaultKey)
      if (!states.has(parent) || !parent.startsWith(`${change.refKey}/`)) add(change.refKey, path, `Missing inherited state ${parent}.`)
      else edge(stateId(change.refKey, change.stateKey), parent)
      if (variant && change.inheritsFrom && parent !== stateId(change.refKey, storedParent ?? defaultKey)) add(change.refKey, path, 'Preserve the existing state inheritance; an extraction cannot silently reparent an existing state.')
    }
    references(change.refKey, change.stateKey, { ...variant?.productionContext, ...change.productionContext }, path)
  })
  raw.referenceRequests?.forEach((request, index) => {
    target(request.refKey, request.stateKey, `referenceRequests.${index}`)
    if (!raw.stateChanges.some(change => change.refKey === request.refKey && change.stateKey === request.stateKey)) {
      const existing = inventory.find(asset => asset.refKey === request.refKey)
      const variant = (existing?.variantSummaries ?? existing?.variants)?.find(variant => variant.stateKey === request.stateKey)
      references(request.refKey, request.stateKey, variant?.productionContext, `referenceRequests.${index}`)
    }
  })
  raw.usages?.forEach((usage, index) => target(usage.refKey, usage.stateKey, `usages.${index}`))
  raw.updates.forEach((update, index) => target(update.refKey, undefined, `updates.${index}`))
  raw.mentions.forEach((ref, index) => target(ref, undefined, `mentions.${index}`))
  raw.identityLinks.forEach((link, index) => target(link.existingRefKey, undefined, `identityLinks.${index}`))
  const touchedStates = new Set([...owners.keys(), ...(raw.referenceRequests ?? []).map(reference => stateId(reference.refKey, reference.stateKey))])
  const done = new Set<string>()
  const visiting: string[] = []
  const visit = (key: string) => {
    const at = visiting.indexOf(key)
    if (at >= 0) {
      for (const member of visiting.slice(at)) add(owners.get(member) ?? member.split('/')[0]!, 'dependencies', `Cyclic asset dependency: ${visiting.slice(at).join(' -> ')} -> ${key}.`)
      return
    }
    if (done.has(key)) return
    visiting.push(key)
    for (const dependency of edges.get(key) ?? []) visit(dependency)
    visiting.pop(); done.add(key)
  }
  for (const key of touchedStates) visit(key)
  return issues
}

/** Parents first, independent of the order the model happened to emit. */
export function orderExtractionStates(raw: EntityExtraction): EntityExtraction {
  const byKey = new Map(raw.stateChanges.map(change => [stateId(change.refKey, change.stateKey), change]))
  const ordered: EntityExtraction['stateChanges'] = []
  const visited = new Set<string>()
  const visit = (key: string) => {
    if (visited.has(key)) return
    visited.add(key)
    const change = byKey.get(key)
    if (!change) return
    if (change.stateKey !== 'base') visit(stateId(change.refKey, change.inheritsFrom ?? 'base'))
    ordered.push(change)
  }
  for (const key of byKey.keys()) visit(key)
  return { ...raw, stateChanges: ordered }
}
