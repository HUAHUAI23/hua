import type { AssetCurationOperation, StoryAssetSummary } from '@mina/contracts/modules/story-assets'
import type { AssetIntent } from '../../../core/context/asset-intent'

/** Semantic scope is resolved once; model-generated operations cannot widen it. */
export function assetRefsInIntent(intent: AssetIntent | undefined, assets: StoryAssetSummary[]): Set<string> | undefined {
  if (!intent || intent.scope !== 'selected') return undefined
  const refs = new Set([...intent.targetRefs, ...intent.requirements.flatMap(item => item.assetRef ? [item.assetRef] : [])])
  return new Set(assets.filter(asset => [asset.refKey, ...asset.variantRefKeys, ...asset.imageRefKeys].some(ref => refs.has(ref)))
    .map(asset => asset.refKey))
}

export function scopeAssetOperations(operations: AssetCurationOperation[], intent: AssetIntent | undefined,
  assets: StoryAssetSummary[], editRefs?: readonly string[]): { allowed: AssetCurationOperation[]; rejected: AssetCurationOperation[] } {
  const owners = new Map(assets.flatMap(asset => [asset.refKey, asset.name, ...asset.aliases, ...asset.variantRefKeys]
    .map(ref => [ref, asset.refKey] as const)))
  // A deletion takes away only what the request itself named, whatever the scope: a model-written
  // operation never removes an asset or state the person did not point at.
  const named = new Set([...intent?.targetRefs ?? [], ...intent?.requirements.flatMap(item => item.assetRef ? [item.assetRef] : []) ?? []])
  const deletable = (op: AssetCurationOperation) => op.op === 'delete_variant'
    ? named.has(op.variantRef) || named.has(owners.get(op.variantRef) ?? op.variantRef)
    : op.op === 'delete_asset' ? named.has(owners.get(op.assetRef) ?? op.assetRef) : true
  // A structured correction authorizes just the named asset or state. Never
  // interpret a single state ref as permission to change the whole character.
  if (editRefs?.length) {
    const refs = new Set(editRefs)
    const accepts = (op: AssetCurationOperation) => op.op === 'update_description' ? refs.has(op.assetRef)
      : op.op === 'update_variant' && (refs.has(op.variantRef) || refs.has(owners.get(op.variantRef) ?? ''))
    return { allowed: operations.filter(accepts), rejected: operations.filter(op => !accepts(op)) }
  }
  const allowedRefs = assetRefsInIntent(intent, assets)
  if (!allowedRefs || !intent) return { allowed: operations.filter(deletable), rejected: operations.filter(op => !deletable(op)) }
  const createdNames = new Set(operations.flatMap(op => op.op === 'create_asset' && intent.requirements.some(item =>
    !item.assetRef && item.kind !== 'shot' && item.kind !== 'unclear' && item.evidence.includes(op.name)) ? [op.name] : []))
  const allowed = (ref: string) => allowedRefs.has(owners.get(ref) ?? ref) || createdNames.has(ref)
  const permitted = (op: AssetCurationOperation) => {
    if (op.op === 'create_asset') return createdNames.has(op.name)
    if (op.op === 'merge_asset') return allowed(op.sourceRefKey) && allowed(op.targetRefKey)
    if (op.op === 'link_identity') return allowed(op.existingRefKey)
    if (op.op === 'delete_variant') return allowed(op.variantRef) && deletable(op)
    if (op.op === 'delete_asset') return allowed(op.assetRef) && deletable(op)
    if (op.op === 'update_variant') {
      const owner = owners.get(op.variantRef)
      const explicitStates = intent.targetRefs.filter(ref => owners.get(ref) === owner && ref.startsWith('var_'))
      return allowed(op.variantRef) && (!explicitStates.length || explicitStates.includes(op.variantRef) || !!owner && intent.targetRefs.includes(owner))
    }
    return allowed(op.assetRef)
  }
  return { allowed: operations.filter(permitted), rejected: operations.filter(op => !permitted(op)) }
}
