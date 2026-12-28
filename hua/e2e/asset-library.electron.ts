/** The library uses local media files without creating a story or a canvas. */
import { join } from 'node:path'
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
    const details = app.page.getByRole('dialog', { name: 'Asset details' })
    await expect(details.getByRole('img')).toHaveJSProperty('naturalWidth', 1)
    await expect(details).toContainText('Not recorded')
    await details.getByRole('button', { name: 'Save as…' }).click()
    await expect.poll(() => readFile(join(app.home, 'download.png'), 'base64').catch(() => '')).toBe(MOCK_PNG_BASE64.scene)
    await app.page.keyboard.press('Escape')
    await app.page.getByRole('button', { name: 'Harbor.mp4', exact: true }).click()
    await expect(details.locator('video')).toHaveJSProperty('videoWidth', 128)
    await app.page.keyboard.press('Escape')
    await app.page.getByRole('button', { name: 'Voice.wav', exact: true }).click()
    await expect(details.locator('audio')).toHaveAttribute('controls', '')
  }, { mediaImport: true })
})

test('批量添加后查看使用位置、引用到草稿，从库中删除仍保留画布原件', async () => {
  test.setTimeout(150_000)
  await withApp(async app => {
    await app.openCanvas()
    const { page } = app
    const open = () => page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Assets' }).click()
    const library = page.getByTestId('hua-library')
    const details = page.getByRole('dialog', { name: 'Asset details' })
    const original = () => library.getByRole('button', { name: 'River.png', exact: true }).click()
    const select = async () => {
      await library.getByRole('checkbox', { name: 'Select River.png' }).check()
      await library.getByRole('checkbox', { name: 'Select Forest.png' }).check()
    }
    const canvas = page.locator('[data-canvas-surface]')
    await open()
    const chooser = page.waitForEvent('filechooser')
    await library.getByRole('button', { name: 'Upload' }).click()
    await (await chooser).setFiles([
      { name: 'River.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') },
      { name: 'Forest.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.shot1, 'base64') },
    ])
    await select()
    await library.getByRole('button', { name: 'Save as…' }).click()
    for (const [file, content] of [['river.png', MOCK_PNG_BASE64.scene], ['forest.png', MOCK_PNG_BASE64.shot1]] as const) {
      await expect.poll(() => readFile(join(app.home, file), 'base64').catch(() => '')).toBe(content)
    }
    await library.getByRole('button', { name: 'Add to current canvas' }).click()
    await expect(canvas).toContainText('River.png')
    await expect(canvas).toContainText('Forest.png')
    await open()
    await original()
    await details.getByRole('button', { name: 'View on canvas' }).click()
    await expect(canvas).toBeVisible()
    const draft = page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]')
    await draft.fill('Keep this line')
    await open()
    await original()
    await details.getByRole('button', { name: 'Reference in chat' }).click()
    await expect(draft).toContainText('Keep this line')
    await expect(draft).toContainText('River.png')
    await open()
    await select()
    await library.getByRole('button', { name: 'Delete' }).click()
    const confirmation = page.getByRole('dialog', { name: 'Delete 2 from assets?' })
    await expect(confirmation).toContainText('Untitled canvas')
    await confirmation.getByRole('button', { name: 'Cancel' }).click()
    await expect(library.getByRole('listitem')).toHaveCount(2)
    await library.getByRole('button', { name: 'Delete' }).click()
    await confirmation.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(library.getByTestId('hua-assets-empty')).toBeVisible()
    await app.restart()
    await app.reopenCanvas()
    await expect(app.page.locator('[data-canvas-surface]')).toContainText('River.png')
    await app.page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Assets' }).click()
    await expect(app.page.getByTestId('hua-assets-empty')).toBeVisible()
  }, { mediaImport: true, downloadFiles: ['river.png', 'forest.png'] })
})
