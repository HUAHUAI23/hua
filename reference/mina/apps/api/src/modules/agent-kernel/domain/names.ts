/** Brackets, quotes and punctuation a model sometimes leaves around a name it copies. */
const STRAY_EDGES = /^[\s"'`{}[\]()<>]+|[\s"'`{}[\]()<>.,;:!?]+$/g

/**
 * Reads a name the model wrote against the names that exist: the exact name, or the one name that
 * matches once stray brackets, quotes and trailing punctuation are dropped and case is ignored.
 * Anything else is not guessed at.
 */
export const resolveName = (value: string, names: readonly string[]): string | undefined => {
  if (names.includes(value)) return value
  const cleaned = value.replace(STRAY_EDGES, '').toLowerCase()
  if (!cleaned) return undefined
  const matches = names.filter(name => name.toLowerCase() === cleaned)
  return matches.length === 1 ? matches[0] : undefined
}
