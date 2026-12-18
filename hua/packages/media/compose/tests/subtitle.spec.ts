/** 字幕纯文本转义、ASS 生成、空轨跳过、缺字体与空输出校验测试。 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ComposeTaskIdSchema } from '@hua/compose'
import type { Ffmpeg } from '@hua/ffmpeg'
import { uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  COMPOSE_CAPTION_FONT_FILE,
  COMPOSE_CAPTION_FONT_NAME,
  buildAssDocument,
  burnSubtitles,
  escapeCaptionText,
  escapeSubtitlesFilterPath,
} from '../src/subtitle.ts'
import { project } from './fixture.ts'

async function tempDir(prefix = "hua-subtitle 中文,'[]-") {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function createExecution(projectId: ReturnType<typeof project>['projectId']) {
  return {
    projectId,
    taskId: ComposeTaskIdSchema.parse(uuidv7()),
    generation: 1,
    signal: new AbortController().signal,
    reportProgress: vi.fn(),
  }
}

it('保留换行并转义控制字符、反斜杠指令与 ASS 样式块', () => {
  expect(escapeCaptionText('第一行\n第二行\r\n第三行\r第四行')).toBe('第一行\\N第二行\\N第三行\\N第四行')
  expect(escapeCaptionText('第一行\u2028第二行\u2029第三行')).toBe('第一行\\N第二行\\N第三行')
  expect(escapeCaptionText('中文\t缩进\x00\x07\x1b\x7f\u009f正常')).toBe('中文 缩进正常')
  expect(escapeCaptionText('{\\alpha&HFF&}可见{\\r}')).toBe('\\{\\\u200balpha&HFF&\\}可见\\{\\\u200br\\}')
  expect(escapeCaptionText('字面\\N换行\\n与\\h空格')).toBe('字面\\\u200bN换行\\\u200bn与\\\u200bh空格')
  expect(escapeCaptionText('末尾反斜杠\\\n新行')).toBe('末尾反斜杠\\\u200b\\N新行')
  expect(escapeCaptionText('注入\n[Events]\nDialogue: 0,0:00:00.00,0:00:09.00,Default,,0,0,0,,hack')).not.toMatch(/[\r\n]/)
})

it('生成引用随包中文字体和目标分辨率的 ASS 文档', () => {
  const { edl } = project()
  const ass = buildAssDocument({
    ...edl,
    output: { ...edl.output, size: '1080x1920' },
    captions: [
      { startMs: 1000, endMs: 3000, text: '镜头一：雨夜老港口\n第二行字幕' },
      { startMs: 5200, endMs: 5201, text: '{\\b1}特殊&转义 100%' },
    ],
  })
  expect(ass).toContain('PlayResX: 1080')
  expect(ass).toContain('PlayResY: 1920')
  expect(ass).toContain(`Style: Default,${COMPOSE_CAPTION_FONT_NAME},64,`)
  expect(ass).toContain('Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,镜头一：雨夜老港口\\N第二行字幕')
  expect(ass).toContain('Dialogue: 0,0:00:05.20,0:00:05.21,Default,,0,0,0,,\\{\\\u200bb1\\}特殊&转义 100%')
})

it('空字幕轨跳过烧录，不读取字体也不启动 FFmpeg', async () => {
  const dir = await tempDir()
  const { projectId, edl } = project()
  const video = join(dir, 'picture.mp4')
  const run = vi.fn<Ffmpeg['run']>()
  const resolve = vi.fn<Ffmpeg['resolve']>()
  const execution = createExecution(projectId)

  const output = await burnSubtitles({
    ffmpeg: { run, probe: vi.fn(), resolve },
    execution,
    edl: { ...edl, captions: [] },
    video,
    directory: dir,
    bitrate: 8_000_000,
  })

  expect(output).toBe(video)
  expect(resolve).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
  expect(execution.reportProgress).not.toHaveBeenCalled()
})

it('缺少随包字体时在 subtitle 阶段报 HUA_COMPOSE_UNSUPPORTED', async () => {
  const dir = await tempDir()
  const bundleRoot = await tempDir('hua-bundle-nofont-')
  const { projectId, edl } = project()
  const run = vi.fn<Ffmpeg['run']>()
  const execution = createExecution(projectId)

  await expect(burnSubtitles({
    ffmpeg: {
      run,
      probe: vi.fn(),
      resolve: () => ({ ffmpeg: join(bundleRoot, 'bin', 'ffmpeg'), ffprobe: join(bundleRoot, 'bin', 'ffprobe'), version: 'test' }),
    },
    execution,
    edl,
    video: join(dir, 'picture.mp4'),
    directory: dir,
    bitrate: 8_000_000,
  })).rejects.toMatchObject({ code: 'HUA_COMPOSE_UNSUPPORTED', stage: 'subtitle' })

  expect(run).not.toHaveBeenCalled()
  expect(execution.reportProgress).not.toHaveBeenCalled()
})

it('使用隔离 fontconfig 和随包 fontsdir 烧录字幕，并拒绝零字节或缺失输出', async () => {
  const dir = await tempDir()
  const bundleRoot = await tempDir('hua-bundle-font-')
  await mkdir(join(bundleRoot, 'fonts'), { recursive: true })
  await writeFile(join(bundleRoot, 'fonts', COMPOSE_CAPTION_FONT_FILE), 'font-bytes')
  const { projectId, edl } = project()
  const video = join(dir, 'picture.mp4')
  const execution = createExecution(projectId)

  const run = vi.fn<Ffmpeg['run']>(async args => {
    await writeFile(args.at(-1)!, 'subtitled-video')
    return ''
  })
  const ffmpeg: Ffmpeg = {
    run,
    probe: vi.fn(),
    resolve: () => ({ ffmpeg: join(bundleRoot, 'bin', 'ffmpeg'), ffprobe: join(bundleRoot, 'bin', 'ffprobe'), version: 'test' }),
  }

  const output = await burnSubtitles({
    ffmpeg,
    execution,
    edl: { ...edl, captions: [{ startMs: 0, endMs: 2000, text: '中文\n{\\c&HFF&}文本' }] },
    video,
    directory: dir,
    bitrate: 8_000_000,
  })

  expect(output).toBe(join(dir, 'subtitled.mp4'))
  expect(run).toHaveBeenCalledTimes(1)
  const [args, runOptions] = run.mock.calls[0]!
  expect(runOptions?.fontConfigFile).toBe(join(dir, 'fonts.conf'))
  expect(await readFile(join(dir, 'fonts.conf'), 'utf8')).toBe('<fontconfig></fontconfig>')
  const vf = args[args.indexOf('-vf') + 1]
  expect(vf).toBe(`subtitles=filename=${escapeSubtitlesFilterPath(join(dir, 'captions.ass'))}:fontsdir=fonts,format=yuv420p`)
  expect(args).toContain('-protocol_whitelist')
  expect(args).toContain('file')
  expect(await readFile(join(dir, 'captions.ass'), 'utf8')).toContain('中文\\N\\{\\\u200bc&HFF&\\}文本')
  expect(execution.reportProgress.mock.calls).toEqual([
    [{ stage: 'subtitle', completed: 0, total: 1 }],
    [{ stage: 'subtitle', completed: 1, total: 1 }],
  ])

  // 零字节输出必须拒绝
  run.mockImplementationOnce(async callArgs => {
    await writeFile(callArgs.at(-1)!, '')
    return ''
  })
  await expect(burnSubtitles({ ffmpeg, execution, edl, video, directory: dir, bitrate: 8_000_000 }))
    .rejects.toMatchObject({ code: 'HUA_COMPOSE_INVALID_OUTPUT', stage: 'subtitle' })

  // 进程退出 0 但未生成文件也必须拒绝
  const missingDir = await tempDir()
  run.mockResolvedValueOnce('')
  await expect(burnSubtitles({ ffmpeg, execution, edl, video, directory: missingDir, bitrate: 8_000_000 }))
    .rejects.toMatchObject({ code: 'HUA_COMPOSE_INVALID_OUTPUT', stage: 'subtitle' })
})
