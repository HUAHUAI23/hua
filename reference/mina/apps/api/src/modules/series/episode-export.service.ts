import { ZipArchive } from 'archiver'
import { Readable } from 'node:stream'

import type { EpisodeExportRequest } from '@mina/contracts/modules/series/episode'

import { HttpError } from '../../lib/http/http-error'
import type { CollaborationResourceAccess } from '../collaboration/resource-access'
import type { MediaObject } from '../media/media-object'
import type { MediaObjectService } from '../media/media-object.service'

const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
const MAX_ITEMS = 500

interface PreparedEntry {
  filename: string
  media?: MediaObject
  mediaObjectId: string
  error?: string
}

interface EpisodeExportServiceConfig {
  maxItems: number
  maxTotalBytes: number
}

export class EpisodeExportService {
  constructor(
    private readonly mediaObjects: MediaObjectService,
    private readonly resourceAccess: CollaborationResourceAccess,
    private readonly config: EpisodeExportServiceConfig = {
      maxItems: MAX_ITEMS,
      maxTotalBytes: MAX_TOTAL_BYTES,
    },
  ) {}

  async createZip(input: {
    accountId: string
    actor: { accountId: string; userId: string }
    request: EpisodeExportRequest
  }): Promise<ReadableStream<Uint8Array>> {
    if (input.request.items.length > this.config.maxItems) {
      throw exportTooLarge()
    }

    let totalBytes = 0
    const entries: PreparedEntry[] = []
    for (const item of input.request.items) {
      try {
        const media = await this.mediaObjects.getMediaObjectForViewer(
          { actorAccountId: input.actor.accountId, mediaObjectId: item.mediaObjectId },
          (value) => this.resourceAccess.resolveMediaReadAccount(input.actor, value),
        )
        if (media.accountId !== input.accountId) throw new Error('Media access denied')
        totalBytes += media.byteSize
        if (totalBytes > this.config.maxTotalBytes) throw exportTooLarge()
        entries.push({ ...item, media })
      } catch (error) {
        if (error instanceof HttpError && error.status === 413) throw error
        entries.push({ ...item, error: formatEntryError(item.mediaObjectId, error) })
      }
    }

    const archive = new ZipArchive({ zlib: { level: 0 } })
    void this.populateArchive(archive, entries).catch((error: unknown) => archive.destroy(asError(error)))
    return Readable.toWeb(archive) as ReadableStream<Uint8Array>
  }

  private async populateArchive(archive: ZipArchive, entries: PreparedEntry[]): Promise<void> {
    const errors: string[] = []
    for (const entry of entries) {
      if (!entry.media) {
        errors.push(entry.error ?? formatEntryError(entry.mediaObjectId, undefined))
        continue
      }

      try {
        const body = await this.mediaObjects.readObjectStream(
          entry.media.accountId,
          entry.media.id,
          entry.media.byteSize,
        )
        let streamError: unknown
        const source = Readable.from((async function* () {
          try {
            for await (const chunk of body) yield chunk
          } catch (error) {
            streamError = error
          }
        })())
        await appendEntry(archive, source, entry.filename)
        if (streamError) errors.push(formatEntryError(entry.mediaObjectId, streamError))
      } catch (error) {
        errors.push(formatEntryError(entry.mediaObjectId, error))
      }
    }

    if (errors.length > 0) {
      await appendEntry(archive, `${errors.join('\n')}\n`, '_errors.txt')
    }
    await archive.finalize()
  }
}

const appendEntry = (
  archive: ZipArchive,
  source: Readable | string,
  filename: string,
): Promise<void> => new Promise((resolve, reject) => {
  const cleanup = () => {
    archive.off('entry', onEntry)
    archive.off('error', onError)
  }
  const onEntry = (entry: { name: string }) => {
    if (entry.name !== filename) return
    cleanup()
    resolve()
  }
  const onError = (error: Error) => {
    cleanup()
    reject(error)
  }
  archive.on('entry', onEntry)
  archive.on('error', onError)
  archive.append(source, { name: filename })
})

const exportTooLarge = (): HttpError => new HttpError(413, 'EPISODE_EXPORT_TOO_LARGE', {
  fallbackMessage: 'Episode export exceeds the configured size limit.',
})

const formatEntryError = (mediaObjectId: string, error: unknown): string =>
  `Unable to include ${mediaObjectId}: ${error instanceof Error ? error.message : 'unknown error'}`

const asError = (error: unknown): Error => error instanceof Error ? error : new Error(String(error))
