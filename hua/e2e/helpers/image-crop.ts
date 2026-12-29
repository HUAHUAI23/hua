/** 两端共用的图片裁切与原图保留检查。 */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, type Page } from 'playwright/test'
import { captureThemes } from './creation.ts'

/** @returns 1280 × 720 非纯色图片，可核对实际选框大小和裁切结果。 */
export function cropFixture() {
  const root = process.env.HUA_FFMPEG_ROOT
  if (!root) throw new Error('Set HUA_FFMPEG_ROOT for image import')
  return execFileSync(join(root, 'bin/ffmpeg'), [
    '-v', 'error', '-f', 'lavfi', '-i', 'mandelbrot=size=1280x720:start_scale=2.2',
    '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', '-',
  ], { env: { ...process.env, LD_LIBRARY_PATH: join(root, 'lib') } })
}

/**
 * 从工具条打开裁切、取消，再从全屏查看器裁切未替换过的上传图片。
 * @param page - 已打开空白画布的中文窗口。
 */
export async function cropUpload(page: Page) {
  const buffer = cropFixture()
  await page.getByRole('button', { name: '新建节点' }).click()
  const chooser = page.waitForEvent('filechooser')
  await page.locator('[data-node-kind="local_upload"]').click()
  await (await chooser).setFiles({ name: '分形光影.png', mimeType: 'image/png', buffer })
  const nodes = page.locator('.react-flow__node-local_upload')
  await expect(nodes).toHaveCount(1)
  const source = nodes.filter({ hasText: '1280 × 720' })
  await source.hover()
  const original = await source.locator('article img').getAttribute('src')
  const toolbar = page.locator('[data-node-toolbar]')
  await toolbar.getByRole('button', { name: '裁切' }).click()
  const dialog = page.getByTestId('canvas-image-crop-dialog')
  const dimensions = dialog.getByTestId('crop-dimensions')
  await expect(dimensions).toHaveText('1280 × 720 px')
  expect(await page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([1440, 900])
  await expect(page.getByRole('dialog', { name: '裁切' })).toHaveCSS('width', '960px')
  await expect(dialog.locator('[data-crop-aspect]')).toHaveCount(7)
  await dialog.locator('[data-crop-aspect="1:1"]').click()
  await expect(dimensions).toHaveText('720 × 720 px')
  const box = dialog.getByTestId('crop-selection-box')
  const corner = await box.locator('[data-crop-handle="se"]').boundingBox()
  if (!corner) throw new Error('Missing crop handle')
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2)
  await page.mouse.down()
  await page.mouse.move(corner.x - 48, corner.y - 48, { steps: 5 })
  await page.mouse.up()
  await expect(dimensions).not.toHaveText('720 × 720 px')
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(nodes).toHaveCount(1)

  await source.hover()
  await toolbar.getByRole('button', { name: '全屏查看' }).click()
  await page.getByTestId('hua-media-crop').click()
  await expect(page.getByTestId('hua-media-viewer')).toBeHidden()
  await dialog.locator('[data-crop-aspect="4:3"]').click()
  await expect(dimensions).toHaveText('960 × 720 px')
  const before = await box.boundingBox()
  if (!before) throw new Error('Missing crop selection')
  await page.mouse.move(before.x + 50, before.y + 50)
  await page.mouse.down()
  await page.mouse.move(before.x + 80, before.y + 50, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await box.boundingBox())?.x).toBeGreaterThan(before.x)
  const moved = await box.boundingBox()
  if (!moved) throw new Error('Missing moved crop selection')
  await box.press('Shift+ArrowRight')
  await expect.poll(async () => (await box.boundingBox())?.x).toBeGreaterThan(moved.x)
  await captureThemes(page, 'crop', async () => {
    const styles = await box.evaluate(frame => {
      const lines = Array.from(frame.querySelectorAll(':scope > div')).flatMap(grid =>
        ['::before', '::after'].map(part => getComputedStyle(grid, part)))
      const handles = Array.from(frame.querySelectorAll('[data-crop-handle]'), handle => getComputedStyle(handle))
      const frameStyle = getComputedStyle(frame)
      return {
        mask: getComputedStyle(frame.previousElementSibling!).backgroundColor,
        colors: [frameStyle.borderTopColor, ...[...lines, ...handles].map(style => style.backgroundColor)],
        strokes: [frameStyle, ...lines, ...handles].map(style => style.boxShadow),
      }
    })
    expect(styles.mask).toMatch(/^rgba\(0, 0, 0, 0\.(48|5)\)$/)
    // 一道外框、四条三分线和八个拖动点。
    expect(styles.colors).toEqual(Array(13).fill('rgb(255, 255, 255)'))
    expect(styles.strokes).toEqual(Array(13).fill('rgb(0, 0, 0) 0px 0px 0px 1px'))
  })
  await dialog.getByTestId('crop-confirm-button').click()
  await expect(dialog).toBeHidden()
  await expect(nodes).toHaveCount(2)
  await expect(nodes.filter({ hasText: '960 × 720' })).toHaveCount(1)
  expect(await source.locator('article img').getAttribute('src')).toBe(original)
  await page.keyboard.press('ControlOrMeta+z')
  await expect(nodes).toHaveCount(1)
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(nodes).toHaveCount(2)
}
