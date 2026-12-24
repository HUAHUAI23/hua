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
