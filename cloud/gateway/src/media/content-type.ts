type Header = { readonly text: string; readonly bytes: Uint8Array }

/** Major brands of still images, which share the ISO container with MP4. */
const IMAGE_BRANDS = /^(avif|avis|heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/

function riff(format: string) {
  return ({ text }: Header) => text.startsWith('RIFF') && text.slice(8, 12) === format
}

function isMp4({ text }: Header) {
  return text.slice(4, 8) === 'ftyp' && !IMAGE_BRANDS.test(text.slice(8, 12))
}

const signatures = {
  'image/png': ({ text }) => text.startsWith('\x89PNG\r\n\x1a\n'),
  'image/jpeg': ({ text }) => text.startsWith('\xff\xd8\xff'),
  'image/gif': ({ text }) => /^GIF8[79]a/.test(text),
  'image/webp': riff('WEBP'),
  // MP4 audio and video differ only in their tracks, which the provider checks.
  'video/mp4': isMp4,
  'audio/mp4': isMp4,
  'video/webm': ({ text }) => text.startsWith('\x1a\x45\xdf\xa3'),
  'audio/wav': riff('WAVE'),
  'audio/mpeg': ({ text, bytes }) => text.startsWith('ID3') || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0),
  'audio/ogg': ({ text }) => text.startsWith('OggS'),
} satisfies Record<string, (header: Header) => boolean>

/** Media types the desktop media library produces and the gateway can recognize from content. */
export type InputMime = keyof typeof signatures

/**
 * Compare a declared media type with the leading bytes of the file.
 * @param bytes - File content.
 * @param mime - Declared type.
 * @returns False for a type outside {@link InputMime} or content of another type.
 */
export function matchesMime(bytes: Uint8Array, mime: string): boolean {
  if (!Object.hasOwn(signatures, mime)) return false
  const header = bytes.subarray(0, 16)
  return signatures[mime as InputMime]({ bytes: header, text: Buffer.from(header).toString('latin1') })
}

type Size = { readonly width: number; readonly height: number }

/** Start-of-frame markers carry the size. C4, C8 and CC share the range but hold other tables. */
function isFrame(marker: number) {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
}

function jpegSize(file: Buffer): Size | undefined {
  for (let at = 2; at + 9 <= file.length;) {
    if (file[at] !== 0xff) return undefined
    const marker = file.readUInt8(at + 1)
    // Any number of FF bytes may pad a marker.
    if (marker === 0xff) at += 1
    else if (isFrame(marker)) return { height: file.readUInt16BE(at + 5), width: file.readUInt16BE(at + 7) }
    // Image data starts here, so a frame header can no longer follow.
    else if (marker === 0xda) return undefined
    else at += 2 + file.readUInt16BE(at + 2)
  }
  return undefined
}

function webpSize(file: Buffer): Size | undefined {
  if (file.length < 30) return undefined
  switch (file.toString('latin1', 12, 16)) {
    case 'VP8X': return { width: file.readUIntLE(24, 3) + 1, height: file.readUIntLE(27, 3) + 1 }
    case 'VP8 ': return { width: file.readUInt16LE(26) & 0x3fff, height: file.readUInt16LE(28) & 0x3fff }
    case 'VP8L': {
      const packed = file.readUInt32LE(21)
      return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 }
    }
    default: return undefined
  }
}

/** Read the size from the header. The pixels are never decoded here. */
export function imageSize(file: Buffer, mime: string): Size | undefined {
  if (!matchesMime(file, mime)) return undefined
  switch (mime) {
    case 'image/png': return file.length < 24 ? undefined : { width: file.readUInt32BE(16), height: file.readUInt32BE(20) }
    case 'image/gif': return file.length < 10 ? undefined : { width: file.readUInt16LE(6), height: file.readUInt16LE(8) }
    case 'image/jpeg': return jpegSize(file)
    case 'image/webp': return webpSize(file)
    default: return undefined
  }
}
