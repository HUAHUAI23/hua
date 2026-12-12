import { imageSize } from 'image-size'
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny'

export interface MediaMetadata {
  width?: number
  height?: number
  durationSeconds?: number
}

/** Read headers only: no decoding, transcoding, native binaries, or temporary files. */
export async function readMediaMetadata(body: Uint8Array, kind: string): Promise<MediaMetadata> {
  try {
    if (kind === 'image') {
      const size = imageSize(body)
      const rotated = size.orientation !== undefined && size.orientation >= 5 && size.orientation <= 8
      return dimensions(rotated ? size.height : size.width, rotated ? size.width : size.height)
    }
    if (kind === 'video') {
      const input = new Input({ source: new BufferSource(body), formats: ALL_FORMATS })
      try {
        const track = await input.getPrimaryVideoTrack()
        if (!track) return {}
        const [width, height, duration] = await Promise.all([
          track.getDisplayWidth(), track.getDisplayHeight(), input.getDurationFromMetadata(undefined, { skipLiveWait: true }),
        ])
        const durationSeconds = duration ?? await input.computeDuration(undefined, { skipLiveWait: true })
        return {
          ...dimensions(width, height),
          ...(Number.isFinite(durationSeconds) && durationSeconds >= 0 ? { durationSeconds } : {}),
        }
      } finally {
        input.dispose()
      }
    }
  } catch {
    // Unsupported headers must not turn an otherwise valid upload into a failure.
    // The browser can still recover display dimensions when it loads the preview.
  }
  return {}
}

function dimensions(width: number, height: number): MediaMetadata {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) } : {}
}
