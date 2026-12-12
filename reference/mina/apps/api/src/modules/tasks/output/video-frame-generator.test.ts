import { describe, expect, test } from 'bun:test'

import type { CreatePresignedGetUrlInput } from '../../../lib/storage/object-storage'
import { FakeObjectStorage } from '../../../test/doubles'
import { createMediaObjectTestScenario } from '../../../test/scenarios/media-object-scenario'
import { tmpdir } from 'node:os'

import { ScratchSpace } from '../../../lib/process/scratch'
import { DeterministicVideoFrameGenerator, FfmpegVideoFrameGenerator } from './video-frame-generator'

class ReadUrlTrackingStorage extends FakeObjectStorage {
  readonly readUrlRequests: CreatePresignedGetUrlInput[] = []

  override async createPresignedGetUrl(input: CreatePresignedGetUrlInput): Promise<string> {
    this.readUrlRequests.push(input)
    return super.createPresignedGetUrl(input)
  }
}

const createMediaObjectService = () => {
  const storage = new ReadUrlTrackingStorage()
  const { service: mediaObjectService } = createMediaObjectTestScenario({
    storage,
    fetcher: {
      fetch: async () => ({
        body: new Uint8Array(),
        byteSize: 0,
        contentType: 'video/mp4',
      }),
    },
  })
  return { mediaObjectService, storage }
}

const jpegMagic = Uint8Array.from([0xff, 0xd8, 0xff])

describe('video frame generators', () => {
  test('deterministic fallback stores a valid JPEG placeholder', async () => {
    const { mediaObjectService, storage } = createMediaObjectService()
    const frame = await new DeterministicVideoFrameGenerator(mediaObjectService).generateFrame({
      accountId: 'account_1',
      frameRole: 'video_cover',
      taskId: 'task_video',
      video: {
        id: 'task_video:video:0',
        index: 0,
        kind: 'video',
        role: 'generated_video',
        url: 's3://bucket/users/account_1/media/media_video/original.mp4',
      },
    })

    expect(frame.mediaObjectId).toMatch(/^media_/)
    const stored = storage.getObjectForTest(`users/account_1/media/${frame.mediaObjectId}/cover.jpg`)
    expect(stored?.contentType).toBe('image/jpeg')
    expect(stored?.body).toBeInstanceOf(Uint8Array)
    expect(Array.from((stored?.body as Uint8Array).slice(0, 3))).toEqual(Array.from(jpegMagic))
    expect(frame.metadata?.derivativeStatus).toBe('fallback')
    expect(frame.metadata?.fallbackReason).toBe('ffmpeg_failed')
  })

  test('ffmpeg generator reads the stored video through storage, never a public read URL, before cover fallback', async () => {
    const { mediaObjectService, storage } = createMediaObjectService()
    const video = await mediaObjectService.createFromBuffer({
      accountId: 'account_1',
      body: new TextEncoder().encode('not an actual mp4'),
      kind: 'video',
      mimeType: 'video/mp4',
      origin: 'task_output',
      purpose: 'task_output',
      retention: 'task_scoped',
    })
    const frame = await new FfmpegVideoFrameGenerator(mediaObjectService).generateFrame({
      accountId: 'account_1',
      frameRole: 'video_cover',
      taskId: 'task_video',
      video: {
        id: 'task_video:video:0',
        index: 0,
        kind: 'video',
        mediaObjectId: video.id,
        metadata: { sourceProviderUrl: 'https://expired-provider-url.example/video.mp4' },
        role: 'generated_video',
        url: video.url,
      },
    })

    expect(frame.mediaObjectId).toMatch(/^media_/)
    expect(frame.role).toBe('video_cover')
    expect(frame.metadata?.derivativeStatus).toBe('fallback')
    expect(frame.metadata?.fallbackReason).toBe('ffmpeg_failed')
    // The bytes arrived (they are just not a video): ffmpeg was what failed.
    expect(frame.metadata?.failureStage).toBe('extract_frame')
    expect(frame.metadata?.sourceVideoResourceId).toBe('task_video:video:0')
    // A signed URL points at the public endpoint; reading through it from inside the cluster is public traffic.
    expect(storage.readUrlRequests).toEqual([])
  })

  test('ffmpeg generator does not use provider URLs as the post-processing source', async () => {
    const { mediaObjectService, storage } = createMediaObjectService()
    const frame = await new FfmpegVideoFrameGenerator(mediaObjectService).generateFrame({
      accountId: 'account_1',
      frameRole: 'video_cover',
      taskId: 'task_video',
      video: {
        id: 'task_video:video:0',
        index: 0,
        kind: 'video',
        metadata: { sourceProviderUrl: 'https://provider.example/video.mp4' },
        role: 'generated_video',
        url: 's3://bucket/users/account_1/media/media_video/original.mp4',
      },
    })

    expect(frame.metadata?.derivativeStatus).toBe('fallback')
    expect(frame.metadata?.fallbackReason).toBe('video_url_missing')
    expect(frame.metadata?.failureStage).toBe('resolve_video')
    expect(storage.readUrlRequests).toEqual([])
  })

  test('required frame errors preserve the lookup failure and stage', async () => {
    const { mediaObjectService } = createMediaObjectService()
    const cause = new Error('Managed video is not ready.')
    mediaObjectService.getReadyMediaObject = async () => { throw cause }

    await expect(new FfmpegVideoFrameGenerator(mediaObjectService).generateFrame({
      accountId: 'account_1',
      frameRole: 'last_frame',
      taskId: 'task_video',
      video: {
        id: 'task_video:video:0', index: 0, kind: 'video', role: 'generated_video',
        mediaObjectId: 'media_video', url: 'fake://video.mp4',
      },
    })).rejects.toMatchObject({
      cause,
      message: 'Unable to extract required last_frame from generated video at resolve_video: Managed video is not ready.',
    })
  })

  test('required frame errors identify a failed read, and a video too large for the scratch space', async () => {
    const { mediaObjectService } = createMediaObjectService()
    const video = await mediaObjectService.createFromBuffer({
      accountId: 'account_1', body: new Uint8Array(64), kind: 'video', mimeType: 'video/mp4', origin: 'task_output', purpose: 'task_output', retention: 'task_scoped',
    })
    const frameInput = {
      accountId: 'account_1', frameRole: 'last_frame' as const, taskId: 'task_video',
      video: { id: 'task_video:video:0', index: 0, kind: 'video' as const, role: 'generated_video' as const, mediaObjectId: video.id, url: video.url },
    }
    mediaObjectService.readObjectStream = async () => { throw new Error('Stored object not found.') }
    await expect(new FfmpegVideoFrameGenerator(mediaObjectService).generateFrame(frameInput))
      .rejects.toThrow('at download_video: Stored object not found.')
    await expect(new FfmpegVideoFrameGenerator(mediaObjectService, new ScratchSpace(tmpdir(), 1024, true)).generateFrame(frameInput))
      .rejects.toThrow('at prepare_temp_dir: the server has no scratch space for it right now')
  })
})
