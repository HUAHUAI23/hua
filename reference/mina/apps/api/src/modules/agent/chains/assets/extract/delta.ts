import type { EntityExtraction } from './schema'
import { createHash } from 'node:crypto'
import { mapPopulationRefs, mapProductionRefs } from './extraction-references'

type AssetStateChange = EntityExtraction['stateChanges'][number]

export interface NormalizedExtraction extends EntityExtraction {
  existingStateBindings: AssetStateChange[]
  newStateChanges: AssetStateChange[]
  updatedStateChanges: AssetStateChange[]
}

const normalizeIdentity = (value: string): string => value.normalize('NFKC').trim().toLocaleLowerCase()

/**
 * Deterministic reconciliation of a raw extraction against the
 * existing asset scope. The model proposes; this layer disposes:
 * duplicates are dropped, updates must point at real ref keys, and
 * new entities must not collide with existing names or ref keys.
 */
export const normalizeExtraction = (
  raw: EntityExtraction,
  /**
   * Every asset in scope, so a name already taken is never re-created.
   * Summaries carry what this needs, which is why the whole scope can
   * be checked regardless of size.
   */
  existingAssets: Array<{
    name: string
    aliases?: string[]
    refKey: string
    variants?: Array<{ stateKey: string }>
    variantStateKeys?: string[]
  }>,
): NormalizedExtraction => {
  const existingRefKeys = new Set(existingAssets.map((asset) => asset.refKey.toLowerCase()))
  const identityOwnerByName = new Map(existingAssets.flatMap((asset) =>
    [asset.name, ...(asset.aliases ?? [])].map((value) => [normalizeIdentity(value), asset.refKey.toLowerCase()] as const)))
  const candidateIdentityLinks = raw.identityLinks.filter((link) =>
    existingRefKeys.has(link.existingRefKey.toLowerCase()) && Boolean(normalizeIdentity(link.alias)))
  const linkedAliases = new Set(candidateIdentityLinks.map((link) => normalizeIdentity(link.alias)))

  const seenNewNames = new Set<string>()
  const newEntities = raw.newEntities.flatMap((entity) => {
    const name = normalizeIdentity(entity.name)
    const aliases = [...new Map(entity.aliases
      .map((alias) => [normalizeIdentity(alias), alias.normalize('NFKC').trim()] as const)
      .filter(([normalized]) => normalized && normalized !== name)).values()]
    const identities = [name, ...aliases.map(normalizeIdentity)]
    if (
      !name || linkedAliases.has(name) || identities.some((identity) => identityOwnerByName.has(identity)) ||
      existingRefKeys.has(name) || identities.some((identity) => seenNewNames.has(identity))
    ) {
      return []
    }
    identities.forEach((identity) => seenNewNames.add(identity))
    return [{ ...entity, aliases }]
  })

  const seenUpdateRefs = new Set<string>()
  const updates = raw.updates.filter((update) => {
    const refKey = update.refKey.trim().toLowerCase()
    if (!existingRefKeys.has(refKey) || seenUpdateRefs.has(refKey)) {
      return false
    }
    seenUpdateRefs.add(refKey)
    return true
  })

  const mentions = [...new Set(raw.mentions
    .map((mention) => mention.trim())
    .filter((mention) => existingRefKeys.has(mention.toLowerCase())))]

  const unresolved = [...new Set(raw.unresolved.map((item) => item.trim()).filter(Boolean))]

  const seenIdentityLinks = new Set<string>()
  const identityLinks = candidateIdentityLinks.filter((link) => {
    const refKey = link.existingRefKey.toLowerCase()
    const alias = normalizeIdentity(link.alias)
    const identity = `${refKey}:${alias}`
    if (!alias || !existingRefKeys.has(refKey) || seenIdentityLinks.has(identity)) return false
    if (identityOwnerByName.get(alias) === refKey) return false
    seenIdentityLinks.add(identity)
    return true
  })

  const variantsByAssetRef = new Map(existingAssets.map((asset) => [
    asset.refKey.toLowerCase(),
    new Set((asset.variantStateKeys ?? asset.variants?.map((variant) => variant.stateKey) ?? [])
      .map((stateKey) => stateKey.toLowerCase())),
  ]))
  const seenStateKeys = new Set<string>()
  const temporaryRefs = new Map(raw.newEntities.flatMap(entity => entity.tempRef ? [[entity.tempRef,
    identityOwnerByName.get(normalizeIdentity(entity.name)) ?? entity.name] as const] : []))
  const resolveRef = (ref: string) => temporaryRefs.get(ref) ?? ref
  const resolveExistingPopulationRef = (ref: string) => {
    const resolved = resolveRef(ref)
    return existingRefKeys.has(resolved.toLowerCase()) ? resolved.toLowerCase() : ref
  }
  const newNames = new Set(newEntities.map(entity => entity.name.toLowerCase()))
  for (const name of newNames) variantsByAssetRef.set(name, new Set(['base']))
  const validRef = (ref: string) => existingRefKeys.has(ref.toLowerCase()) || newNames.has(ref.toLowerCase())
  const stateChanges = raw.stateChanges.map(change => ({ ...change, refKey: resolveRef(change.refKey),
    ...(change.productionContext ? { productionContext: mapProductionRefs(change.productionContext, resolveExistingPopulationRef)! } : {}),
    stateKey: /^[a-z0-9][a-z0-9-]{0,119}$/.test(change.stateKey) ? change.stateKey : `state-${createHash('sha256').update(change.stateKey).digest('hex').slice(0, 24)}` })).filter((change) => {
    const refKey = change.refKey.toLowerCase()
    const identity = `${refKey}:${change.stateKey.toLowerCase()}`
    if (!validRef(change.refKey) || seenStateKeys.has(identity)) {
      return false
    }
    if ((change.action === 'reuse' || change.action === 'update') && !variantsByAssetRef.get(refKey)?.has(change.stateKey.toLowerCase())) {
      unresolved.push(`State ${change.refKey}/${change.stateKey} cannot be ${change.action}d because it is not registered.`)
      return false
    }
    seenStateKeys.add(identity)
    return true
  })
  const existingStateBindings = stateChanges.filter((change) =>
    change.action !== 'update' && variantsByAssetRef.get(change.refKey.toLowerCase())?.has(change.stateKey.toLowerCase()))
  const updatedStateChanges = stateChanges.filter(change => change.action === 'update' &&
    existingRefKeys.has(change.refKey.toLowerCase()) && variantsByAssetRef.get(change.refKey.toLowerCase())?.has(change.stateKey.toLowerCase()))
  const newStateChanges = stateChanges.filter((change) =>
    !variantsByAssetRef.get(change.refKey.toLowerCase())?.has(change.stateKey.toLowerCase()))

  return {
    referenceRequests: raw.referenceRequests?.map(request => ({ ...request, refKey: resolveRef(request.refKey),
      ...(request.population ? { population: mapPopulationRefs(request.population, resolveExistingPopulationRef)! } : {}),
    })).filter(request => validRef(request.refKey)),
    usages: raw.usages?.map(usage => ({ ...usage, refKey: resolveRef(usage.refKey) })).filter(usage => validRef(usage.refKey)),
    existingStateBindings,
    identityLinks,
    mentions,
    newEntities: newEntities.map(entity => ({ ...entity,
      ...(entity.baseProductionContext ? { baseProductionContext: mapProductionRefs(entity.baseProductionContext, resolveExistingPopulationRef)! } : {}),
    })),
    newStateChanges,
    updatedStateChanges,
    stateChanges,
    unresolved,
    updates,
  }
}
