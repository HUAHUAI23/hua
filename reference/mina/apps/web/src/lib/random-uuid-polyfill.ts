/**
 * `crypto.randomUUID` exists only in secure contexts (HTTPS or localhost). Opened over plain HTTP the
 * app would throw wherever it creates an id — first when a canvas sets up its presence. Imported
 * before anything else; `getRandomValues` works in every context and yields the same RFC 4122
 * version-4 ids.
 */
export const randomUuid = (): `${string}-${string}-${string}-${string}-${string}` => {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

if (typeof globalThis.crypto?.randomUUID !== 'function' && typeof globalThis.crypto?.getRandomValues === 'function') {
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, writable: true, value: randomUuid })
}
