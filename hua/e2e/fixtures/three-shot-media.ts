import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Absolute path to the committed synthetic 2s H.264 MP4 clip used for tail-frame extraction tests. */
export const SAMPLE_SHOT_MP4_PATH = join(import.meta.dirname, 'sample-shot.mp4')

/** Expected container and stream properties for `sample-shot.mp4`. */
export const SAMPLE_SHOT_METADATA = {
  codec: 'h264',
  width: 128,
  height: 72,
  fps: 12,
  durationSeconds: 2,
  mimeType: 'video/mp4',
} as const

/** Distinct 1x1 RGB PNG fixtures so generated assets, shots, and tail frames have verifiable hashes. */
export const MOCK_PNG_BASE64 = {
  character: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4scMCAARkAdlGlfGWAAAAAElFTkSuQmCC',
  scene: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQ9aoCAAGZAPKVdczzAAAAAElFTkSuQmCC',
  shot1: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPwqVoBAAKEAW9mCaHbAAAAAElFTkSuQmCC',
  shot2: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGO4WW4GAAOzAYeKSFtNAAAAAElFTkSuQmCC',
  shot3: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPY4ZUEAAMiAWVKXIlAAAAAAElFTkSuQmCC',
  lastFrame: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOwW9EDAAKaAXPAtXzdAAAAAElFTkSuQmCC',
} as const

/** Named slot keys for deterministic mock PNG outputs. */
export type MockPngSlot = keyof typeof MOCK_PNG_BASE64

/** Read the synthetic MP4 sample from disk for offline video replay and tail-frame tests. */
export async function loadSampleShotMp4(shot: 1 | 2 = 1): Promise<Buffer> {
  return readFile(shot === 1 ? SAMPLE_SHOT_MP4_PATH : join(import.meta.dirname, 'sample-shot-2.mp4'))
}

/**
 * The first shot followed by a 4 MiB MP4 `free` box. Chromium reads the plain sample completely before it reports metadata,
 * which hides a missing response length; a file of ordinary size is seekable only when the media route's length arrives.
 */
export async function loadLargeShotMp4(): Promise<Buffer> {
  const padding = Buffer.alloc(4 * 1024 * 1024)
  padding.writeUInt32BE(padding.length, 0)
  padding.write('free', 4, 'latin1')
  return Buffer.concat([await loadSampleShotMp4(), padding])
}

/** Decode a named deterministic PNG fixture into raw bytes. */
export function getMockPngBuffer(slot: MockPngSlot): Buffer {
  return Buffer.from(MOCK_PNG_BASE64[slot], 'base64')
}
