import { expect, test } from '@playwright/test'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'

test('opening focuses the viewer without a tooltip, and one Escape closes it with a tooltip open', async ({ page }) => {
  await page.goto('/src/test-harnesses/media-viewer/index.html')
  await page.getByRole('button', { name: 'Landscape image' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeFocused()
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: 'Landscape image' }).click()
  await dialog.getByRole('button', { name: 'Close media viewer', exact: true }).hover()
  await expect(page.getByRole('tooltip')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('image preview zooms, pans, accepts custom zoom, and resets on reopen', async ({ page }) => {
  await page.goto('/src/test-harnesses/media-viewer/index.html')
  await page.getByRole('button', { name: 'Landscape image' }).click()
  const dialog = page.getByRole('dialog')
  const image = dialog.getByRole('img')
  const zoom = dialog.getByRole('textbox', { name: 'Zoom', exact: true })
  await expect(zoom).toHaveValue('100')
  await expect(dialog.getByRole('button', { name: 'Zoom out', exact: true })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect(zoom).toHaveValue('125')
  await zoom.fill('200')
  await zoom.press('Enter')
  await expect(image).toHaveCSS('transform', 'matrix(2, 0, 0, 2, 0, 0)')
  const box = (await image.locator('..').boundingBox())!
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.move(center.x, center.y)
  await page.mouse.down()
  await page.mouse.move(center.x + 120, center.y + 80, { steps: 6 })
  await page.mouse.up()
  await expect(image).toHaveCSS('transform', 'matrix(2, 0, 0, 2, 120, 80)')
  await page.mouse.wheel(0, -100)
  await expect(zoom).toHaveValue('244')
  await dialog.getByRole('button', { name: 'Fit image to window', exact: true }).click()
  await expect(image).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)')
  await page.mouse.dblclick(center.x, center.y)
  await expect(zoom).toHaveValue('200')
  await zoom.fill('9999')
  await zoom.press('Enter')
  await expect(zoom).toHaveValue('800')
  await expect(dialog.getByRole('button', { name: 'Zoom in', exact: true })).toBeDisabled()
  await zoom.fill('invalid')
  await zoom.press('Enter')
  await expect(zoom).toHaveValue('800')
  await zoom.fill('300')
  await zoom.press('Escape')
  await expect(zoom).toHaveValue('800')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: 'Portrait image' }).click()
  await expect(zoom).toHaveValue('100')
})

for (const viewport of [{ width: 1500, height: 1000 }, { width: 375, height: 667 }]) {
  test(`fullscreen layout and controls fit ${viewport.width}px with project styling`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport)
    await page.goto('/src/test-harnesses/media-viewer/index.html?zh')
    await page.getByRole('button', { name: 'Portrait image' }).click()
    const dialog = page.getByRole('dialog')
    await expect(page.getByRole('button', { name: '放大', exact: true })).toBeEnabled()
    const box = (await dialog.boundingBox())!
    expect(box).toEqual({ x: 0, y: 0, ...viewport })
    const fit = page.getByRole('button', { name: '适应窗口', exact: true })
    const fitBox = (await fit.boundingBox())!
    expect(fitBox.x).toBeGreaterThanOrEqual(0)
    expect(fitBox.x + fitBox.width).toBeLessThanOrEqual(viewport.width)
    expect(fitBox.y + fitBox.height).toBeLessThanOrEqual(viewport.height)
    const styles = await fit.evaluate(element => {
      const style = getComputedStyle(element)
      const icon = getComputedStyle(element.querySelector('svg')!)
      return { height: style.height, radius: style.borderRadius, font: style.fontSize, icon: icon.width, stroke: icon.strokeWidth, component: element.getAttribute('data-slot') }
    })
    expect(styles).toEqual({ height: '32px', radius: '6px', font: '14px', icon: '16px', stroke: '1.75px', component: 'button' })
    await page.getByRole('button', { name: '放大', exact: true }).click()
    await fit.click()
    await expect(page.getByRole('textbox', { name: '缩放比例' })).toHaveValue('100')
    await page.screenshot({ path: testInfo.outputPath('fullscreen-preview.png') })
  })
}

test('video keeps playback and seeking available through shared controls', async ({ page }) => {
  const bytes = await readFile(resolve('tests/fixtures/media-preview.webm'))
  await page.route('**/test-media.webm', route => {
    const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range ?? '')
    const start = Number(range?.[1] ?? 0)
    const end = range?.[2] ? Number(range[2]) : bytes.length - 1
    return route.fulfill({
      status: range ? 206 : 200,
      contentType: 'video/webm',
      body: bytes.subarray(start, end + 1),
      headers: { 'accept-ranges': 'bytes', ...(range ? { 'content-range': `bytes ${start}-${end}/${bytes.length}` } : {}) },
    })
  })
  await page.goto('/src/test-harnesses/media-viewer/index.html')
  await page.getByRole('button', { name: 'Video', exact: true }).click()
  const video = page.locator('video')
  await expect.poll(() => video.evaluate(element => element.duration)).toBeGreaterThan(0)
  await video.evaluate(element => element.pause())
  await page.getByRole('button', { name: 'Play video', exact: true }).click()
  await expect.poll(() => video.evaluate(element => element.paused)).toBe(false)
  await video.evaluate(element => element.pause())
  const progress = page.getByRole('slider')
  await progress.focus()
  await progress.press('End')
  await expect.poll(() => video.evaluate(element => element.currentTime)).toBeGreaterThan(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
})
