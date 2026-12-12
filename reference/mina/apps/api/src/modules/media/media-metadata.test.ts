import { describe, expect, test } from 'bun:test'
import { readMediaMetadata } from './media-metadata'
import { createMediaObjectTestScenario } from '../../test/scenarios/media-object-scenario'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l7sR9wAAAABJRU5ErkJggg==', 'base64')

test('image metadata survives storage and API serialization', async () => {
  const { service } = createMediaObjectTestScenario()
  const item = await service.createFromBuffer({ accountId: 'account', body: png, kind: 'image', mimeType: 'image/png',
    origin: 'user_upload', purpose: 'workflow_slot', retention: 'project_scoped' })
  expect(item).toMatchObject({ width: 1, height: 1 })
  expect(await service.getReadyMediaObject('account', item.id)).toMatchObject({ width: 1, height: 1 })
})

test('unreadable metadata and nonvisual files do not break uploads', async () => {
  expect(await readMediaMetadata(new Uint8Array([1, 2, 3]), 'image')).toEqual({})
  expect(await readMediaMetadata(new Uint8Array([1, 2, 3]), 'video')).toEqual({})
  expect(await readMediaMetadata(png, 'audio')).toEqual({})
})

describe.skipIf(!Bun.which('ffmpeg'))('video container metadata', () => {
  for (const [format, codec] of [['mp4', 'libx264'], ['webm', 'libvpx-vp9']] as const) {
    test(`${format} dimensions and duration are extracted without decoding`, async () => {
      const process = Bun.spawn(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=64x96:r=10:d=0.5',
        '-c:v', codec, ...(format === 'mp4' ? ['-movflags', 'frag_keyframe+empty_moov'] : []), '-f', format, 'pipe:1'],
      { stdout: 'pipe', stderr: 'pipe' })
      const body = new Uint8Array(await new Response(process.stdout).arrayBuffer())
      const stderr = await new Response(process.stderr).text()
      expect(await process.exited, stderr).toBe(0)
      const metadata = await readMediaMetadata(body, 'video')
      expect(metadata).toMatchObject({ width: 64, height: 96 })
      // Streaming containers may lack duration metadata; browser preview fills it in.
      if (metadata.durationSeconds !== undefined) expect(metadata.durationSeconds).toBeGreaterThan(0)
    })
  }
})
