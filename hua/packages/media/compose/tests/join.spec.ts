/** 批内和跨批转场共用成片累计帧位置。 */
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ComposeTaskIdSchema } from '@hua/compose'
import type { Ffmpeg } from '@hua/ffmpeg'
import { uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import { joinPictures } from '../src/join.ts'
import { project } from './fixture.ts'

it('120 段分批拼接，跨批叠化使用累计帧偏移，报告每步并释放批次文件', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hua-join-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const { projectId, edl } = project()
  const clips = Array.from({ length: 120 }, (_, i) => ({
    ...edl.clips[1]!, outMs: 101, dissolveMs: i === 11 || i === 12 ? 33 : 0,
  }))
  const graphs: string[] = []
  const run: Ffmpeg['run'] = async (args, options) => {
    expect(options?.signal).toBe(execution.signal)
    const inputs = args.filter(arg => arg === '-i').length
    expect(inputs).toBeLessThanOrEqual(12)
    expect(args.filter(arg => arg === 'file')).toHaveLength(inputs)
    graphs.push(args[args.indexOf('-filter_complex') + 1]!)
    await writeFile(args.at(-1)!, 'picture')
    return ''
  }
  const execution = {
    projectId, taskId: ComposeTaskIdSchema.parse(uuidv7()), generation: 1,
    signal: new AbortController().signal, reportProgress: vi.fn(),
  }
  const paths = clips.map((_, i) => join(directory, `normalized-${i}.mp4`))
  const output = await joinPictures({ run, probe: vi.fn(), resolve: vi.fn() }, execution, { ...edl, clips }, paths, directory, 8000000)
  expect(graphs[0]).toContain('concat=n=2:v=1:a=0')
  expect(graphs[1]).toContain('duration=0.033333:offset=0.066667')
  expect(graphs.at(-1)).toContain('duration=0.033333:offset=1.166667')
  expect(execution.reportProgress.mock.calls).toEqual(Array.from({ length: 12 }, (_, completed) => [{ stage: 'join', completed, total: 11 }]))
  expect(await readdir(directory)).toEqual(['picture-10.mp4'])
  expect(output).toBe(join(directory, 'picture-10.mp4'))
})
