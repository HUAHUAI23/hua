import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { measureAudio } from '../media-viewing/media-processing'
import { composeClips } from './compose-engine'

test('an independent audio region spans a picture cut and respects delay, gain and fade', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'room-audio-'))
  try {
    const path = join(workDir, 'source.mp4'),
      tone = join(workDir, 'test.wav'),
      out = join(workDir, 'out.mp4')
    const ff = (...args: string[]) => execFileSync('ffmpeg', ['-loglevel', 'error', ...args])
    ff('-f', 'lavfi', '-i', 'color=black:s=160x90:r=30:d=1', path)
    ff('-f', 'lavfi', '-i', 'sine=frequency=400:sample_rate=48000:duration=2', tone)
    const signal = await measureAudio(tone)
    expect(signal.durationMs).toBe(2000)
    expect(signal.peakDb!).toBeCloseTo(-18.06, 1)
    expect(signal.waveform.length).toBeGreaterThan(500)
    expect(signal.silence).toEqual([])
    const layer = {
      id: 'a',
      trackId: '1',
      mediaObjectId: 'tone',
      path: tone,
      startMs: 500,
      sourceInMs: 300,
      sourceOutMs: 1500,
      gainDb: -6,
      fadeInMs: 100,
      fadeOutMs: 300,
      mute: false,
    }
    await composeClips([{ path }, { path }], out, { workDir, layers: [layer, { ...layer, id: 'muted', startMs: 0, mute: true }] })
    const measurement = await measureAudio(out)
    expect(measurement.silence[0]?.startMs).toBe(0)
    expect(measurement.silence[0]!.endMs).toBeGreaterThan(480)
    const samples = ff('-i', out, '-ac', '1', '-ar', '48000', '-f', 's16le', '-')
    const peak = (ms: number) => {
      let value = 0
      for (let i = ms * 48; i < (ms + 50) * 48; i++) value = Math.max(value, Math.abs(samples.readInt16LE(i * 2)))
      return value
    }
    expect(peak(200)).toBeLessThan(10)
    expect(peak(950)).toBeGreaterThan(900)
    expect(peak(1050)).toBeLessThan(2600)
    expect(peak(1050)).toBeGreaterThan(900)
    expect(peak(1620)).toBeLessThan(peak(1050) / 2)
    expect(peak(1800)).toBeLessThan(10)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}, 20000)

test('a ten minute cut with 121 clips crosses render boundaries with dissolves and a continuous layer', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'room-long-'))
  try {
    const path = join(workDir, 'source.mp4'),
      tone = join(workDir, 'test.wav'),
      output = join(workDir, 'out.mp4')
    const ff = (...args: string[]) => execFileSync('ffmpeg', ['-loglevel', 'error', ...args])
    ff('-f', 'lavfi', '-i', 'color=blue:s=64x48:r=30:d=5', path)
    ff('-f', 'lavfi', '-i', 'sine=frequency=400:sample_rate=48000:duration=3', tone)
    const clips = Array.from({ length: 121 }, (_, i) => ({ path, dissolveMs: i && i % 32 === 0 ? 1000 : i === 120 ? 2000 : 0 }))
    const signal = await measureAudio(tone)
    expect(signal.durationMs).toBe(3000)
    expect(signal.peakDb!).toBeCloseTo(-18.06, 1)
    expect(signal.waveform.length).toBeGreaterThan(500)
    expect(signal.silence).toEqual([])
    const layer = {
      id: 'a',
      trackId: '1',
      mediaObjectId: 'tone',
      path: tone,
      startMs: 158000,
      sourceInMs: 0,
      sourceOutMs: 3000,
      gainDb: -3,
      fadeInMs: 0,
      fadeOutMs: 0,
      mute: false,
    }
    const result = await composeClips(clips, output, { workDir, advanced: true, layers: [layer] })
    expect(Math.abs(result.durationMs - 600000)).toBeLessThan(34)
    const samples = ff('-ss', '159', '-t', '0.25', '-i', output, '-ac', '1', '-ar', '8000', '-f', 's16le', '-')
    expect(samples.some((byte) => byte > 10)).toBe(true)
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}, 120000)
