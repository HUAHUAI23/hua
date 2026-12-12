import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ProcessMemoryLimitError } from '../../lib/process/run-command'
import { atempoChain, canStreamCopy, composeClips, frameOf, joinArguments, normalizeArguments, placeClips, probeClip, timelineArguments, type ClipProbe } from './compose-engine'

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0
const silent = { width: 720, height: 1280, frameRate: '24/1', videoCodec: 'h264', pixelFormat: 'yuv420p', durationMs: 4000 }
const probe = (overrides: Partial<ClipProbe> = {}): ClipProbe => ({ ...silent, audioCodec: 'aac', audioRate: 48000, audioChannels: 2, ...overrides })

describe('composition planning', () => {
  test('stream copy needs identical encodings and no trims', () => {
    expect(canStreamCopy([{ path: 'a' }, { path: 'b' }], [probe(), probe()])).toBe(true)
    expect(canStreamCopy([{ path: 'a' }, { path: 'b' }], [probe(), probe({ width: 1280, height: 720 })])).toBe(false)
    expect(canStreamCopy([{ path: 'a' }, { path: 'b' }], [probe(), silent])).toBe(false)
    expect(canStreamCopy([{ path: 'a', trimEndMs: 2000 }, { path: 'b' }], [probe(), probe()])).toBe(false)
  })

  test('each clip is fitted onto the first frame on its own, with bounded threads, and a silent clip gets silence', () => {
    const frame = frameOf([probe(), { ...silent, width: 1280, height: 720 }])
    expect(frame).toEqual({ width: 720, height: 1280 })
    const trimmed = normalizeArguments({ path: 'a.mp4', trimStartMs: 500, trimEndMs: 2500 }, probe(), frame, 'part-0.mov', 2)
    expect(trimmed.slice(0, 10)).toEqual(['-filter_complex_threads', '1', '-threads', '2', '-ss', '0.500', '-t', '2.000', '-i', 'a.mp4'])
    expect(trimmed).toContain('pcm_s16le')
    const graph = (args: string[]) => args[args.indexOf('-filter_complex') + 1]!
    expect(graph(trimmed)).toContain('[0:a:0]aresample=48000')
    const quiet = normalizeArguments({ path: 'b.mp4' }, { ...silent, width: 1280, height: 720, durationMs: 3000 }, frame, 'part-1.mov', 2)
    expect(quiet).toContain('anullsrc=r=48000:cl=stereo')
    expect(graph(quiet)).toContain('[0:v:0]scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280')
    expect(graph(quiet)).toContain('[1:a:0]aresample=48000')
    expect(quiet.slice(quiet.indexOf('-c:v'))).toContain('-threads')
  })

  test('speed, a held frame and a dissolve place clips on the timeline as the edit protocol does', () => {
    const placed = placeClips([{ path: 'a', trimStartMs: 0, trimEndMs: 2000, speed: 2 }, { path: 'b', trimEndMs: 3000, holdMs: 500, dissolveMs: 400 }, { path: 'c', trimEndMs: 1000, dissolveMs: 5000 }], [probe(), probe(), probe()])
    expect(placed).toEqual([
      { start: 0, span: 1000, end: 1000, dissolveMs: 0 },
      { start: 600, span: 3500, end: 4100, dissolveMs: 400 },
      // A dissolve is at most the shorter clip.
      { start: 3100, span: 1000, end: 4100, dissolveMs: 1000 },
    ])
    expect(atempoChain(0.25)).toEqual(['atempo=0.5', 'atempo=0.500000'])
    expect(atempoChain(3)).toEqual(['atempo=2', 'atempo=1.500000'])
    expect(atempoChain(1)).toEqual([])
  })

  test('the timeline graph crops, changes speed, holds, dissolves and moves the sound cut', () => {
    const args = timelineArguments([{ path: 'a.mp4', trimEndMs: 2000, reframe: { zoom: 2, x: 0.25, y: 0.5 } }, { path: 'b.mp4', trimEndMs: 2000, speed: 0.5, audioShiftMs: -500 }, { path: 'c.mp4', trimEndMs: 2000, holdMs: 1000, dissolveMs: 500 }],
      [probe(), probe(), probe()], { width: 720, height: 1280 }, 'out.mp4')
    const graph = args[args.indexOf('-filter_complex') + 1]!
    expect(graph).toContain('crop=w=iw/2.000000:h=ih/2.000000:x=min(max(iw*0.250000-iw/4.000000\\,0)\\,iw-iw/2.000000)')
    expect(graph).toContain('setpts=PTS/0.5')
    expect(graph).toContain('atempo=0.5')
    expect(graph).toContain('tpad=stop_mode=clone:stop_duration=1.100')
    expect(graph).toContain('xfade=transition=fade:duration=0.500000:offset=5.500000')
    // The sound cut into clip 2 sits 500 ms before its picture cut at 2 s.
    expect(graph).toContain('[0:a:0]atrim=start=0.000:end=1.515')
    expect(graph).toContain('acrossfade=d=0.500')
  })

  test('a sound cut pulled early stops where the dissolve before it has finished', () => {
    // B dissolves in over 1400–2000 ms; C's sound, pulled 900 ms early, may start no earlier than 2001 ms.
    const args = timelineArguments([{ path: 'a.mp4', trimEndMs: 2000 }, { path: 'b.mp4', trimEndMs: 1000, dissolveMs: 600 }, { path: 'c.mp4', trimEndMs: 1000, audioShiftMs: -900 }],
      [probe(), probe(), probe()], { width: 720, height: 1280 }, 'out.mp4')
    const graph = args[args.indexOf('-filter_complex') + 1]!
    // C's sound begins 15 ms (half the crossfade) before the cut at 2001 ms, 414 ms ahead of its picture at 2400 ms: silence before its footage.
    expect(graph).toContain('[2:a:0]atrim=start=0.000:end=1.000,asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=414:all=1')
    expect(graph).toContain('apad,atrim=duration=0.616[a1]')
  })

  test('the parts join by copying the picture and encoding the sound once', () => {
    const args = joinArguments('parts.txt', 'out.mp4', 2)
    expect(args).toEqual(['-threads', '2', '-f', 'concat', '-safe', '0', '-i', 'parts.txt', '-map', '0:v:0', '-map', '0:a:0',
      '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', 'out.mp4'])
  })
})

describe.skipIf(!hasFfmpeg)('composition with ffmpeg', () => {
  let dir = ''
  const clip = (name: string, options: { size: string; seconds: number; audio: boolean }): string => {
    const path = join(dir, name)
    const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${options.size}:rate=24:duration=${options.seconds}`,
      ...(options.audio ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${options.seconds}`] : []),
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...(options.audio ? ['-c:a', 'aac', '-shortest'] : []), path])
    if (result.status !== 0) throw new Error(String(result.stderr))
    return path
  }
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'mina-compose-test-')) })
  afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

  test('clips of one encoding are joined by stream copy, in order', async () => {
    const a = clip('a.mp4', { size: '320x240', seconds: 1, audio: true }), b = clip('b.mp4', { size: '320x240', seconds: 2, audio: true })
    const output = join(dir, 'copy.mp4')
    const result = await composeClips([{ path: a }, { path: b }], output, { workDir: dir })
    expect(result.method).toBe('copy')
    const joined = await probeClip(output)
    expect(Math.abs(joined.durationMs - 3000)).toBeLessThan(300)
    expect(joined.audioCodec).toBe('aac')
  }, 60_000)

  test('mixed sizes, a silent clip and a trim are re-encoded into one playable video', async () => {
    const a = clip('c.mp4', { size: '320x240', seconds: 2, audio: true }), b = clip('d.mp4', { size: '240x320', seconds: 1, audio: false })
    const output = join(dir, 'encode.mp4')
    const stages: string[] = []
    const result = await composeClips([{ path: a, trimEndMs: 1000 }, { path: b }], output, { workDir: dir, onStage: stage => stages.push(stage) })
    expect(result.method).toBe('encode')
    expect(result.durationMs).toBe(2000)
    expect([result.width, result.height]).toEqual([320, 240])
    expect(stages).toEqual(['reading clips', 'encoding clip 1/2', 'encoding clip 2/2', 'joining encoded clips'])
    const joined = await probeClip(output)
    expect([joined.width, joined.height]).toEqual([320, 240])
    expect(joined.audioCodec).toBe('aac')
    expect(Math.abs(joined.durationMs - 2000)).toBeLessThan(300)
  }, 60_000)

  test('a reframed, slowed, held and dissolved timeline renders to its planned length', async () => {
    const a = clip('g.mp4', { size: '320x240', seconds: 2, audio: true }), b = clip('h.mp4', { size: '320x240', seconds: 2, audio: true })
    const output = join(dir, 'edits.mp4')
    const result = await composeClips([
      { path: a, trimEndMs: 2000, reframe: { zoom: 1.5, x: 0.3, y: 0.6 } },
      { path: b, trimEndMs: 1000, speed: 0.5, audioShiftMs: -300, holdMs: 400 },
      { path: a, trimStartMs: 500, trimEndMs: 1500, dissolveMs: 500, speed: 2 },
    ], output, { workDir: dir })
    // 2000 + (2000 + 400) + 500 - 500 (dissolve, at most the shorter clip)
    expect(result.durationMs).toBeGreaterThan(4300)
    expect(result.durationMs).toBeLessThan(4500)
    const joined = await probeClip(output)
    expect([joined.width, joined.height]).toEqual([320, 240])
    expect(joined.audioCodec).toBe('aac')
  }, 60_000)

  test('ffmpeg is stopped when it passes its memory budget', async () => {
    if (!existsSync('/proc/self/status')) return
    const a = clip('e.mp4', { size: '1280x720', seconds: 6, audio: true }), b = clip('f.mp4', { size: '720x1280', seconds: 6, audio: false })
    await expect(composeClips([{ path: a }, { path: b }], join(dir, 'limited.mp4'), { workDir: dir, maxRssBytes: 1024 * 1024 }))
      .rejects.toBeInstanceOf(ProcessMemoryLimitError)
  }, 60_000)
})
