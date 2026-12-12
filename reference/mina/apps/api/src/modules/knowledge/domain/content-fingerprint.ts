import { createHash } from 'node:crypto'

/** Canonical JSON for hashes and cache keys. Arrays preserve semantic order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object' && value && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  throw new TypeError('Knowledge fingerprints require finite JSON values.')
}
export const textHash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
export const contentFingerprint = (value: unknown) => textHash(canonicalJson(value))
