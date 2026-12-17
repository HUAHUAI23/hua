/** Integrity checks for files in the canonical FFmpeg bundle directory. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'

/**
 * Reject indirect paths and files outside the pinned build.
 * @param path - Absolute path under the resolved resource root.
 * @param expected - SHA-256 from the build manifest.
 */
export async function verifyResource(path: string, expected: string) {
  if (await realpath(path) !== path || !(await stat(path)).isFile()) throw new Error('Invalid resource: ' + path)
  const digest = createHash('sha256')
  const stream: AsyncIterable<Uint8Array> = createReadStream(path)
  for await (const chunk of stream) digest.update(chunk)
  if (digest.digest('hex') !== expected.toLowerCase()) throw new Error('SHA-256 mismatch: ' + path)
}
