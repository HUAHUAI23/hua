/** 在独立的桌面数据目录中模拟保存失败和原图丢失。 */
import { expandSidebar } from './helpers/sidebar.ts'
import { readdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { MOCK_PNG_BASE64 } from './fixtures/three-shot-media.ts'

test('在空工作区新建资产，写入失败后保留表单，恢复丢失的图片后原地重试', async () => {
  await withApp(async ({ page, home, resizeWindow, openCanvas }) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const shot = async (name: string) => {
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(name + '.png') })
    }
    await resizeWindow(1440, 900)
    await button('Settings').click()
    await button('General').click()
    await button('English').click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    await page.keyboard.press('Escape')
    await button('资产').click()
    const board = page.getByTestId('hua-assets-board')
    await expect(button('上传')).toBeEnabled()
    await expect(page.getByTestId('hua-assets-empty')).toBeVisible()
    await shot('assets')
    await button('设置').click()
    await button('通用').click()
    await button('深色').click()
    await page.keyboard.press('Escape')
    await shot('assets-dark')
    await resizeWindow(1024, 700)
    await shot('assets-narrow')
    await button('设置').click()
    await button('通用').click()
    await button('浅色').click()
    await page.keyboard.press('Escape')
    await resizeWindow(1440, 900)
    await openCanvas()
    await button('角色与场景').click()
    await board.getByRole('button', { name: '手动新建', exact: true }).click()
    const name = page.getByPlaceholder(/输入清晰/u)
    await name.fill('山茶花')
    const db = new DatabaseSync(join(home, 'hua.db'))
    try {
      db.exec("CREATE TRIGGER no_space BEFORE INSERT ON story_assets BEGIN SELECT RAISE(ABORT, 'disk full'); END")
      await button('创建资产').click()
      await expect(page.getByRole('alert')).toHaveText(/检查磁盘剩余空间和写入权限后重试/u)
      await expect(name).toHaveValue('山茶花')
      await shot('disk')
      db.exec('DROP TRIGGER no_space')
    } finally {
      db.close()
    }
    await button('创建资产').click()
    await expect(page.getByTestId('hua-asset-detail-panel')).toContainText('山茶花')
    await expect(button('上传图片')).toBeEnabled()
    const chooser = page.waitForEvent('filechooser')
    await button('上传图片').click()
    await (await chooser).setFiles({
      name: 'scene.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
    })
    const image = page.getByRole('button', { name: /在媒体查看器中打开图片/u })
    await expect(image.locator('img')).toHaveJSProperty('complete', true)
    await expandSidebar(page)
    await button('自动化任务').click()
    await expect(board).toBeHidden()
    const media = join(home, 'media')
    const originals = (await readdir(media, { recursive: true })).filter(file => file.endsWith('.png'))
    expect(originals).toHaveLength(1)
    const original = join(media, originals[0]!)
    await rename(original, original + '.bak')
    await button('资产').click()
    await page.getByTestId(/^hua-library-story-/u).getByRole('button', { name: /山茶花/u }).click()
    await image.click()
    const viewer = page.getByTestId('hua-media-image-viewport')
    await expect(viewer.getByRole('alert')).toContainText('请恢复到原位置后重试')
    await shot('missing')
    await rename(original + '.bak', original)
    await viewer.getByRole('button', { name: '重试' }).click()
    await expect(viewer.locator('img')).toHaveAttribute('data-hidden', 'false')
  }, { mediaImport: true })
})
