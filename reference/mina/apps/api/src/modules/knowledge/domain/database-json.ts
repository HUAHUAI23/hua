/** PostgreSQL JSONB cannot represent NUL or an unpaired UTF-16 surrogate.
 * Return a location instead of silently replacing source/model characters. */
export function invalidDatabaseJsonPath(value: unknown): string | null {
  const location = (path: string) => Array.from(JSON.stringify(path).slice(1, -1)).slice(0, 500).join('')
  const pending: { value: unknown; path: string; depth: number }[] = [{ value, path: '', depth: 0 }]
  while (pending.length) {
    const item = pending.pop()!
    if (item.depth > 50) return location(item.path)
    if (typeof item.value === 'string') {
      for (const point of item.value) { const code = point.charCodeAt(0); if (!code || point.length === 1 && code >= 0xd800 && code <= 0xdfff) return location(item.path) }
    } else if (typeof item.value === 'number' && !Number.isFinite(item.value)) return location(item.path)
    else if (item.value !== null && typeof item.value === 'object') {
      for (const [key, child] of Object.entries(item.value)) {
        const path = item.path ? `${item.path}.${key}` : key
        pending.push({ value: child, path, depth: item.depth + 1 }, { value: key, path, depth: item.depth + 1 })
      }
    }
  }
  return null
}

/** This string encodes unsupported characters literally (e.g. "\\ud800").
 * The original full response is separately retained by the call ledger. */
export function escapedJsonDiagnostic(value: unknown) {
  try { return { encoding: 'escaped-json', value: JSON.stringify(value) } }
  catch { return { encoding: 'diagnostic', value: 'The candidate exceeds JSON serialization depth. See the original model response.' } }
}
