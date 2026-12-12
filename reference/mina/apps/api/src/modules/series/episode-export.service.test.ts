import { describe, expect, test } from 'bun:test'

import type { GetAccountObjectInput, StoredObjectData } from '../../lib/storage/object-storage'
import { FakeObjectStorage } from '../../test/doubles'
import { createMediaObjectTestScenario } from '../../test/scenarios/media-object-scenario'
import type { CollaborationResourceAccess } from '../collaboration/resource-access'
import { EpisodeExportService } from './episode-export.service'

class StreamingOnlyStorage extends FakeObjectStorage {
  streamReads = 0

  override async getObject(_input: GetAccountObjectInput): Promise<StoredObjectData> {
    throw new Error('Buffered object reads are not allowed during export.')
  }

  override async getObjectStream(input: GetAccountObjectInput) {
    this.streamReads += 1
    return super.getObjectStream(input)
  }
}

const resourceAccess = {
  resolveMediaReadAccount: async (_actor: unknown, media: { accountId: string }) => media.accountId,
} as unknown as CollaborationResourceAccess

const createMedia = async (body: string, storage: FakeObjectStorage = new StreamingOnlyStorage()) => {
  const scenario = createMediaObjectTestScenario({ storage })
  const media = await scenario.service.createFromBuffer({
    accountId: 'account_1',
    body: new TextEncoder().encode(body),
    kind: 'video',
    mimeType: 'video/mp4',
    origin: 'task_output',
    purpose: 'task_output',
    retention: 'project_scoped',
  })
  return { ...scenario, media, storage }
}

const readZip = async (stream: ReadableStream<Uint8Array>): Promise<Uint8Array> =>
  new Uint8Array(await new Response(stream).arrayBuffer())

const byteIndexOf = (body: Uint8Array, text: string): number => {
  const target = new TextEncoder().encode(text)
  return body.findIndex((_, index) => target.every((byte, offset) => body[index + offset] === byte))
}

describe('EpisodeExportService', () => {
  test('streams media into the zip in request order', async () => {
    const storage = new StreamingOnlyStorage()
    const scenario = createMediaObjectTestScenario({ storage })
    const first = await scenario.service.createFromBuffer({
      accountId: 'account_1',
      body: new TextEncoder().encode('first-video'),
      kind: 'video',
      mimeType: 'video/mp4',
      origin: 'task_output',
      purpose: 'task_output',
      retention: 'project_scoped',
    })
    const second = await scenario.service.createFromBuffer({
      accountId: 'account_1',
      body: new TextEncoder().encode('second-video'),
      kind: 'video',
      mimeType: 'video/mp4',
      origin: 'task_output',
      purpose: 'task_output',
      retention: 'project_scoped',
    })
    const service = new EpisodeExportService(scenario.service, resourceAccess)

    const zip = await readZip(await service.createZip({
      accountId: 'account_1',
      actor: { accountId: 'account_1', userId: 'user_1' },
      request: { items: [
        { filename: '01_shot-1.mp4', mediaObjectId: first.id },
        { filename: '02_shot-2.mp4', mediaObjectId: second.id },
      ] },
    }))

    expect(byteIndexOf(zip, '01_shot-1.mp4')).toBeGreaterThan(0)
    expect(byteIndexOf(zip, '02_shot-2.mp4')).toBeGreaterThan(byteIndexOf(zip, '01_shot-1.mp4'))
    expect(storage.streamReads).toBe(2)
  })

  test('keeps successful entries and adds an error manifest when one object fails', async () => {
    const { media, service: mediaObjects } = await createMedia('available-video')
    const service = new EpisodeExportService(mediaObjects, resourceAccess)

    const zip = await readZip(await service.createZip({
      accountId: 'account_1',
      actor: { accountId: 'account_1', userId: 'user_1' },
      request: { items: [
        { filename: '01_available.mp4', mediaObjectId: media.id },
        { filename: '02_missing.mp4', mediaObjectId: 'media_missing' },
      ] },
    }))

    expect(byteIndexOf(zip, '01_available.mp4')).toBeGreaterThan(0)
    expect(byteIndexOf(zip, '_errors.txt')).toBeGreaterThan(byteIndexOf(zip, '01_available.mp4'))
  })

  test('rejects the export with 413 before opening object streams when total bytes exceed the limit', async () => {
    const storage = new StreamingOnlyStorage()
    const { media, service: mediaObjects } = await createMedia('too-large', storage)
    const service = new EpisodeExportService(mediaObjects, resourceAccess, {
      maxItems: 500,
      maxTotalBytes: media.byteSize - 1,
    })

    await expect(service.createZip({
      accountId: 'account_1',
      actor: { accountId: 'account_1', userId: 'user_1' },
      request: { items: [{ filename: '01_shot.mp4', mediaObjectId: media.id }] },
    })).rejects.toMatchObject({ code: 'EPISODE_EXPORT_TOO_LARGE', status: 413 })
    expect(storage.streamReads).toBe(0)
  })
})
