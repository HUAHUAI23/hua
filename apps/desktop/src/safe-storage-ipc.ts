/** Private Desktop Host messages. Only ciphertext is base64-encoded for Node's JSON transport. */

import { z } from 'zod'

/** Scoped to one owned Host's process channel. */
export const SAFE_STORAGE_MESSAGE = 'hua-safe-storage'

const ciphertext = z.base64().min(1)

/** Operations accepted by Main. No file names or storage policy travel over IPC. */
export const safeStorageRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('probe') }),
  z.strictObject({ op: z.literal('encrypt'), plaintext: z.string() }),
  z.strictObject({ op: z.literal('decrypt'), ciphertext }),
])

/** One validated Host request. */
export type SafeStorageRequest = z.infer<typeof safeStorageRequest>

/** Replies identify the operation so a decrypted value cannot be mistaken for ciphertext. */
export const safeStorageResult = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('probe') }),
  z.strictObject({ op: z.literal('encrypt'), ciphertext }),
  z.strictObject({ op: z.literal('decrypt'), plaintext: z.string() }),
  z.strictObject({
    op: z.literal('error'),
    name: z.literal('SafeStorageError'),
    code: z.enum(['SAFE_STORAGE_UNAVAILABLE', 'SAFE_STORAGE_INVALID_REQUEST', 'SAFE_STORAGE_ENCRYPT_FAILED', 'SAFE_STORAGE_DECRYPT_FAILED']),
  }),
])

/** Main never forwards native exceptions, which may include the input. */
export type SafeStorageResult = z.infer<typeof safeStorageResult>
