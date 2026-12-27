/** Independent checks of the pending NSIS installer, including same-process cache hits. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { AppUpdater } from 'electron-updater'
import type { VerifiedRelease } from '../../client-release.ts'

/** An unreadable or changed file requires a fresh download before installation. */
export class InvalidArtifactError extends HarnessError {
  constructor(cause?: unknown) {
    super('Desktop update artifact verification failed', 'HUA_UPDATE_ARTIFACT_INVALID', { cause })
  }
}

/**
 * @param updater - Pinned updater whose pending file is used by quitAndInstall.
 * @param release - Manifest authorizing the download.
 * @returns After the actual installer matches both signed fields. Rejects after revoking invalid bytes.
 */
export async function verifyDesktopArtifact(updater: AppUpdater, release: VerifiedRelease): Promise<void> {
  // The protected helper owns the install path and can clear the cache without losing the checked target.
  const { downloadedUpdateHelper: helper } = updater as object as {
    downloadedUpdateHelper: { file: string | null; clear(): Promise<void> } | null
  }
  const path = helper?.file
  if (!helper || !path) throw new InvalidArtifactError()
  try {
    const hash = createHash('sha256')
    const input = createReadStream(path)
    const chunks: AsyncIterable<Buffer> = input
    for await (const chunk of chunks) hash.update(chunk)
    if (input.bytesRead === release.length && hash.digest('hex') === release.sha256) return
  } catch (error) {
    await helper.clear()
    throw new InvalidArtifactError(error)
  }
  await helper.clear()
  throw new InvalidArtifactError()
}
