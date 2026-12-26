import { expect, it } from 'bun:test'
import { downloadOutput, inspectOutput, InvalidOutput } from '../src/media/output.ts'
import { mp4, png } from './output-fixture.ts'

const url = 'https://outputs.example.test/a'
const signal = new AbortController().signal

it('uses the MP4 video presentation duration and rejects missing tracks and incomplete boxes', () => {
  for (const version of [0, 1]) {
    const file = mp4(4123, version)
    expect(inspectOutput(file, true)).toMatchObject({ milliseconds: 4123, mime: 'video/mp4' })
    expect(() => inspectOutput(file.subarray(0, -1), true)).toThrow(InvalidOutput)
    file.write('soun', file.indexOf('vide'))
    expect(() => inspectOutput(file, true)).toThrow(InvalidOutput)
  }
  expect(() => inspectOutput(mp4(0), true)).toThrow(InvalidOutput)
  expect(() => inspectOutput(png, true)).toThrow(InvalidOutput)
})

it('checks type, length and digest against the content, including inline images', async () => {
  const source = { transport: { request: async () => new Response(null) }, origins: new Set<string>(),
    maxBytes: png.length, timeoutMs: 1000 }
  const inline = 'data:image/png;base64,' + png.toString('base64')
  expect(await downloadOutput(source, { url: inline }, signal)).toEqual(png)
  for (const bad of [inline + '=', inline.replace('png', 'jpeg'), 'data:image/png;base64,!!']) {
    await expect(downloadOutput(source, { url: bad }, signal)).rejects.toBeInstanceOf(InvalidOutput)
  }
  expect(inspectOutput(png, false)).toMatchObject({ mime: 'image/png', bytes: png.length })
  for (const claim of [{ mimeType: 'image/jpeg' }, { bytes: 3 }, { sha256: '0'.repeat(64) }]) {
    expect(() => inspectOutput(png, false, claim)).toThrow(InvalidOutput)
  }
  expect(() => inspectOutput(png.subarray(0, -1), false)).toThrow(InvalidOutput)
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
