/** The library uses local media files without creating a story or a canvas. */
import { readFile } from 'node:fs/promises'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { MOCK_PNG_BASE64, SAMPLE_SHOT_MP4_PATH } from './fixtures/three-shot-media.ts'

test('全局资产上传、搜索、按来源和类型筛选，重启后原件仍能预览', async () => {
  test.setTimeout(150_000)
  await withApp(async app => {
    const open = () => app.page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Assets', exact: true }).click()
    await app.resizeWindow(1024, 700)
    await open()
    const library = app.page.getByTestId('hua-library')
    const button = (name: string) => library.getByRole('button', { name, exact: true })
    await expect(app.page.getByTestId('hua-assets-empty')).toBeVisible()
    const chooser = app.page.waitForEvent('filechooser')
    await button('Upload').click()
    const file = { name: 'Harbor.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') }
    await (await chooser).setFiles([
      file, file,
      { name: 'Harbor.mp4', mimeType: 'video/mp4', buffer: await readFile(SAMPLE_SHOT_MP4_PATH) },
      { name: 'Voice.wav', mimeType: 'audio/wav', buffer: Buffer.from('UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==', 'base64') },
    ])
    await expect(library.getByRole('listitem')).toHaveCount(3)
    await expect(library.locator('audio')).toHaveCount(1)
    await library.getByRole('searchbox').fill('harbor')
    await expect(library.getByRole('listitem')).toHaveCount(2)
    await button('Videos').click()
    const video = library.getByTestId('hua-library-video')
    await expect(video).toContainText(/\d+:\d\d/u)
    await expect.poll(() => video.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await library.getByRole('button', { name: /^Source /u }).click()
    await app.page.getByRole('menuitem', { name: 'Generated' }).click()
    await expect(app.page.getByTestId('hua-assets-empty')).toBeVisible()
    await button('Clear filters').click()
    await expect(library.getByRole('listitem')).toHaveCount(3)
    await app.restart()
    await open()
    await app.page.getByRole('button', { name: 'Harbor.png', exact: true }).click()
    await expect(app.page.getByTestId('hua-media-image-viewport')).toBeVisible()
  }, { mediaImport: true })
})
