/** 从独立画布返回首页，核对视频封面和无素材时的画板。 */
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { captureThemes, dropVideo, useChinese } from './helpers/creation.ts'

test('画布首页并列显示新建、最近的视频和空画板', async () => {
  await withApp(async ({ page, openCanvas, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await useChinese(page)
    const home = page.getByRole('button', { name: '你的画布', exact: true })
    await openCanvas()
    await home.click()
    await page.getByRole('list').getByRole('button', { name: '新建画布' }).click()
    await expect(page.locator('.react-flow__pane')).toBeVisible()
    await dropVideo(page, 1)
    await home.click()
    const list = page.getByRole('list').filter({ hasText: '新建画布' })
    await expect(list.getByText('1 个节点')).toBeVisible()
    await expect(page.getByText('最近更新 · 2')).toBeVisible()
    const cards = list.getByRole('listitem')
    await expect(cards.first().getByRole('button', { name: '新建画布' })).toBeEnabled()
    const video = cards.nth(1)
    await expect(video).toContainText(/1 个节点 · 今天 [0-9]{2}:[0-9]{2}/u)
    await expect(video.locator('img')).toHaveJSProperty('complete', true)
    await expect.poll(() => video.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
    const cover = (await video.locator('img').boundingBox())!
    expect(cover.width / cover.height).toBeCloseTo(1.6, 2)
    await expect(cards.last().locator('svg[viewBox="0 0 320 200"]')).toBeVisible()
    await captureThemes(page, 'gallery')
    await page.getByRole('searchbox', { name: '搜索画布' }).fill('不存在的画布')
    await expect(page.getByText('没有找到匹配的画布')).toBeVisible()
    await expect(page.getByText('最近更新 · 0')).toHaveCount(0)
    await captureThemes(page, 'search')
    await page.getByRole('button', { name: '清除搜索' }).click()
    await expect(list.getByTitle(/未命名画布 2/u)).toHaveCount(1)
    for (const card of [cards.last(), video]) {
      await card.getByRole('button', { name: /更多/u }).click()
      for (const name of ['重命名', '创建副本', '删除']) await expect(page.getByRole('menuitem', { name })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toBeHidden()
    }
    await resizeWindow(1024, 700)
    await expect(list).toBeInViewport()
    expect(await list.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  }, { mediaImport: true, asyncProviders: {} })
})
