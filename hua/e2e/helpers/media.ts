import { expect, type Locator } from 'playwright/test'

/**
 * Wait until an image loaded from a derivative address decodes at the expected width.
 * @param image - `<img>` element showing a stored media derivative.
 * @param variant - Value of the address's `v` query parameter.
 * @param width - Pixel width of the decoded derivative.
 */
export async function expectDecoded(image: Locator, variant: string, width: number): Promise<void> {
  await expect(image).toHaveAttribute('src', new RegExp(`^/hua/media/[^?]+\\?v=${variant}\\b`))
  await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(width)
}

/** What a player reported while it was dragged to the middle and resumed, in seconds. */
export interface SeekReport {
  readonly duration: number
  /** End of the seekable range before the first seek; 0 when the player offers no range. */
  readonly seekableEnd: number
  readonly position: number
  readonly resumedAt: number
}

/**
 * Drag a player to the middle of its video and play on from there. Chromium remembers the length of a media URL it has
 * loaded once, so pass the first player in the window that shows this media.
 * @param player - `<video>` element with a stored media source.
 * @returns Times reported by the player; rejects when an expected media event does not arrive.
 */
export function seekToMiddle(player: Locator): Promise<SeekReport> {
  return player.evaluate(async element => {
    const video = element as HTMLVideoElement
    const until = (name: string, done: () => boolean) => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error(`Stored video: no ${name} event`)) }, 30_000)
      const check = () => {
        if (!done()) return
        clearTimeout(timer)
        video.removeEventListener(name, check)
        resolve()
      }
      video.addEventListener(name, check)
      check()
    })
    await until('loadedmetadata', () => video.readyState >= HTMLMediaElement.HAVE_METADATA)
    const { duration, seekable } = video
    const seekableEnd = seekable.length > 0 ? seekable.end(seekable.length - 1) : 0
    video.muted = true
    video.currentTime = duration / 2
    await until('seeked', () => !video.seeking)
    const position = video.currentTime
    await video.play()
    await until('timeupdate', () => video.currentTime > position + 0.1)
    video.pause()
    return { duration, seekableEnd, position, resumedAt: video.currentTime }
  })
}
