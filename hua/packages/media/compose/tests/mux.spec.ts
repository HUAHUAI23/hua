/** MP4 封装参数、空输出及导入前流、尺寸与时长探测核验测试。 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ComposeTaskIdSchema } from '@hua/compose'
import type { Ffmpeg } from '@hua/ffmpeg'
import { uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import { muxOutput, verifyComposeOutput } from '../src/mux.ts'
import { project } from './fixture.ts'

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'hua-mux-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function validProbe(overrides?: {
  duration?: string
  formatName?: string
  streams?: readonly Record<string, unknown>[]
}) {
  return {
    format: {
      duration: overrides?.duration ?? '8.000000',
      format_name: overrides?.formatName ?? 'mov,mp4,m4a,3gp,3g2,mj2',
    },
    streams: overrides?.streams ?? [
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv420p', disposition: { attached_pic: 0 } },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
    ],
  }
}

it('核验通过包含 H.264 视频、AAC 音频、目标尺寸与单帧内时长的 MP4 探测结果', () => {
  const { edl } = project()
  expect(verifyComposeOutput(edl, validProbe({ duration: '8.033' }), 1024)).toEqual({
    width: 1920,
    height: 1080,
    durationMs: 8033,
    bytes: 1024,
    videoCodec: 'h264',
    audioCodec: 'aac',
    sampleRate: 48_000,
    channels: 2,
  })
})

it.each([
  ['零字节', validProbe(), 0],
  ['缺少视频流', validProbe({ streams: [{ codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 }] }), 100],
  ['封面图伪装视频流', validProbe({
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, disposition: { attached_pic: 1 } },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
    ],
  }), 100],
  ['缺少音频流', validProbe({ streams: [{ codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 }] }), 100],
  ['错误视频编码', validProbe({
    streams: [
      { codec_type: 'video', codec_name: 'vp9', width: 1920, height: 1080 },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
    ],
  }), 100],
  ['错误音频编码', validProbe({
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080 },
      { codec_type: 'audio', codec_name: 'mp3', sample_rate: '48000', channels: 2 },
    ],
  }), 100],
  ['尺寸不匹配', validProbe({
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920 },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
    ],
  }), 100],
  ['像素格式不匹配', validProbe({
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, pix_fmt: 'yuv444p' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
    ],
  }), 100],
  ['容器非 MP4', validProbe({ formatName: 'matroska,webm' }), 100],
  ['时长偏长超一帧', validProbe({ duration: '8.034' }), 100],
  ['时长偏短超一帧', validProbe({ duration: '7.966' }), 100],
  ['探测结构非法', { format: {}, streams: [] }, 100],
])('拒绝异常封装输出：%s', (_, rawProbe, bytes) => {
  const { edl } = project()
  expect(() => verifyComposeOutput(edl, rawProbe, bytes))
    .toThrow(expect.objectContaining({ code: 'HUA_COMPOSE_INVALID_OUTPUT', stage: 'mux' }))
})

it('使用流复制封装 MP4 并在探测通过后回报进度，拒绝空输出与探测失败', async () => {
  const dir = await tempDir()
  const { projectId, edl } = project()
  const video = join(dir, 'picture.mp4')
  const audio = join(dir, 'audio.m4a')
  const execution = {
    projectId,
    taskId: ComposeTaskIdSchema.parse(uuidv7()),
    generation: 1,
    signal: new AbortController().signal,
    reportProgress: vi.fn(),
  }
  const run = vi.fn<Ffmpeg['run']>(async args => {
    await writeFile(args.at(-1)!, 'mp4-bytes')
    return ''
  })
  const probe = vi.fn<Ffmpeg['probe']>().mockResolvedValue(validProbe())
  const ffmpeg: Ffmpeg = { run, probe, resolve: vi.fn() }

  const result = await muxOutput({ ffmpeg, execution, edl, video, audio, directory: dir })
  expect(result.path).toBe(join(dir, 'output.mp4'))
  expect(result.probe).toMatchObject({ width: 1920, height: 1080, durationMs: 8000, bytes: 9, videoCodec: 'h264', audioCodec: 'aac' })
  expect(run).toHaveBeenCalledWith([
    '-protocol_whitelist', 'file', '-i', video,
    '-protocol_whitelist', 'file', '-i', audio,
    '-map', '0:v:0', '-map', '1:a:0',
    '-c:v', 'copy', '-c:a', 'copy',
    '-movflags', '+faststart',
    '-f', 'mp4', join(dir, 'output.mp4'),
  ], { signal: execution.signal })
  expect(probe).toHaveBeenCalledWith(join(dir, 'output.mp4'), execution.signal)
  expect(execution.reportProgress.mock.calls).toEqual([
    [{ stage: 'mux', completed: 0, total: 1 }],
    [{ stage: 'mux', completed: 1, total: 1 }],
  ])

  // 零字节输出拒绝且不调用 probe
  probe.mockClear()
  run.mockImplementationOnce(async args => {
    await writeFile(args.at(-1)!, '')
    return ''
  })
  await expect(muxOutput({ ffmpeg, execution, edl, video, audio, directory: dir }))
    .rejects.toMatchObject({ code: 'HUA_COMPOSE_INVALID_OUTPUT', stage: 'mux' })
  expect(probe).not.toHaveBeenCalled()

  // ffprobe 进程失败映射为 HUA_COMPOSE_INVALID_OUTPUT
  probe.mockRejectedValueOnce(new Error('corrupt moov atom'))
  await expect(muxOutput({ ffmpeg, execution, edl, video, audio, directory: dir }))
    .rejects.toMatchObject({ code: 'HUA_COMPOSE_INVALID_OUTPUT', stage: 'mux' })

  // ffprobe 超时保留 TimeoutError
  const timeout = new DOMException('probe timed out', 'TimeoutError')
  probe.mockRejectedValueOnce(timeout)
  await expect(muxOutput({ ffmpeg, execution, edl, video, audio, directory: dir }))
    .rejects.toBe(timeout)
})
