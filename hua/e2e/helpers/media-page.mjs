/**
 * Functions that Playwright sends to the page as source text. They are plain JavaScript because the packaged-app
 * acceptance runs under tsx, whose TypeScript transform wraps named inner functions in a `__name` helper that the page
 * does not have; tsx leaves `.mjs` sources unchanged.
 */

/** Drag a video element to the middle and play on from there; see `seekToMiddle` in `media.ts`. */
export async function playFromMiddle(element) {
  const video = element
  const until = (name, done) => new Promise((resolve, reject) => {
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
}

/** Assign each successive Electron download its own destination. */
export function routeDownloads({ session }, destinations) {
  function next() {
    const destination = destinations.shift()
    if (!destination) return
    session.defaultSession.once('will-download', (_event, item) => {
      item.setSavePath(destination)
      next()
    })
  }
  next()
}
