/** Import, derive, compose and play a video in a running application whose Host loads `video-acceptance-plugin.mjs`. */

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadLargeShotMp4 } from '../../../hua/e2e/fixtures/three-shot-media.ts'
import { seekToMiddle } from '../../../hua/e2e/helpers/media.ts'

const PLUGIN = fileURLToPath(new URL('../../../hua/e2e/video-acceptance-plugin.mjs', import.meta.url))
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Profile patch entry that mounts the acceptance plugin. */
export const VIDEO_ACCEPTANCE_PATCH = `- insert:
    - id: hua-video-acceptance
      name: ${JSON.stringify(PLUGIN)}
`

/**
 * Drag a player to the middle of its video and play on from there.
 * @param {any} player Playwright locator of the first player in the window that shows this media.
 * @param {string} name Video name for the failure report.
 */
async function requireSeekable(player, name) {
  const report = await seekToMiddle(player)
  if (Math.abs(report.seekableEnd - report.duration) > 0.1 || Math.abs(report.position - report.duration / 2) > 0.1) {
    throw new Error(`desktop acceptance: the ${name} cannot be dragged to its middle (${JSON.stringify(report)})`)
  }
}

/** Drop the sample on the canvas and return its media ID once the renderer decodes and seeks the stored original. */
async function importSample(page) {
  const pane = page.locator('.react-flow__pane')
  const bounds = await pane.boundingBox()
  if (bounds === null) throw new Error('desktop acceptance: canvas surface unavailable')
  await pane.evaluate((element, { base64, clientX, clientY }) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], 'shot.mp4', { type: 'video/mp4' }))
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX, clientY }))
  }, {
    base64: (await loadLargeShotMp4()).toString('base64'),
    clientX: Math.round(bounds.x + bounds.width / 2), clientY: Math.round(bounds.y + bounds.height * 0.4),
  })
  const video = page.locator('.react-flow__node-local_upload video')
  await video.waitFor({ state: 'visible', timeout: 60_000 })
  await page.waitForFunction(() => {
    const element = document.querySelector('.react-flow__node-local_upload video')
    return element instanceof HTMLVideoElement && element.videoWidth === 128
  }, undefined, { timeout: 30_000 })
  const id = /\/hua\/media\/([^/?#]+)/u.exec(await video.evaluate(element => element.currentSrc))?.[1]
  if (id === undefined) throw new Error('desktop acceptance: imported video has no stored media URL')
  await requireSeekable(video, 'imported video')
  return decodeURIComponent(id)
}

/** Load a still through the media address the canvas uses, require the sample's dimensions and keep the PNG as evidence. */
async function saveStill(page, mediaId, variant, directory, name) {
  const base64 = await page.evaluate(async url => {
    const response = await fetch(url)
    const type = response.headers.get('content-type') ?? 'unknown'
    const status = `Still request returned HTTP ${String(response.status)} (${type})`
    const blob = await response.blob()
    if (!response.ok || !type.startsWith('image/')) {
      const code = (await blob.text()).match(/\bHUA_MEDIA_[A-Z_]+\b/u)?.[0]
      throw new Error(`${status}: ${code ?? 'no media error code'}`)
    }
    const image = new Image()
    const src = URL.createObjectURL(blob)
    try {
      image.src = src
      await image.decode()
    } catch (error) {
      throw new Error(`${status}: ${String(error)}`, { cause: error })
    } finally {
      URL.revokeObjectURL(src)
    }
    if (image.naturalWidth !== 128) throw new Error(`${status}: unexpected width ${String(image.naturalWidth)}`)
    const reader = new FileReader()
    const loaded = new Promise((resolve, reject) => {
      reader.addEventListener('load', resolve, { once: true })
      reader.addEventListener('error', () => { reject(reader.error) }, { once: true })
    })
    reader.readAsDataURL(blob)
    await loaded
    return String(reader.result).split(',')[1]
  }, `/hua/media/${encodeURIComponent(mediaId)}?v=${variant}`)
  const bytes = Buffer.from(base64, 'base64')
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.readUInt32BE(16) !== 128 || bytes.readUInt32BE(20) !== 72) {
    throw new Error(`desktop acceptance: ${name} is not a 128x72 PNG`)
  }
  await writeFile(join(directory, `${name}.png`), bytes)
}

/** Drag the composed file to its middle in a player that is the first to load it. */
async function seekComposition(page, mediaId) {
  await page.evaluate(id => {
    const video = document.createElement('video')
    video.id = 'hua-acceptance-composition'
    video.preload = 'metadata'
    video.src = `/hua/media/${encodeURIComponent(id)}`
    document.body.append(video)
  }, mediaId)
  const player = page.locator('#hua-acceptance-composition')
  await requireSeekable(player, 'composed video')
  await player.evaluate(video => { video.remove() })
}

/**
 * Play the composed file and compare two frames presented on the way: one while the caption shows and one after it,
 * where the source picture is the same.
 */
async function playComposition(page, mediaId) {
  return page.evaluate(async id => {
    const video = document.createElement('video')
    video.muted = true
    video.preload = 'auto'
    video.style.cssText = 'position:fixed;inset:0;width:480px;z-index:2147483647'
    document.body.append(video)
    const event = (name, action) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { reject(new Error(`Composed video: no ${name} event`)) }, 30_000)
      video.addEventListener(name, () => { clearTimeout(timer); resolve(undefined) }, { once: true })
      video.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error(`Composed video cannot be decoded: ${video.error?.message ?? 'unknown error'}`))
      }, { once: true })
      action()
    })
    await event('canplaythrough', () => { video.src = `/hua/media/${encodeURIComponent(id)}` })
    const { videoWidth: width, videoHeight: height, duration } = video
    const capture = () => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d', { willReadFrequently: true })
      context.drawImage(video, 0, 0)
      return { pixels: context.getImageData(0, 0, width, height).data, png: canvas.toDataURL('image/png') }
    }
    let captioned
    let plain
    const presented = (_now, { mediaTime }) => {
      if (mediaTime >= 0.2 && mediaTime <= 0.8) captioned ??= capture()
      if (mediaTime >= 1.1 && mediaTime <= 1.6) plain ??= capture()
      video.requestVideoFrameCallback(presented)
    }
    video.requestVideoFrameCallback(presented)
    await event('ended', () => { void video.play() })
    video.remove()
    if (captioned === undefined || plain === undefined) throw new Error('Composed video: playback skipped the compared frames')

    const third = Math.floor(height / 3)
    const changed = { upper: 0, lower: 0 }
    for (let y = 0; y < height; y++) {
      if (y >= third && y < 2 * third) continue
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4
        const difference = [0, 1, 2].reduce((sum, channel) =>
          sum + Math.abs(captioned.pixels[offset + channel] - plain.pixels[offset + channel]), 0)
        if (difference > 180) changed[y < third ? 'upper' : 'lower']++
      }
    }
    return { width, height, duration, changed, captionedFrame: captioned.png, plainFrame: plain.png }
  }, mediaId)
}

/**
 * Verify video import with a cover and a tail frame, and a captioned composition, all through the media addresses the
 * interface uses. The window must be able to drag both videos.
 * @param {any} page Playwright page showing an open canvas.
 * @param {string} home HUA_HOME of the running application.
 * @param {string} directory Existing directory receiving the cover, tail frame, and composition frames with and without the caption.
 * @returns {Promise<{ ffmpeg: string, version: string }>} FFmpeg program and version the Host used.
 */
export async function verifyVideoWorkspace(page, home, directory) {
  const mediaId = await importSample(page)
  await saveStill(page, mediaId, 'poster', directory, 'video-cover')
  await saveStill(page, mediaId, 'tail_frame', directory, 'video-tail-frame')
  const { port, token } = JSON.parse(await readFile(join(home, 'video-acceptance.json'), 'utf8'))
  const response = await fetch(`http://127.0.0.1:${String(port)}/`, {
    method: 'POST', headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ mediaId, caption: '中文字幕验收' }), signal: AbortSignal.timeout(180_000),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`desktop acceptance: composition failed\n${text}`)
  const result = JSON.parse(text)

  await seekComposition(page, result.outputMediaId)
  const played = await playComposition(page, result.outputMediaId)
  await writeFile(join(directory, 'video-captioned-frame.png'), Buffer.from(played.captionedFrame.split(',')[1], 'base64'))
  await writeFile(join(directory, 'video-plain-frame.png'), Buffer.from(played.plainFrame.split(',')[1], 'base64'))
  const { width, height, duration, changed } = played
  if (width !== 1920 || height !== 1080 || Math.abs(duration * 1000 - result.durationMs) > 100) {
    throw new Error(`desktop acceptance: unexpected composition ${String(width)}x${String(height)}, ${String(duration)} s`)
  }
  // Six 1080p glyphs cover thousands of pixels. The upper third holds identical content in both frames.
  if (changed.lower < 2000 || changed.upper > changed.lower / 10) {
    throw new Error(`desktop acceptance: Chinese caption not visible in the composition (${JSON.stringify(changed)})`)
  }
  return { ffmpeg: result.ffmpeg, version: result.version }
}
