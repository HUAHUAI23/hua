import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { runMediaCommand } from '../chat/media-command'
import { readFile } from 'node:fs/promises'
import { analysisImages, audioClip, columnLayout, detectCuts, detectSilence, ECONOMY_STILL_LONG_SIDE, gridLayout, overviewSheets, probeVideo, proxyClip, sheetTimes, shotSheet, soundShare } from './decompose'
import { ANALYSIS_FRAME_PLAN } from './segments'
import type { ReferenceRecord } from './reference.repository'
import { ReferenceVideoService, type ReferenceMedia } from './reference-video.service'
import { ScratchSpace } from '../../lib/process/scratch'

/**
 * A 6.5 s vertical clip with three hard cuts (red 2 s, blue 3 s, green 1.5 s) and a tone only in
 * its first 2 s: the measurements have known answers.
 */
let dir = ''
let clip = ''
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mina-reference-test-'))
  clip = join(dir, 'clip.mp4')
  await runMediaCommand('ffmpeg', ['-hide_banner', '-y',
    '-f', 'lavfi', '-i', 'color=c=red:s=360x640:r=25:d=2',
    '-f', 'lavfi', '-i', 'color=c=blue:s=360x640:r=25:d=3',
    '-f', 'lavfi', '-i', 'color=c=green:s=360x640:r=25:d=1.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=4.5',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a][4:a]concat=n=2:v=0:a=1[a]',
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip], 60_000)
})
afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }) })

describe('reference decomposition', () => {
  test('probe reads length, frame and sound', async () => {
    const probe = await probeVideo(clip)
    expect(probe.durationSeconds).toBeGreaterThan(6.3)
    expect(probe.durationSeconds).toBeLessThan(6.8)
    expect(probe).toMatchObject({ width: 360, height: 640, hasAudio: true })
  })

  test('cuts land on the colour changes', async () => {
    const probe = await probeVideo(clip)
    const cuts = await detectCuts(clip, probe.durationSeconds)
    expect(cuts).toHaveLength(3)
    expect(cuts[1]!.start).toBeCloseTo(2, 0)
    expect(cuts[2]!.start).toBeCloseTo(5, 0)
    const silence = await detectSilence(clip, probe.durationSeconds)
    expect(soundShare(silence, cuts[0]!.start, cuts[0]!.end)).toBeGreaterThan(0.7)
    expect(soundShare(silence, cuts[1]!.start, cuts[1]!.end)).toBeLessThan(0.2)
  })

  test('stills, overview and proxies are produced', async () => {
    const probe = await probeVideo(clip)
    const cuts = await detectCuts(clip, probe.durationSeconds)
    expect(sheetTimes(cuts[0]!)).toEqual([0.333, 1, 1.667])
    const sheet = await shotSheet(clip, cuts[0]!, dir)
    expect([...sheet.slice(0, 2)]).toEqual([0xff, 0xd8])
    // A longer piece is a 3×2 grid; a hold is one still.
    const grid = await shotSheet(clip, { index: 9, start: 0, end: 6.2 }, dir, { interval: 1.2, min: 3 })
    expect([...grid.slice(0, 2)]).toEqual([0xff, 0xd8])
    // An analysis sheet of ten stills is a 4-column grid.
    const dense = await shotSheet(clip, { index: 11, start: 0, end: 5 }, dir, ANALYSIS_FRAME_PLAN)
    expect([...dense.slice(0, 2)]).toEqual([0xff, 0xd8])
    expect(gridLayout(10)).toEqual(['0_0', 'w0_0', 'w0+w0_0', 'w0+w0+w0_0', '0_h0', 'w0_h0', 'w0+w0_h0', 'w0+w0+w0_h0', '0_h0+h0', 'w0_h0+h0'])
    const hold = await shotSheet(clip, { index: 10, start: 2, end: 5, hold: true }, dir)
    expect([...hold.slice(0, 2)]).toEqual([0xff, 0xd8])
    const sound = await audioClip(clip, 0, 2, dir)
    expect(sound.byteLength).toBeGreaterThan(0)
    const overview = await overviewSheets(clip, cuts, dir)
    expect(overview).toHaveLength(1)
    const standard = await proxyClip(clip, 0, probe.durationSeconds, 'standard', dir, true)
    const light = await proxyClip(clip, 0, probe.durationSeconds, 'light', dir, true)
    expect(standard.byteLength).toBeGreaterThan(0)
    expect(light.byteLength).toBeGreaterThan(0)
    const proxyProbe = await probeVideo(join(dir, 'proxy-light-0.mp4'))
    // "480p" caps the short side; the light proxy also drops to two frames a second.
    expect(Math.min(proxyProbe.width!, proxyProbe.height!)).toBeLessThanOrEqual(480)
    expect(proxyProbe.fps).toBe(2)
  }, 60_000)
})

describe('measuring a reference once', () => {
  test('quality sends each still at the source resolution; economy keeps faces readable and spreads stills over images', async () => {
    const wide = join(dir, 'wide.mp4')
    await runMediaCommand('ffmpeg', ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'testsrc=s=2336x1080:r=25:d=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', wide], 60_000)
    const piece = { index: 1, start: 0, end: 5 }
    const sizeOf = async (bytes: Uint8Array) => {
      const file = join(dir, `size-${crypto.randomUUID()}.jpg`)
      await Bun.write(file, bytes)
      const probe = await probeVideo(file).catch(() => undefined)
      return [probe?.width, probe?.height]
    }
    const quality = await analysisImages(wide, piece, dir, ANALYSIS_FRAME_PLAN, 'quality', { width: 2336, height: 1080 })
    // Ten stills, each its own image, nothing scaled.
    expect(quality).toHaveLength(10)
    expect(quality.every(image => image.times.length === 1)).toBe(true)
    expect(await sizeOf(quality[0]!.data)).toEqual([2336, 1080])
    const economy = await analysisImages(wide, piece, dir, ANALYSIS_FRAME_PLAN, 'economy', { width: 2336, height: 1080 })
    // Three a row and three rows on an image: ten stills take two images, each still 640 wide.
    expect(economy.map(image => image.times.length)).toEqual([9, 1])
    expect((await sizeOf(economy[0]!.data))[0]).toBe(ECONOMY_STILL_LONG_SIDE * 3)
    expect((await sizeOf(economy[1]!.data))[0]).toBe(ECONOMY_STILL_LONG_SIDE)
    expect(columnLayout(4, 3)).toEqual(['0_0', 'w0_0', 'w0+w0_0', '0_h0'])
  }, 120_000)

  test('the silent spans are kept with the probe and later runs read them from there', async () => {
    let record = { id: 'ref', accountId: 'account', projectId: 'p', episodeId: 'e', sourceMediaObjectId: 'source', sourceName: 'clip.mp4',
      cuts: [], overviewSheetIds: [], segments: {}, focus: [], castMapping: [], version: 0 } as unknown as ReferenceRecord
    const updates: Array<Record<string, unknown>> = []
    let created = 0
    const media = {
      getReadyMediaObject: async () => ({ id: 'source', byteSize: (await readFile(clip)).byteLength }),
      readObjectStream: async () => new Response(await readFile(clip)).body!,
      createFromBuffer: async () => ({ id: `still_${++created}` }),
      discard: async () => undefined,
    } as unknown as ReferenceMedia
    const repository = {
      find: async () => record,
      update: async (_account: string, _id: string, patch: Record<string, unknown>) => { updates.push(patch); record = { ...record, ...patch } as ReferenceRecord; return record },
    }
    const service = new ReferenceVideoService({ repository: repository as never, media, maxBytes: 50_000_000 })
    const first = await service.withPrepared('account', 'ref', async prepared => prepared.probe)
    expect(first.silence?.length).toBeGreaterThan(0)
    expect(first.silence![0]!.start).toBeCloseTo(2, 0)
    expect((updates[0]!.probe as { silence: unknown[] }).silence).toEqual(first.silence!)
    // Measured already: the second run takes the stored probe and stores nothing.
    const second = await service.withPrepared('account', 'ref', async prepared => prepared.probe)
    expect(second.silence).toEqual(first.silence!)
    expect(updates).toHaveLength(1)
  }, 60_000)
})

describe('measuring when stills cannot be made', () => {
  test('a piece whose sheet fails falls back to one still, then to none; a failed overview is left out; the analysis still gets its pieces', async () => {
    let record = { id: 'ref', accountId: 'account', projectId: 'p', episodeId: 'e', sourceMediaObjectId: 'source', sourceName: 'clip.mp4',
      cuts: [], overviewSheetIds: [], segments: {}, focus: [], castMapping: [], version: 0 } as unknown as ReferenceRecord
    const updates: Array<Record<string, unknown>> = []
    const media = {
      getReadyMediaObject: async () => ({ id: 'source', byteSize: (await readFile(clip)).byteLength }),
      readObjectStream: async () => new Response(await readFile(clip)).body!,
      createFromBuffer: async () => ({ id: `still_${updates.length}_${Math.random()}` }),
      discard: async () => undefined,
    } as unknown as ReferenceMedia
    const repository = {
      find: async () => record,
      update: async (_account: string, _id: string, patch: Record<string, unknown>) => { updates.push(patch); record = { ...record, ...patch } as ReferenceRecord; return record },
    }
    const calls: Array<{ index: number; hold: boolean }> = []
    const service = new ReferenceVideoService({ repository: repository as never, media, maxBytes: 50_000_000, stills: {
      // Piece 1 has no sheet at all; piece 2 only manages its middle still; the rest are fine.
      shotSheet: async (_path, cut) => {
        calls.push({ index: cut.index, hold: Boolean(cut.hold) })
        if (cut.index === 1 || (cut.index === 2 && !cut.hold)) throw new Error('ffmpeg failed')
        return new Uint8Array([0xff, 0xd8])
      },
      overviewSheets: async () => { throw new Error('overview failed') },
    } })
    const prepared = await service.withPrepared('account', 'ref', async value => value)
    expect(prepared.cuts.length).toBeGreaterThanOrEqual(3)
    expect(prepared.cuts[0]).toMatchObject({ sheetFailed: true })
    expect(prepared.cuts[0]!.sheetMediaId).toBeUndefined()
    expect(prepared.cuts[1]!.sheetMediaId).toBeDefined()
    expect(prepared.cuts[1]!.frameTimes).toHaveLength(1)
    expect(prepared.cuts[2]!.frameTimes!.length).toBeGreaterThan(1)
    expect(calls.filter(call => call.index === 1).map(call => call.hold)).toEqual([false, true])
    expect(prepared.record.overviewSheetIds).toEqual([])
    // Measured once: a piece without a sheet is not measured again on the next run.
    const before = calls.length
    await service.withPrepared('account', 'ref', async value => value)
    expect(calls.length).toBe(before)
  }, 60_000)
})

describe('reference work without scratch space', () => {
  test('the person is told the server has no room; paths, users and volume settings stay in the server log', async () => {
    const record = { id: 'ref', accountId: 'account', sourceMediaObjectId: 'source', cuts: [], clips: {} } as unknown as ReferenceRecord
    const media = { getReadyMediaObject: async () => ({ id: 'source', byteSize: 1024 }) } as unknown as ReferenceMedia
    for (const scratch of [new ScratchSpace('/nonexistent/mina-scratch', 1024 ** 3, true, async () => 1024 ** 3), new ScratchSpace(tmpdir(), 1024, false)]) {
      const service = new ReferenceVideoService({ repository: { find: async () => record } as never, media, maxBytes: 50_000_000, scratch })
      const error = await service.withPrepared('account', 'ref', async () => undefined).catch(failure => failure as Error & { code?: string })
      expect(error!.code).toBe('REFERENCE_VIDEO_NO_SCRATCH_SPACE')
      expect(error!.message).toBe('The server has no room to analyse this video right now. Please try again later.')
      expect(error!.message).not.toMatch(/nonexistent|uid|fsGroup|MINA_SCRATCH/)
    }
  })
})
