/** 经 Host 受管进程生成异构原件，并在本地逐帧回读拼接结果。 */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { COMPOSE_CAPTION_FONT_FILE, createComposeExecutor, type ComposePictures } from '@hua/compose'
import type { Ffmpeg } from '@hua/ffmpeg'
import { newMediaObjectId } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { managed } from '../../ffmpeg/tests/managed.ts'
import { sample, sandbox } from './render-fixture.ts'

async function setup() {
  const home = await sandbox()
  const ffmpeg = await managed(home)
  const fixture = sample(home, ffmpeg)
  const { options, first, second } = fixture
  await ffmpeg.run([
    '-f', 'lavfi', '-i', 'color=black:s=320x180:r=24:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-c:v', 'h264', '-c:a', 'aac', options.mediaStore.pathFor(first.id),
  ])
  await ffmpeg.run([
    '-f', 'lavfi', '-i', 'color=white:s=180x320:r=25:d=4',
    '-c:v', 'h264', options.mediaStore.pathFor(second.id),
  ])
  return { ...fixture, ffmpeg, home }
}

async function pixels(ffmpeg: Ffmpeg, pictures: ComposePictures) {
  const raw = join(pictures.directory, 'center.gray')
  await ffmpeg.run([
    '-protocol_whitelist', 'file', '-i', pictures.video,
    '-vf', 'crop=2:2,format=gray', '-f', 'rawvideo', raw,
  ])
  return (await readFile(raw)).filter((_, i) => i % 4 === 0)
}

async function audioRms(ffmpeg: Ffmpeg, path: string, startMs: number, endMs: number) {
  const raw = join(dirname(path), `decoded-audio-${startMs}-${endMs}.s16le`)
  await ffmpeg.run(['-protocol_whitelist', 'file', '-i', path, '-f', 's16le', '-acodec', 'pcm_s16le', '-ar', '48000', '-ac', '2', raw])
  const pcm = await readFile(raw)
  const firstSample = Math.floor(startMs * 48) * 2
  const lastSample = Math.floor(endMs * 48) * 2
  let energy = 0
  for (let index = firstSample; index < lastSample; index++) {
    const sample = pcm.readInt16LE(index * 2) / 32768
    energy += sample * sample
  }
  return Math.sqrt(energy / (lastSample - firstSample))
}

const systemCaptionFont = [
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
].find(path => existsSync(path))

async function subtitleBandMetrics(ffmpeg: Ffmpeg, videoPath: string, timeMs: number, width: number, height: number) {
  const raw = join(dirname(videoPath), `sub-band-${timeMs}.gray`)
  await ffmpeg.run([
    '-protocol_whitelist', 'file', '-ss', (timeMs / 1000).toFixed(3), '-i', videoPath,
    '-frames:v', '1', '-vf', 'format=gray', '-f', 'rawvideo', raw,
  ])
  const frame = await readFile(raw)
  const startRow = Math.floor(height * 0.7)
  let lit = 0
  let minY = height
  let maxY = -1
  for (let y = startRow; y < height; y++) {
    const rowOffset = y * width
    for (let x = 0; x < width; x++) {
      if ((frame[rowOffset + x] ?? 0) > 60) {
        lit++
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  return { lit, height: maxY >= minY ? maxY - minY + 1 : 0 }
}

describe.runIf(existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe'))('受管 FFmpeg', { timeout: 60000 }, () => {
  it('横版 24 fps 有声和竖版 25 fps 无声素材叠化成 240 帧，检查转场前、中、后画面', async () => {
    const { options, execution, edl, ffmpeg, home } = await setup()
    let frames = new Uint8Array(0)
    const probes: unknown[] = []
    const executor = createComposeExecutor(options, async ({ signal }, _, pictures) => {
      for (const path of [...pictures.normalized, pictures.video, pictures.output]) probes.push(await ffmpeg.probe(path, signal))
      expect(pictures.probe).toMatchObject({
        width: 1920, height: 1080, durationMs: 8000, videoCodec: 'h264', audioCodec: 'aac', sampleRate: 48_000, channels: 2,
      })
      expect(pictures.probe.bytes).toBeGreaterThan(0)
      frames = await pixels(ffmpeg, pictures)
      return { status: 'succeeded', outputMediaId: newMediaObjectId() }
    })
    expect(await executor.run(execution, edl)).toMatchObject({ status: 'succeeded' })
    const video = { codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '30/1', pix_fmt: 'yuv420p' }
    const audio = { codec_type: 'audio', sample_rate: '48000', channels: 2 }
    expect(probes).toMatchObject([
      { streams: [video, audio] }, { streams: [video, audio] },
      { streams: [video], format: { duration: '8.000000' } },
      { streams: [{ ...video, codec_name: 'h264' }, { ...audio, codec_name: 'aac' }], format: { duration: '8.000000' } },
    ])
    expect(frames.length).toBe(240)
    expect(frames[119]).toBeLessThan(10)
    expect(frames[135]).toBeGreaterThan(115)
    expect(frames[135]).toBeLessThan(140)
    expect(frames[150]).toBeGreaterThan(245)
    expect((await readdir(home)).filter(file => file.startsWith('compose-'))).toEqual([])
  })

  it('硬切前后相邻帧无混色，非整帧裁剪按累计时间取整', async () => {
    const { options, execution, edl, ffmpeg } = await setup()
    const clips = edl.clips.map(clip => ({ ...clip, outMs: clip.inMs + 510, dissolveMs: 0 }))
    let frames = new Uint8Array(0)
    const executor = createComposeExecutor(options, async (_, __, pictures) => {
      frames = await pixels(ffmpeg, pictures)
      return { status: 'succeeded', outputMediaId: newMediaObjectId() }
    })
    expect(await executor.run(execution, { ...edl, clips })).toMatchObject({ status: 'succeeded' })
    expect(frames.length).toBe(31)
    expect(frames[14]).toBeLessThan(10)
    expect(frames[15]).toBeGreaterThan(245)
  })

  it('按 atMs 混入附加音轨，输出 48 kHz 双声道并裁齐片尾', async () => {
    const { options, execution, edl, ffmpeg, home, objects, first } = await setup()
    const musicId = newMediaObjectId()
    objects.set(musicId, {
      ...first, id: musicId, sha256: 'c'.repeat(64), mime: 'audio/wav', durationMs: 5000,
    })
    const audioEdl = {
      ...edl,
      tracks: [
        { mediaId: musicId, inMs: 0, outMs: 5000, atMs: 5000, gain: 1 },
        { mediaId: musicId, inMs: 0, outMs: 5000, atMs: 6500, gain: 0.5 },
      ],
    }
    await ffmpeg.run(['-f', 'lavfi', '-i', 'sine=frequency=880:duration=5', '-c:a', 'pcm_s16le', options.mediaStore.pathFor(musicId)])
    let probe: unknown
    let levels = { silentClip: 0, beforeOffset: 0, afterOffset: 0, overlappingTracks: 0, tail: 0 }
    const executor = createComposeExecutor(options, async (_, __, pictures) => {
      probe = await ffmpeg.probe(pictures.audio, execution.signal)
      levels = {
        silentClip: await audioRms(ffmpeg, pictures.normalized[1]!, 500, 3500),
        beforeOffset: await audioRms(ffmpeg, pictures.audio, 4600, 4900),
        afterOffset: await audioRms(ffmpeg, pictures.audio, 5500, 5800),
        overlappingTracks: await audioRms(ffmpeg, pictures.audio, 7000, 7300),
        tail: await audioRms(ffmpeg, pictures.audio, 7600, 7900),
      }
      return { status: 'succeeded', outputMediaId: newMediaObjectId() }
    })
    expect(await executor.run(execution, audioEdl)).toMatchObject({ status: 'succeeded' })
    expect(probe).toMatchObject({ streams: [{ codec_type: 'audio', sample_rate: '48000', channels: 2 }] })
    const { format } = z.object({ format: z.object({ duration: z.coerce.number() }) }).parse(probe)
    expect(format.duration).toBeCloseTo(8, 1)
    expect(levels.silentClip).toBeLessThan(0.001)
    expect(levels.afterOffset).toBeGreaterThan(levels.beforeOffset * 1.5)
    expect(levels.overlappingTracks).toBeGreaterThan(levels.afterOffset * 0.7)
    expect(levels.tail).toBeGreaterThan(0.01)
    expect((await readdir(home)).filter(file => file.startsWith('compose-'))).toEqual([])
  })

  it.each(['transcode', 'join'])('取消 %s 后等待子进程退出并删除临时目录', async stage => {
    const { options, execution, edl, ffmpeg, controller, home } = await setup()
    const spawn = vi.spyOn(LocalSubprocessRuntime.prototype, 'spawn')
    onTestFinished(() => { spawn.mockRestore() })
    const run: Ffmpeg['run'] = async (args, settings) => {
      const pending = ffmpeg.run(args, settings)
      if (args.includes(stage === 'transcode' ? '-ss' : '-an')) controller.abort()
      return pending
    }
    const finish = vi.fn<Parameters<typeof createComposeExecutor>[1]>()
    const executor = createComposeExecutor({ ...options, ffmpeg: { ...ffmpeg, run } }, finish)
    const clips = edl.clips.map(clip => ({ ...clip, outMs: clip.inMs + 500, dissolveMs: 0 }))
    expect(await executor.run(execution, { ...edl, clips })).toEqual({ status: 'cancelled' })
    const child = spawn.mock.results.at(-1)
    if (child?.type !== 'return') throw new Error('Expected a managed child process')
    expect(spawn.mock.calls.at(-1)?.[0].argv).toContain(stage === 'transcode' ? '-ss' : '-an')
    expect(await child.value.waitForExit(AbortSignal.timeout(1000))).toBe(true)
    expect(finish).not.toHaveBeenCalled()
    expect((await readdir(home)).filter(file => file.startsWith('compose-'))).toEqual([])
  })

  it('缺字体时字幕任务在预检拒绝，空字幕轨跳过烧录并封装有效 MP4', async () => {
    const { options, execution, edl, home } = await setup()
    const shortClip = { ...edl.clips[0]!, inMs: 0, outMs: 1000, dissolveMs: 0 }
    const finish = vi.fn<Parameters<typeof createComposeExecutor>[1]>(async () => ({
      status: 'succeeded', outputMediaId: newMediaObjectId(),
    }))
    const executor = createComposeExecutor(options, finish)

    const missingFontResult = await executor.run(execution, {
      ...edl,
      clips: [shortClip],
      captions: [{ startMs: 0, endMs: 800, text: '缺字体中文' }],
    })
    expect(missingFontResult).toEqual({ status: 'failed', error: { code: 'HUA_COMPOSE_UNSUPPORTED', stage: 'check' } })
    expect(finish).not.toHaveBeenCalled()

    const skipResult = await executor.run(execution, { ...edl, clips: [shortClip], captions: [] })
    expect(skipResult.status).toBe('succeeded')
    expect(execution.reportProgress.mock.calls.map(([p]) => p.stage)).not.toContain('subtitle')
    expect(finish.mock.calls[0]![2].probe).toMatchObject({
      width: 1920, height: 1080, durationMs: 1000, videoCodec: 'h264', audioCodec: 'aac',
    })
    expect((await readdir(home)).filter(file => file.startsWith('compose-'))).toEqual([])
  })

  it.runIf(Boolean(systemCaptionFont))('用随包中文字体烧录中文、显式换行和转义后的 ASS 指令，并封装探测 MP4', async () => {
    const { options, execution, edl, ffmpeg, home } = await setup()
    await mkdir(join(home, 'fonts'), { recursive: true })
    await copyFile(systemCaptionFont!, join(home, 'fonts', COMPOSE_CAPTION_FONT_FILE))

    const shortEdl = {
      ...edl,
      clips: [{ ...edl.clips[0]!, inMs: 0, outMs: 2000, dissolveMs: 0 }],
      captions: [
        { startMs: 0, endMs: 600, text: '中文单行' },
        { startMs: 600, endMs: 1200, text: '第一行中文\n第二行中文' },
        { startMs: 1200, endMs: 1800, text: '{\\alpha&HFF&}可见\\N不换行' },
      ],
    }

    let measured = {
      singleLine: { lit: 0, height: 0 },
      twoLines: { lit: 0, height: 0 },
      escapedTag: { lit: 0, height: 0 },
      blankTail: { lit: 0, height: 0 },
    }
    let outputProbe: ComposePictures['probe'] | undefined
    const executor = createComposeExecutor(options, async (_, __, pictures) => {
      outputProbe = pictures.probe
      measured = {
        singleLine: await subtitleBandMetrics(ffmpeg, pictures.output, 300, 1920, 1080),
        twoLines: await subtitleBandMetrics(ffmpeg, pictures.output, 900, 1920, 1080),
        escapedTag: await subtitleBandMetrics(ffmpeg, pictures.output, 1500, 1920, 1080),
        blankTail: await subtitleBandMetrics(ffmpeg, pictures.output, 1900, 1920, 1080),
      }
      return { status: 'succeeded', outputMediaId: newMediaObjectId() }
    })

    expect(await executor.run(execution, shortEdl)).toMatchObject({ status: 'succeeded' })
    expect(outputProbe).toMatchObject({
      width: 1920, height: 1080, videoCodec: 'h264', audioCodec: 'aac', sampleRate: 48_000, channels: 2,
    })
    expect(Math.abs((outputProbe?.durationMs ?? 0) - 2000)).toBeLessThanOrEqual(34)
    expect(execution.reportProgress.mock.calls.map(([p]) => p)).toContainEqual({ stage: 'subtitle', completed: 0, total: 1 })
    expect(execution.reportProgress.mock.calls.map(([p]) => p)).toContainEqual({ stage: 'subtitle', completed: 1, total: 1 })
    expect(execution.reportProgress.mock.calls.map(([p]) => p)).toContainEqual({ stage: 'mux', completed: 1, total: 1 })

    expect(measured.blankTail.lit).toBe(0)
    expect(measured.singleLine.lit).toBeGreaterThan(200)
    expect(measured.singleLine.height).toBeGreaterThan(20)
    expect(measured.twoLines.height).toBeGreaterThan(measured.singleLine.height * 1.6)
    expect(measured.escapedTag.lit).toBeGreaterThan(measured.singleLine.lit)
    expect(measured.escapedTag.height).toBeLessThan(measured.singleLine.height * 1.4)
    expect((await readdir(home)).filter(file => file.startsWith('compose-'))).toEqual([])
  })
})
