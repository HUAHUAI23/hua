import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
test('对话与画布亮暗外观', async () => {
  await withApp(async ({ openCanvas, page, chat, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const settings = page.getByRole('dialog')
    await button('Settings').click()
    await settings.getByRole('button', { name: 'General', exact: true }).click()
    await settings.getByRole('button', { name: 'English', exact: true }).click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    await expect(settings.getByRole('button', { name: '通用', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
    await openCanvas()
    await chat('在画布上添加文本节点「黄昏街景」')
    await expect(page.locator('.react-flow__node').filter({ hasText: '黄昏街景' })).toBeVisible()
    await expect(page.getByText(/已在画布上添加文本节点/).first()).toBeVisible()
    const input = page.locator('[data-composer-input][contenteditable=true]')
    await input.fill('把街角的路灯也写进去')
    for (const mode of ['light', 'dark'] as const) {
      if (mode === 'dark') {
        await button('设置').click()
        await settings.getByRole('button', { name: '通用', exact: true }).click()
        await settings.getByRole('button', { name: '深色', exact: true }).click()
        await page.keyboard.press('Escape')
        await expect(settings).toHaveCount(0)
      }
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`split-${mode}.png`) })
      await button('放大画布').click()
      await expect(input).toBeVisible()
      await expect(input).toHaveText('把街角的路灯也写进去')
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`wide-${mode}.png`) })
      await button('展开对话').click()
    }
    await button('画布设置').click()
    await expect(settings.locator('[data-capability="image"]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(input).toHaveText('把街角的路灯也写进去')
  })
})
