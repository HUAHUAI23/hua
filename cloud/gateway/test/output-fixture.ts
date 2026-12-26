import { readFileSync } from 'node:fs'

export const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64',
)

// ffmpeg -f lavfi -i color=c=blue:s=32x32:r=4000/4123 -frames:v 4 -c:v libx264 -threads 1 -movflags +faststart -movie_timescale 1000 blue.mp4
export const playable = readFileSync(new URL('./blue.mp4', import.meta.url))

/** Preserve the container, including the payload length, and corrupt only the encoded data. */
export function damaged(source: Buffer, type: 'IDAT' | 'mdat') {
  const file = Buffer.from(source)
  const offset = file.indexOf(type)
  const length = file.readUInt32BE(offset - 4) - (type === 'mdat' ? 8 : 0)
  return file.fill(0, offset + 4, offset + 4 + length)
}

function box(name: string, ...parts: (string | Buffer)[]) {
  const bytes = Buffer.concat([Buffer.alloc(4), Buffer.from(name), ...parts.map(part => Buffer.from(part))])
  bytes.writeUInt32BE(bytes.length)
  return bytes
}

/** Minimal MP4 metadata. The audio track is intentionally first and longer than the video. */
export function mp4(milliseconds: number, version = 0) {
  const movie = Buffer.alloc(108)
  movie[0] = version
  movie.writeUInt32BE(1000, version ? 20 : 12)
  const track = (kind: string, duration: number) => {
    const header = Buffer.alloc(96)
    header[0] = version
    if (version) header.writeBigUInt64BE(BigInt(duration), 28)
    else header.writeUInt32BE(duration, 20)
    return box('trak', box('tkhd', header), box('mdia', box('hdlr', Buffer.alloc(8), kind)))
  }
  return Buffer.concat([
    box('ftyp', 'isom'), box('mdat', 'sample'),
    box('moov', box('mvhd', movie), track('soun', milliseconds + 10), track('vide', milliseconds)),
  ])
}
