import { expect, it } from 'bun:test'
import { downloadOutput, inspectOutput, InvalidOutput, videoMilliseconds } from '../src/media/output.ts'
import { mp4, playable, png } from './output-fixture.ts'

const url = 'https://outputs.example.test/a'
const signal = new AbortController().signal

it('uses the MP4 video presentation duration and rejects missing tracks and incomplete boxes', () => {
  for (const version of [0, 1]) {
    const file = mp4(4123, version)
    expect(videoMilliseconds(file)).toBe(4123)
    expect(() => videoMilliseconds(file.subarray(0, -1))).toThrow(InvalidOutput)
    file.write('soun', file.indexOf('vide'))
    expect(() => videoMilliseconds(file)).toThrow(InvalidOutput)
  }
  expect(() => videoMilliseconds(mp4(0))).toThrow(InvalidOutput)
  expect(() => videoMilliseconds(png)).toThrow(InvalidOutput)
})

it('requires a decodable video stream even when the track has a duration', async () => {
  await expect(inspectOutput(playable, true, signal, 2000)).resolves.toMatchObject({ milliseconds: 4123, mime: 'video/mp4' })
  await expect(inspectOutput(mp4(4123), true, signal, 2000)).rejects.toBeInstanceOf(InvalidOutput)
})

it('rejects a corrupt final packet even when the first frames decode', async () => {
  const damaged = Buffer.from(playable)
  // The last H.264 packet in blue.mp4 occupies the final 12 bytes.
  damaged.fill(0, damaged.length - 12)
  await expect(inspectOutput(damaged, true, signal, 2000)).rejects.toBeInstanceOf(InvalidOutput)
})

it('checks type, length and digest against the content, including inline images', async () => {
  const source = { transport: { request: async () => new Response(null) }, origins: new Set<string>(),
    maxBytes: png.length, timeoutMs: 1000 }
  const inline = 'data:image/png;base64,' + png.toString('base64')
  expect(await downloadOutput(source, { url: inline }, signal)).toEqual(png)
  for (const bad of [inline + '=', inline.replace('png', 'jpeg'), 'data:image/png;base64,!!']) {
    await expect(downloadOutput(source, { url: bad }, signal)).rejects.toBeInstanceOf(InvalidOutput)
  }
  expect(await inspectOutput(png, false, signal, 2000)).toMatchObject({ mime: 'image/png', bytes: png.length })
  for (const claim of [{ mimeType: 'image/jpeg' }, { bytes: 3 }, { sha256: '0'.repeat(64) }]) {
    await expect(inspectOutput(png, false, signal, 2000, claim)).rejects.toBeInstanceOf(InvalidOutput)
  }
  await expect(inspectOutput(png.subarray(0, -1), false, signal, 2000)).rejects.toBeInstanceOf(InvalidOutput)
})

it('bounds streamed bytes and restricts output requests to configured HTTPS origins without redirects', async () => {
  let calls = 0
  const source = {
    transport: { request: async (_url: RequestInfo | URL, init?: RequestInit) => {
      calls++
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'manual' })
      return new Response(new ReadableStream({
        start(c) {
          c.enqueue(png)
          c.enqueue(png)
          c.close()
        },
      }))
    } },
    origins: new Set([new URL(url).origin]), maxBytes: png.length, timeoutMs: 1000,
  }
  for (const target of ['https://elsewhere.test/a', url.replace('https', 'http'), url.replace('//', '//user@'), url]) {
    await expect(downloadOutput(source, { url: target }, signal)).rejects.toBeInstanceOf(InvalidOutput)
  }
  expect(calls).toBe(1)
})
