/** 设置分区与返回路径在完整桌面应用中的验收。 */
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { openFirstSession } from './helpers/creation.ts'

test('macOS 设置导航在亮暗主题下延伸到窗口顶部，返回按钮避开系统按钮', async () => {
  await withApp(async ({ page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await page.evaluate(() => {
      document.documentElement.dataset.platform = 'darwin'
      delete document.documentElement.dataset.windowsTitlebar
    })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog')
    const button = (name: string) => settings.getByRole('button', { name, exact: true })
    await button('General').click()
    await button('English').click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    const nav = settings.getByRole('navigation')
    await expect(nav).toHaveCSS('width', '220px')
    const strip = settings.locator(':scope > [data-window-drag]')
    await expect(strip).toHaveCSS('height', '48px')
    await expect(strip).toHaveCSS('-webkit-app-region', 'drag')
    for (const [mode, label, fill] of [
      ['light', '浅色', 'rgb(243, 241, 236)'],
      ['dark', '深色', 'rgb(31, 30, 27)'],
    ] as const) {
      await button(label).click()
      await expect(nav).toHaveCSS('background-color', fill)
      await page.mouse.move(1, 1)
      await page.screenshot({ path: test.info().outputPath(`darwin-${mode}.png`), animations: 'disabled' })
      const colors = await page.evaluate(() => [16, 56].map(y => {
        const element = document.elementFromPoint(100, y)
        return element && getComputedStyle(element).backgroundColor
      }))
      expect.soft(colors).toEqual([fill, fill])
      expect(await button('返回').evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(48)
    }
    for (const group of ['助手', '助手模型', '生成服务', '账号']) {
      await button(group).click()
      await expect(strip).toHaveCSS('-webkit-app-region', 'drag')
      expect(await strip.boundingBox()).toMatchObject({ x: 0, y: 0, width: 1440, height: 48 })
    }
  })
})

test('设置按用途分组，切换主题和模型分类后返回原会话', async () => {
  await withApp(async ({ page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const settings = page.getByRole('dialog', { name: /^(Settings|设置)$/ })
    const button = (name: string) => settings.getByRole('button', { name, exact: true })
    const nav = settings.getByRole('navigation')
    const shot = async (name: string) => {
      await page.mouse.move(1, 1)
      await page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })
    }
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await button('General').click()
    await button('English').click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    await expect(nav.getByRole('heading')).toHaveText(['基础', '模型', '扩展'])
    await expect(settings).toHaveCSS('width', '1440px')
    await expect(settings).toHaveCSS('height', '900px')
    await shot('general')
    await button('助手').click()
    await expect(settings.getByRole('heading', { name: '会话偏好' })).toBeVisible()
    await shot('assistant')
    for (const mode of ['light', 'dark']) {
      if (mode === 'dark') {
        await button('通用').click()
        await button('深色').click()
      }
      await button('助手模型').click()
      await expect(settings.getByText(/^用于助手对话和写作。/u)).toBeVisible()
      await expect(settings.locator('[data-capability]')).toHaveCount(1)
      await expect(settings.locator('[data-capability="llm"]')).toBeVisible()
      await shot(`assistant-${mode}`)
      await button('生成服务').click()
      await expect(settings.getByRole('button', { name: '添加服务' })).toBeEnabled()
      await shot(`generation-${mode}`)
      await settings.getByText('hua 云端', { exact: true }).click()
      await expect(settings.locator('[data-capability]')).toHaveCount(2)
      await expect(settings.locator('[data-capability="image"]')).toBeVisible()
      await expect(settings.locator('[data-capability="video"]')).toBeVisible()
      await expect(settings.getByText(/登录后查看会员与额度/u).last()).toBeVisible()
    }
    await resizeWindow(1024, 720)
    await button('远程连接').click()
    await expect(settings.getByText(/当前版本未启用远程配对/u)).toBeVisible()
    await button('技能与 MCP').click()
    await expect(settings.getByRole('heading', { name: '技能与 MCP' })).toBeVisible()
    await shot('narrow')
    await button('返回').click()
    await expect(settings).toHaveCount(0)
    const { input: draft } = await openFirstSession(page)
    await draft.fill('保留这份草稿')
    await page.getByRole('button', { name: '设置', exact: true }).click()
    await button('用量').click()
    await button('返回').click()
    await expect(draft).toHaveText('保留这份草稿')
  })
})
