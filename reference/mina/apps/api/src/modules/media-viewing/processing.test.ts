import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runMediaCommand } from '../chat/media-command'
import { probeVideo } from './media-processing'
import { frameSheets } from './processing'

let dir = ''
let clip = ''
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mina-viewing-test-'))
  clip = join(dir, 'clip.mp4')
  await runMediaCommand('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc=s=1920x1080:r=25:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip], 60_000)
})
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

describe('viewing frames', () => {
  test('quality sends every frame on its own at the source resolution; economy puts six on an image', async () => {
    const range = { fromMs: 0, toMs: 2_000, close: false }
    const quality = await frameSheets(clip, range, dir, undefined, 'quality')
    expect(quality.map(sheet => sheet.times.length)).toEqual([1, 1, 1, 1])
    const file = join(dir, 'frame.jpg')
    await Bun.write(file, quality[0]!.bytes)
    const probe = await probeVideo(file)
    expect([probe.width, probe.height]).toEqual([1920, 1080])
    const economy = await frameSheets(clip, range, dir)
    expect(economy.map(sheet => sheet.times.length)).toEqual([4])
  }, 120_000)
})
