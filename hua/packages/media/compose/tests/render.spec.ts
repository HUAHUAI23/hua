/** 经 Host 受管进程生成异构原件，并在本地逐帧回读拼接结果。 */
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { createComposeExecutor, type ComposePictures } from '@hua/compose'
import type { Ffmpeg } from '@hua/ffmpeg'
import { newMediaObjectId } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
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

describe.runIf(existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe'))('受管 FFmpeg', { timeout: 60000 }, () => {
  it('横版 24 fps 有声和竖版 25 fps 无声素材叠化成 240 帧，检查转场前、中、后画面', async () => {
    const { options, execution, edl, ffmpeg, home } = await setup()
    let frames = new Uint8Array(0)
    const probes: unknown[] = []
    const executor = createComposeExecutor(options, async ({ signal }, _, pictures) => {
      for (const path of [...pictures.normalized, pictures.video]) probes.push(await ffmpeg.probe(path, signal))
      frames = await pixels(ffmpeg, pictures)
      return { status: 'succeeded', outputMediaId: newMediaObjectId() }
    })
    expect(await executor.run(execution, edl)).toMatchObject({ status: 'succeeded' })
    const video = { codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '30/1', pix_fmt: 'yuv420p' }
    const audio = { codec_type: 'audio', sample_rate: '48000', channels: 2 }
    expect(probes).toMatchObject([
      { streams: [video, audio] }, { streams: [video, audio] },
      { streams: [video], format: { duration: '8.000000' } },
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
})
