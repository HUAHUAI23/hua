/** Local media formats handled by the browser's native controls. */
const types = new Map([
  ['mp4', 'video/mp4'], ['webm', 'video/webm'], ['mov', 'video/quicktime'], ['m4v', 'video/mp4'],
  ['mp3', 'audio/mpeg'], ['wav', 'audio/wav'], ['m4a', 'audio/mp4'], ['aac', 'audio/aac'],
  ['ogg', 'audio/ogg'], ['flac', 'audio/flac'],
])

/** Same-origin endpoint for authenticated Session file reads. */
export const mediaPath = '/workspace-media'

/**
 * @param path - Decoded workspace file path.
 * @returns Native player content type for a supported suffix.
 */
export function mediaType(path: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/iu.exec(path)?.[1]
  return extension && types.get(extension.toLowerCase())
}
