import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createMediaObjectTestScenario } from '../../../test/scenarios/media-object-scenario'
import { FfmpegVideoFrameGenerator, type VideoFrameGeneratorInput, type VideoFrameRole } from './video-frame-generator'

const input = (frameRole: VideoFrameRole, mediaObjectId = 'media_video'): VideoFrameGeneratorInput => ({
  accountId: 'account_1', frameRole, taskId: 'task_video',
  video: {
    id: 'task_video:video:0', index: 0, kind: 'video', role: 'generated_video',
    mediaObjectId, url: 'fake://video.mp4',
  },
})

describe('video frame failure handling in Bun', () => {
  // A parent catch alone is insufficient: an unhandled rejection during async
  // cleanup can still make Bun exit with code 1. Verify the actual process exit.
  for (const role of ['first_frame', 'last_frame', 'video_cover'] as const) {
    test(`${role} failure is caught without an unhandled rejection or leaked temporary files`, async () => {
      const tempDir = await mkdtemp(join(tmpdir(), 'mina-frame-process-test-'))
      try {
        const script = `
          import { FfmpegVideoFrameGenerator } from ${JSON.stringify(join(import.meta.dir, 'video-frame-generator.ts'))}
          const generator = new FfmpegVideoFrameGenerator({
            getReadyMediaObject: async () => ({ id: 'media_video', byteSize: 16 }),
            readObjectStream: async () => { throw new Error('Stored object not found.') },
            createFromBuffer: async () => { throw new Error('Fallback storage failed.') },
          })
          try {
            await generator.generateFrame(${JSON.stringify(input(role))})
            process.exitCode = 2
          } catch (error) {
            console.log('Handled: ' + error.message)
          }
        `
        const child = Bun.spawn([process.execPath, '--eval', script], {
          cwd: import.meta.dir,
          env: { ...process.env, NODE_ENV: 'test', MINA_LOG_LEVEL: 'silent', TMPDIR: tempDir },
          stdout: 'pipe', stderr: 'pipe',
        })
        const [exitCode, stdout, stderr] = await Promise.all([
          child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
        ])
        expect(stdout).toContain(role === 'video_cover'
          ? 'Handled: Fallback storage failed.'
          : `Handled: Unable to extract required ${role} from generated video at download_video:`)
        expect(stderr).toBe('')
        expect(exitCode).toBe(0)
        expect(await readdir(tempDir)).toEqual([])
      } finally {
        await rm(tempDir, { force: true, recursive: true })
      }
    })
  }
})

const runFfmpeg = async (args: string[], stdin?: Uint8Array): Promise<Uint8Array> => {
  const child = Bun.spawn(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdin: stdin ?? 'ignore', stdout: 'pipe', stderr: 'pipe',
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).arrayBuffer(), new Response(child.stderr).text(),
  ])
  if (code !== 0) throw new Error(`FFmpeg fixture failed: ${stderr}`)
  return new Uint8Array(stdout)
}

describe.skipIf(!Bun.which('ffmpeg'))('video frame extraction with real FFmpeg', () => {
  let tempDir: string
  const videos = new Map<string, Uint8Array>()
  const cases = [
    { name: 'normal', fps: 30, duration: 1, lastFrame: 29, audioDuration: 0 },
    { name: 'low frame rate', fps: 5, duration: 1, lastFrame: 4, audioDuration: 0 },
    { name: 'single frame', fps: 25, duration: 0.04, lastFrame: 0, audioDuration: 0 },
    { name: 'audio longer than video', fps: 5, duration: 1, lastFrame: 4, audioDuration: 5 },
    // Production failure: the final video PTS is 15.000s while the AAC/mux
    // duration is 15.104s. Seeking to duration - 0.1s lands AFTER that frame.
    { name: '24fps with AAC tail padding', fps: 24, duration: 361 / 24, lastFrame: 360, audioDuration: 15.104 },
  ]

  beforeAll(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'mina-frame-fixtures-'))
    for (const fixture of cases) {
      const path = join(tempDir, `${fixture.name}.mp4`)
      // All frames are red except the final frame, which is blue.
      await runFfmpeg([
        '-f', 'lavfi', '-i', `color=red:s=32x32:r=${fixture.fps}:d=${fixture.duration},drawbox=color=blue:t=fill:enable='gte(n,${fixture.lastFrame})'`,
        ...(fixture.audioDuration ? ['-f', 'lavfi', '-i', `anullsrc=r=48000:cl=mono:d=${fixture.audioDuration}`, '-c:a', 'aac'] : []),
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path,
      ])
      videos.set(fixture.name, await readFile(path))
    }
  })

  afterAll(async () => {
    if (tempDir) await rm(tempDir, { force: true, recursive: true })
  })

  const scenario = async (bytes: Uint8Array) => {
    const { service, storage } = createMediaObjectTestScenario()
    const video = await service.createFromBuffer({ accountId: 'account_1', body: bytes, kind: 'video', mimeType: 'video/mp4', origin: 'task_output', purpose: 'task_output', retention: 'task_scoped' })
    return { generator: new FfmpegVideoFrameGenerator(service), service, storage, videoId: video.id }
  }

  test('reproduces the old zero-exit-code / missing JPEG failure with AAC padding', async () => {
    const output = join(tempDir, 'old-tail.jpg')
    await runFfmpeg(['-sseof', '-0.1', '-i', join(tempDir, '24fps with AAC tail padding.mp4'), '-frames:v', '1', output])
    await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  for (const fixture of cases) {
    test(`extracts the actual last frame: ${fixture.name}`, async () => {
      const { generator, service, storage, videoId } = await scenario(videos.get(fixture.name)!)
      const frame = await generator.generateFrame(input('last_frame', videoId))
      expect(frame.metadata?.derivativeStatus).toBe('generated')
      expect(frame.metadata?.sourceLastFrameVideoResourceId).toBe('task_video:video:0')
      const media = await service.getReadyMediaObject('account_1', frame.mediaObjectId!)
      const stored = await storage.getObject({ accountId: 'account_1', key: media.storageKey })
      const pixel = await runFfmpeg(['-i', 'pipe:0', '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], stored.body)
      expect(pixel[0]).toBeLessThan(10)
      expect(pixel[1]).toBeLessThan(10)
      expect(pixel[2]).toBeGreaterThan(240)
    })
  }

  for (const role of ['first_frame', 'video_cover'] as const) {
    test(`${role} still extracts the first frame`, async () => {
      const { generator, service, storage, videoId } = await scenario(videos.get('normal')!)
      const frame = await generator.generateFrame(input(role, videoId))
      expect(frame.metadata?.derivativeStatus).toBe('generated')
      const media = await service.getReadyMediaObject('account_1', frame.mediaObjectId!)
      const stored = await storage.getObject({ accountId: 'account_1', key: media.storageKey })
      const pixel = await runFfmpeg(['-i', 'pipe:0', '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], stored.body)
      expect(pixel[0]).toBeGreaterThan(240)
      expect(pixel[1]).toBeLessThan(10)
      expect(pixel[2]).toBeLessThan(10)
    })
  }

  test('corrupt videos preserve FFmpeg diagnostics and never produce placeholder last frames', async () => {
    const { generator, videoId } = await scenario(new TextEncoder().encode('not a video'))
    await expect(generator.generateFrame(input('last_frame', videoId))).rejects.toThrow('at extract_frame: ffmpeg failed with exit code')
    const cover = await generator.generateFrame(input('video_cover', videoId))
    expect(cover.metadata).toMatchObject({ derivativeStatus: 'fallback', fallbackReason: 'ffmpeg_failed', failureStage: 'extract_frame' })
  })

  test('storage failures retain their cause and are distinguished from extraction failures', async () => {
    const { generator, service, videoId } = await scenario(videos.get('normal')!)
    const cause = new Error('Object storage unavailable.')
    service.createFromBuffer = async () => { throw cause }
    await expect(generator.generateFrame(input('last_frame', videoId))).rejects.toMatchObject({
      cause,
      message: 'Unable to extract required last_frame from generated video at store_frame: Object storage unavailable.',
    })
  })
})

describe.skipIf(!Bun.which('ffmpeg'))('the junction frame with real FFmpeg (design 37)', () => {
  let tempDir: string
  const make = async (name: string, filter: string, audioSeconds = 0) => {
    const path = join(tempDir, `${name}.mp4`)
    await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=24:d=3', ...(audioSeconds ? ['-f', 'lavfi', '-i', `anullsrc=r=48000:cl=mono:d=${audioSeconds}`, '-c:a', 'aac'] : []),
      ...(filter ? ['-vf', filter] : []), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path])
    return readFile(path)
  }
  const generate = async (bytes: Uint8Array) => {
    const { service, storage } = createMediaObjectTestScenario()
    const video = await service.createFromBuffer({ accountId: 'account_1', body: bytes, kind: 'video', mimeType: 'video/mp4', origin: 'task_output', purpose: 'task_output', retention: 'task_scoped' })
    const frame = await new FfmpegVideoFrameGenerator(service).generateFrame(input('last_frame', video.id))
    const media = await service.getReadyMediaObject('account_1', frame.mediaObjectId!)
    const stored = await storage.getObject({ accountId: 'account_1', key: media.storageKey })
    const grey = await runFfmpeg(['-i', 'pipe:0', '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo', 'pipe:1'], stored.body)
    return { frame, media, brightness: grey[0]! }
  }

  beforeAll(async () => { tempDir = await mkdtemp(join(tmpdir(), 'mina-tail-fixtures-')) })
  afterAll(async () => { if (tempDir) await rm(tempDir, { force: true, recursive: true }) })

  test('an ordinary ending: the literal last frame, stored lossless', async () => {
    const { frame, media } = await generate(await make('plain', ''))
    expect(frame.metadata).toMatchObject({ tailFramesFromEnd: 0, tailOffsetSeconds: 0, derivativeStatus: 'generated' })
    expect(frame.metadata).not.toHaveProperty('tailSkipped')
    expect(media.mimeType).toBe('image/png')
  })

  test('a fade to black: the frame where the fade began, with the time and the reason', async () => {
    const { frame, brightness } = await generate(await make('fade', 'fade=t=out:st=2.5:d=0.4', 3.2))
    expect(frame.metadata?.tailSkipped).toEqual(['fade_dark'])
    expect(frame.metadata?.tailOffsetSeconds).toBeGreaterThan(0.4)
    expect(frame.metadata?.tailOffsetSeconds).toBeLessThan(0.6)
    expect(brightness).toBeGreaterThan(60)
  })

  test('a flash to white is passed over', async () => {
    const { frame, brightness } = await generate(await make('flash', "fade=t=out:st=2.7:d=0.2:color=white"))
    expect(frame.metadata?.tailSkipped).toEqual(['flash_bright'])
    expect(brightness).toBeLessThan(200)
  })

  test('blurred final frames are passed over', async () => {
    const { frame } = await generate(await make('blur', "boxblur=12:2:enable='gte(t,2.8)'"))
    expect(frame.metadata?.tailSkipped).toEqual(['blur'])
    expect(frame.metadata?.tailFramesFromEnd).toBeGreaterThanOrEqual(4)
  })

  test('a shot that ends after a cut keeps the last frame of its last composition', async () => {
    const { frame } = await generate(await make('cut', "drawbox=color=black@1:t=fill:enable='lt(t,2.6)',drawgrid=w=20:h=20:t=2:c=white:enable='lt(t,2.6)'"))
    expect(frame.metadata?.tailFramesFromEnd).toBe(0)
  })
})
