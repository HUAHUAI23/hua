import { expect, it } from 'bun:test'
import { matchesMime } from '../src/media/content-type.ts'

const samples: [string, string][] = [
  ['image/png', '\x89PNG\r\n\x1a\n'],
  ['image/jpeg', '\xff\xd8\xff\xe0'],
  ['image/gif', 'GIF89a'],
  ['image/webp', 'RIFF\0\0\0\0WEBPVP8 '],
  ['video/mp4', '\0\0\0\x18ftypisom'],
  ['video/webm', '\x1a\x45\xdf\xa3'],
  ['audio/wav', 'RIFF\0\0\0\0WAVEfmt '],
  ['audio/mpeg', '\xff\xfb\x90\0'],
  ['audio/ogg', 'OggS'],
]

it('recognizes each supported type and rejects every other declared type', () => {
  for (const [mime, header] of samples) {
    const bytes = Buffer.from(header, 'latin1')
    const accepted = samples.map(([other]) => other).filter(other => matchesMime(bytes, other))
    expect(accepted).toEqual([mime])
  }
})

it('accepts tagged MP3 and MP4 audio, but not still images in the same container, text or empty files', () => {
  expect(matchesMime(Buffer.from('ID3\x04'), 'audio/mpeg')).toBe(true)
  expect(matchesMime(Buffer.from('\0\0\0\x18ftypM4A '), 'audio/mp4')).toBe(true)
  expect(matchesMime(Buffer.from('\0\0\0\x18ftypavif'), 'video/mp4')).toBe(false)
  expect(matchesMime(Buffer.from('<svg/>'), 'image/svg+xml')).toBe(false)
  expect(matchesMime(Buffer.from('<svg/>'), 'toString')).toBe(false)
  for (const [mime] of samples) expect(matchesMime(new Uint8Array(), mime)).toBe(false)
})
