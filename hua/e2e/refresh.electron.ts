/** Exercise the Hua navigation preset and the two palettes in the assembled desktop client. */
import { expect, test } from 'playwright/test'
import { startHuaMockLlmServer } from '../../apps/desktop/scripts/hua-mock-llm.ts'
import { withApp } from './fixtures.ts'

const reply = [
  '可以用三个镜头来表现清晨的海边。',
  '',
  '1. **远景**　薄雾中，第一缕晨光越过海平线。',
  '2. **中景**　渔船缓缓驶出港口，海鸥跟着船尾飞。',
  '3. **特写**　潮水退去，沙滩上留下一枚贝壳。',
].join('\n')

test('侧栏保留创作入口，亮暗主题下会话可收起并从图标栏打开账号', async () => {
  await withApp(async ({ page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const settings = page.getByRole('dialog')
    await button('Settings').click()
    await settings.getByRole('button', { name: 'General', exact: true }).click()
    await settings.getByRole('button', { name: 'English', exact: true }).click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    await page.keyboard.press('Escape')
    await button('新建会话').last().click()
    const input = page.locator('[data-composer-input][contenteditable="true"]')
    const prompt = '帮我写一组清晨海边的分镜，三个镜头就好。'
    await input.fill(prompt)
    await input.press('Enter')
    await expect(page.getByText(/薄雾中/).first()).toBeVisible()
    const row = page.locator('[data-row-key^="session:"]').first()
    const title = row.getByText(/可以用三个镜头/)
    const heading = page.getByText('最近会话', { exact: true })
    await expect(title).toBeVisible()
    await expect(heading).toBeVisible()
    await expect.poll(async () => {
      const [label, text] = await Promise.all([heading.boundingBox(), title.boundingBox()])
      return label && text ? Math.abs(text.x - label.x) : Infinity
    }).toBeLessThanOrEqual(1)
    for (const mode of ['light', 'dark'] as const) {
      const dark = mode === 'dark'
      if (dark) {
        await button('设置').click()
        await settings.getByRole('button', { name: '通用', exact: true }).click()
        await settings.getByRole('button', { name: '深色', exact: true }).click()
        await page.keyboard.press('Escape')
        await expect(settings).toHaveCount(0)
      }
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`conversation-${mode}.png`) })
      await expect(page.locator('body')).toHaveCSS('background-color', dark ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
      await expect(page.locator('[data-composer-card]')).toHaveCSS('border-radius', '16px')
      const bubble = page.locator('[data-message-bubble]')
      await expect(bubble).toHaveCount(1)
      await expect(bubble).toHaveText(prompt)
      await expect(bubble).toHaveCSS('background-color', dark ? 'rgb(59, 57, 51)' : 'rgb(238, 235, 227)')
    }
    await expect(page.locator('[data-sidebar-workspace-header]')).toContainText('最近会话')
    await expect(page.getByRole('navigation', { name: '全局面板' }).getByRole('button'))
      .toHaveText(['画布', '文字创作', '资产', '插件', '自动化任务'])
    await expect(page.locator('[data-side="sidebar"]')).toHaveCSS('left', '204px')
    await page.locator('[data-sidebar-toggle]').click()
    await expect(button('账号')).toHaveText('')
    await page.locator('[data-sidebar-toggle]').click()
    await expect(button('账号')).toHaveText('账号')
    await input.fill('未发送的草稿')
    await page.locator('[data-sidebar-toggle]').focus()
    await page.keyboard.press('ControlOrMeta+b')
    await expect(page.locator('[data-sidebar-rail]')).toBeVisible()
    await expect(button('账号')).toHaveText('')
    await button('账号').focus()
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('rail.png') })
    await button('账号').click()
    await expect(settings.getByRole('region', { name: 'Hua 账号' })).toBeVisible()
    await page.keyboard.press('Escape')
    await button('搜索会话').click()
    await expect(page.getByRole('textbox', { name: '搜索会话名称' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(input).toHaveText('未发送的草稿')
    await button('视图选项').click()
    await page.getByText('按工作区', { exact: true }).click()
    await expect(page.locator('[data-sidebar-workspace-header]')).toContainText('工作区')
    await button('视图选项').click()
    await page.getByText('单列表', { exact: true }).click()
    await expect(page.locator('[data-sidebar-workspace-header]')).toContainText('最近会话')
    await resizeWindow(1024, 768)
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('narrow.png') })
  }, { llm: options => startHuaMockLlmServer({ ...options, defaultReply: reply }) })
})

test('创作页、画布首页和账号在亮暗主题下保留主操作', async () => {
  await withApp(async ({ page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const panels = page.getByRole('navigation', { name: '全局面板' })
    const settings = page.getByRole('dialog')
    await button('Settings').click()
    await button('General').click()
    await button('English').click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    for (const mode of ['light', 'dark']) {
      const shot = async (name: string) => {
        await page.mouse.move(1, 1)
        await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`${name}-${mode}.png`) })
      }
      if (mode === 'dark') {
        await button('设置').click()
        await button('通用').click()
        await button('深色').click()
      }
      await expect(settings.getByRole('button', { name: '通用', exact: true })).toBeVisible()
      await shot('general')
      await button('助手').click()
      await expect(settings.getByRole('heading', { name: '会话偏好' })).toBeVisible()
      await shot('preferences')
      await page.keyboard.press('Escape')
      await button('账号').click()
      await expect(settings.getByRole('region', { name: 'Hua 账号' })).toBeVisible()
      await shot('account')
      await page.keyboard.press('Escape')
      await panels.getByRole('button', { name: '画布', exact: true }).click()
      await expect(button('新建画布')).toBeEnabled()
      await shot('home')
      await panels.getByRole('button', { name: '文字创作' }).click()
      await expect(page.getByTestId('playbooks-workspace')).toBeVisible()
      await expect(page.getByTestId('playbooks-loading-scopes')).toHaveCount(0)
      await shot('writing')
      await panels.getByRole('button', { name: '资产' }).click()
      await expect(page.getByTestId('hua-assets-board')).toBeVisible()
      await expect(page.getByTestId('hua-assets-loading')).toHaveCount(0)
      await shot('assets')
    }
  })
})
