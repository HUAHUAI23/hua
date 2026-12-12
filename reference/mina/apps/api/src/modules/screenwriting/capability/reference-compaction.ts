import { checkHash } from '../validation/core'
import type { ScriptCurrentSectionContext } from './context-assembler'

/** Lossless only: keep different versions, provenance and episode scopes.
 * Never summarize, truncate or discard another episode selected by the author.
 * A no-op preserves both representation and legacy target reuse fingerprints.
 */
export function compactScriptReferences(references: ScriptCurrentSectionContext[]): ScriptCurrentSectionContext[] {
  const seen = new Set<string>()
  const compact = references.filter(reference => {
    const key = checkHash(reference)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return compact.length === references.length ? references : compact
}
