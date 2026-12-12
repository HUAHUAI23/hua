/**
 * A state's model-facing reference, written by models into storyboards and prompts:
 * `var_<asset ref>-<state>` (`var_char-1-base`, `var_prop-5-punctured`). Kept short and
 * readable because models copy it by hand; an embedded id gets garbled and the reference is
 * lost. It is unique within the asset scope, the only set a reference resolves in: the asset
 * ref is unique in its scope and the state key in its asset, and `taken` (the scope's refs)
 * settles the rare spelling collision between two such pairs.
 */
export const variantRefKey = (assetRefKey: string, stateKey: string, taken: ReadonlySet<string> = new Set()): string => {
  const segment = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const base = `var_${segment(assetRefKey) || 'asset'}-${segment(stateKey) || 'state'}`
  let refKey = base
  for (let suffix = 2; taken.has(refKey); suffix += 1) refKey = `${base}-${suffix}`
  return refKey
}
