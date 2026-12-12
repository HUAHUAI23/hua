import type { ScriptCastEntry } from '@mina/contracts/modules/screenwriting'

type CastIdentity = { id: string; name: string; aliases: string[]; status: string }
type CandidateIdentity = Pick<ScriptCastEntry, 'name' | 'aliases'> & { existingId?: string | null }
type Resolution<T> = { kind: 'new' } | { kind: 'matched'; entry: T } | { kind: 'ambiguous' } | { kind: 'invalid' }

const normalize = (name: string) => name.normalize('NFKC').trim().toLowerCase()

/** Identity and confidence are separate: a review note must never create another profile. */
export function resolveCastIdentity<T extends CastIdentity>(entries: readonly T[], candidate: CandidateIdentity): Resolution<T> {
  if (candidate.existingId) {
    const entry = entries.find(item => item.id === candidate.existingId)
    return entry ? { kind: 'matched', entry } : { kind: 'invalid' }
  }

  const names = new Set([candidate.name, ...candidate.aliases].map(normalize))
  const matching = entries.filter(item => [item.name, ...item.aliases].some(name => names.has(normalize(name))))
  // A merged/dismissed card cannot make the surviving identity ambiguous or resurrect itself.
  const active = matching.filter(item => item.status !== 'dismissed')
  const pool = active.length ? active : matching
  const exact = pool.filter(item => normalize(item.name) === normalize(candidate.name))
  const matches = exact.length ? exact : pool
  if (matches.length === 1) return { kind: 'matched', entry: matches[0]! }
  return matches.length ? { kind: 'ambiguous' } : { kind: 'new' }
}

export function mergeCastAliases(previous: Pick<CastIdentity, 'name' | 'aliases'> | undefined, candidate: CandidateIdentity) {
  const seen = new Set([normalize(candidate.name)])
  return [...(previous ? [previous.name, ...previous.aliases] : []), ...candidate.aliases].filter(name => {
    const key = normalize(name)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 100)
}
