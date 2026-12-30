import { appendFile, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, type Locator, type Page } from 'playwright/test'
import { loadSampleShotMp4, SAMPLE_SHOT_METADATA } from '../fixtures/three-shot-media.ts'
import { playFromMiddle } from './media-page.mjs'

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

/**
 * @param player - Shared player inside a library card or soundtrack picker.
 * @param width - Constrained player width in CSS pixels.
 */
export async function checkNarrowAudio(player: Locator, width: number): Promise<void> {
  const previous = await player.evaluate((element, size) => {
    const before = element.style.cssText
    element.style.flex = 'none'
    element.style.width = size + 'px'
    return before
  }, width)
  try {
    const slider = player.getByRole('slider')
    const bars = player.locator('i')
    await expect.poll(() => bars.evaluateAll(items =>
      items.length > 1 && items.length < 96 && items.every(item => item.getBoundingClientRect().width >= 1))).toBe(true)
    await expect(slider).toHaveCSS('width', (width - 68) + 'px')
    await slider.click()
    await expect.poll(() => player.locator('audio').evaluate((audio: HTMLAudioElement) =>
      Math.abs(audio.currentTime / audio.duration - 0.5))).toBeLessThan(0.08)
    await expect(player.locator('[data-played=true]').first()).toBeVisible()
    await expect(player.locator('[data-played=false]').last()).toBeVisible()
    await player.getByRole('button').click()
    await expect.poll(() => player.locator('audio').evaluate((audio: HTMLAudioElement) =>
      audio.currentTime / audio.duration)).toBeGreaterThan(0.55)
    await player.getByRole('button').click()
  } finally {
    await player.evaluate((element, style) => { element.style.cssText = style }, previous)
  }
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
  return player.evaluate(playFromMiddle)
}

/**
 * 从全局资产上传大于 64 MiB 的视频，在首次预览时拖动并继续播放。
 * @param page - 使用英文界面的独立窗口。
 * @param home - 用例结束时清理的临时用户目录。
 * @returns 原件地址、上传字节数和尾部标记，供浏览器检查分段读取。
 */
export async function uploadAndSeekVideo(page: Page, home: string) {
  const name = 'Harbor.mp4'
  const path = join(home, name)
  const shot = await loadSampleShotMp4()
  // 用稀疏文件扩展 MP4 的 free 盒，避免在测试进程中复制整个上传体。
  const padding = 64 * 1024 * 1024
  const header = Buffer.alloc(8)
  header.writeUInt32BE(padding)
  header.write('free', 4)
  await writeFile(path, Buffer.concat([shot, header]))
  const size = shot.length + padding
  const marker = Buffer.from('end-of-harbor')
  await truncate(path, size - marker.length)
  await appendFile(path, marker)

  await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Assets', exact: true }).click()
  const library = page.getByTestId('hua-library')
  const chooser = page.waitForEvent('filechooser')
  await library.getByRole('button', { name: 'Upload', exact: true }).click()
  await (await chooser).setFiles(path)
  await expect(library.getByRole('listitem')).toHaveCount(1)
  await library.getByRole('button', { name, exact: true }).click()
  const video = page.getByRole('dialog', { name: 'Asset details' }).locator('video')
  await expect(video).toHaveJSProperty('videoWidth', SAMPLE_SHOT_METADATA.width)
  const report = await seekToMiddle(video)
  const duration = SAMPLE_SHOT_METADATA.durationSeconds
  expect(report).toMatchObject({ duration, seekableEnd: duration, position: duration / 2 })
  expect(report.resumedAt).toBeGreaterThan(report.position + 0.1)
  return { url: await video.evaluate((element: HTMLVideoElement) => element.currentSrc), size, marker }
}
