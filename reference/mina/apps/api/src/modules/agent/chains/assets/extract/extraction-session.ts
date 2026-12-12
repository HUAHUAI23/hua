import { z } from 'zod'
import { parseJsonValue } from '../../../../../lib/ai/json-output'
import { jsonProtocolParser } from '../../../core/runtime/json-protocol'
import { AssetFactSchema, AssetFactsSchema, factsToExtraction, reconcileAssetFacts, type AssetFact, type ExtractionInventoryAsset } from './asset-facts'
import { normalizeExtractionIdentifiers } from './extraction-references'
import { extractionIssues, orderExtractionStates } from './extraction-validation'
import { extractionParserForAssets, type EntityExtraction } from './schema'

const envelopeParser = jsonProtocolParser(z.object({ assets: z.array(z.unknown()).max(80),
  unresolved: z.array(z.string().trim().min(1).max(300)).max(40).default([]) }))
const factParser = jsonProtocolParser(AssetFactSchema)
const identity = (value: string) => value.normalize('NFKC').trim().toLocaleLowerCase()

const summarizeUnresolved = (values: string[]) => {
  const unique = [...new Set(values.map(value => value.slice(0, 300)))]
  return unique.length <= 40 ? unique : [...unique.slice(0, 39), `${unique.length - 39} additional extraction issues remain; review rejected assets before generating.`]
}

/** The bounded protocol loop repairs only rejected assets. Successful siblings are immutable. */
export function createExtractionSession(inventory: ExtractionInventoryAsset[]) {
  const accepted = new Map<string, AssetFact>()
  let pending: unknown[] = []
  let errors: string[] = []
  let unresolved: string[] = []
  let legacy: EntityExtraction | undefined
  let sawEnvelope = false
  const convert = (facts: AssetFact[]) => orderExtractionStates(normalizeExtractionIdentifiers(factsToExtraction({ assets: facts, unresolved: summarizeUnresolved(unresolved) }, inventory)))
  const parse = Object.assign((raw: string) => {
    const envelope = envelopeParser(raw)
    if (!envelope.ok) {
      // Replay of a durable legacy response still uses its established delta contract.
      const old = extractionParserForAssets(inventory)(raw)
      if (old.ok && !sawEnvelope) { legacy = old.value; return old }
      const json = parseJsonValue(raw)
      if (!sawEnvelope && json.ok && json.value && typeof json.value === 'object' && 'newEntities' in json.value) return old
      return { ok: false as const, errors: envelope.errors }
    }
    const isRepair = sawEnvelope
    sawEnvelope = true
    unresolved = [...new Set([...unresolved, ...envelope.value.unresolved])]
    const incoming: AssetFact[] = []
    const malformed: unknown[] = []
    errors = []
    for (const [index, value] of envelope.value.assets.entries()) {
      const fact = factParser(JSON.stringify(value))
      if (fact.ok) incoming.push(fact.value)
      else { malformed.push(value); errors.push(...fact.errors.map(error => `assets.${index}: ${error}`)) }
    }
    const pendingRefs = new Set(pending.flatMap(value => typeof value === 'object' && value !== null && 'ref' in value && typeof value.ref === 'string' ? [value.ref] : []))
    const anonymousPending = pending.filter(value => typeof value !== 'object' || value === null || !('ref' in value) || typeof value.ref !== 'string')
    let anonymousReplacements = 0
    const suppliedPendingRefs = new Set<string>()
    const candidates = reconcileAssetFacts(incoming, inventory).filter((fact, index) => {
      const originalRef = incoming[index]!.ref
      if (pendingRefs.has(originalRef)) suppliedPendingRefs.add(originalRef)
      if (accepted.has(fact.ref)) return false
      if (!isRepair || pendingRefs.has(fact.ref) || pendingRefs.has(originalRef)) return true
      if (anonymousReplacements < anonymousPending.length) { anonymousReplacements++; return true }
      errors.push(`${fact.ref}: Repair may only change rejected assets; keep the pending refs.`)
      return false
    })
    // Missing repair entries stay pending. An empty repair must not silently pass.
    const candidateRefs = new Set([...candidates.map(fact => fact.ref), ...suppliedPendingRefs])
    const omitted = pending.filter(value => typeof value === 'object' && value !== null && 'ref' in value
      && typeof value.ref === 'string' && !candidateRefs.has(value.ref) && !accepted.has(value.ref))
    const all = [...accepted.values(), ...candidates]
    const delta = convert(all)
    const normalizedOwners = new Map(delta.newEntities.map(entity => [entity.tempRef ?? entity.name, all.find(fact => fact.name === entity.name && fact.assetType === entity.assetType)?.ref ?? entity.tempRef!]))
    const bad = new Set<string>()
    const reject = (ref: string, message: string) => { bad.add(ref); errors.push(`${ref}: ${message}`) }
    const seen = new Set<string>()
    const names = new Map<string, string>()
    for (const fact of all) {
      if (seen.has(fact.ref)) reject(fact.ref, 'Duplicate asset ref; return one identity with its states.')
      seen.add(fact.ref)
      const existing = inventory.find(asset => asset.refKey === fact.ref)
      if (existing && existing.assetType !== fact.assetType) reject(fact.ref, 'Asset type conflicts with the existing identity.')
      const name = `${fact.assetType}:${identity(fact.name)}`
      const previous = names.get(name)
      if (previous && previous !== fact.ref) { reject(previous, 'Duplicate identity name with different refs.'); reject(fact.ref, 'Duplicate identity name with different refs.') }
      names.set(name, fact.ref)
      if (!existing && inventory.filter(asset => asset.assetType === fact.assetType && [asset.name ?? '', ...(asset.aliases ?? [])].some(name => identity(name) === identity(fact.name))).length > 1) reject(fact.ref, 'Identity matches multiple existing assets; specify an unambiguous existing ref or mark unresolved.')
      const stateKeys = fact.states.map(state => state.key)
      if (new Set(stateKeys).size !== stateKeys.length) reject(fact.ref, 'Duplicate state key; return each state once.')
    }
    for (const issue of extractionIssues(delta, inventory)) reject(normalizedOwners.get(issue.refKey) ?? issue.refKey, `${issue.path}: ${issue.message}`)
    // If a rejected identity is referenced elsewhere, keep its consumers out of writes too.
    let changed = true
    while (changed) {
      changed = false
      for (const fact of all) {
        const subjects = fact.states.flatMap(state => [state.population, ...state.views.map(view => view.population)].flatMap(value => value?.subjects ?? []))
        if (!bad.has(fact.ref) && subjects.some(subject => bad.has(subject.assetRef))) {
          reject(fact.ref, 'A referenced asset needs repair first.'); changed = true
        }
      }
    }
    for (const ref of bad) accepted.delete(ref)
    for (const fact of candidates) if (!bad.has(fact.ref)) accepted.set(fact.ref, fact)
    pending = [...malformed, ...all.filter(fact => bad.has(fact.ref)), ...omitted, ...anonymousPending.slice(anonymousReplacements)]
    if (pending.length && !errors.length) errors.push('assets: Return corrected entries for every pending asset; do not omit them.')
    return errors.length || pending.length ? { ok: false as const, errors } : { ok: true as const, value: convert([...accepted.values()]) }
  }, { outputSchema: AssetFactsSchema })
  return {
    parse,
    repairContext: () => sawEnvelope ? JSON.stringify({ repairOnly: pending,
      available: [...inventory.map(asset => ({ ref: asset.refKey, assetType: asset.assetType, states: asset.variantStateKeys ?? asset.variantSummaries?.map(state => state.stateKey) ?? asset.variants?.map(state => state.stateKey) })),
        ...[...accepted.values()].map(fact => ({ ref: fact.ref, assetType: fact.assetType, states: fact.states.map(state => state.key) }))],
      instructions: 'Return only corrected assets from repairOnly. Keep their refs. Accepted assets are immutable; refer to them but do not re-emit them. Preserve source facts. Put unsupported requirements in unresolved.',
    }) : undefined,
    salvage: (): EntityExtraction | undefined => {
      if (legacy) return legacy
      if (!accepted.size) return undefined
      const result = convert([...accepted.values()])
      return { ...result, unresolved: summarizeUnresolved([...result.unresolved, ...errors]) }
    },
  }
}
