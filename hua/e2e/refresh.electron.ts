/** Exercise the Hua navigation preset and the two palettes in the assembled desktop client. */
import { expandSidebar } from './helpers/sidebar.ts'
import { expect, test } from 'playwright/test'
import { startHuaMockLlmServer } from '../../apps/desktop/scripts/hua-mock-llm.ts'
import { withApp } from './fixtures.ts'
import { captureThemes, openFirstSession, sendOrdinaryMessage } from './helpers/creation.ts'

const reply = [
  '可以用三个镜头来表现清晨的海边。',
  '',
  '1. **远景**　薄雾中，第一缕晨光越过海平线。',
  '2. **中景**　渔船缓缓驶出港口，海鸥跟着船尾飞。',
  '3. **特写**　潮水退去，沙滩上留下一枚贝壳。',
].join('\n')

test('侧栏保留创作入口，亮暗主题下会话可收起并展开侧栏打开账号', async () => {
  await withApp(async ({ page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const settings = page.getByRole('dialog')
    const { row, input } = await openFirstSession(page)
    const picker = page.getByTestId('knowledge-picker')
    await expect(picker).toHaveAccessibleName('Knowledge')
    await expect(picker).toHaveAttribute('title', 'Knowledge')
    await expect(page.getByText('What would you like to create today?', { exact: true })).toBeVisible()
    await expect(page.getByText('Preview', { exact: true })).toBeVisible()
    await expect(input).toHaveAttribute('data-placeholder', 'Share your idea, / for commands, @ to reference files or materials')
    await button('Settings').click()
    await settings.getByRole('button', { name: 'General', exact: true }).click()
    await settings.getByRole('button', { name: 'English', exact: true }).click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
    await expect(page.getByText('今天想创作什么？', { exact: true })).toBeVisible()
    await expect(page.getByText('预览版', { exact: true })).toBeVisible()
    await expect(picker).toHaveAccessibleName('知识库')
    await expect(picker).toHaveAttribute('title', '知识库')
    await expect(input).toHaveAttribute('data-placeholder', '说说你的想法，/ 使用命令，@ 引用文件或资料')
    await captureThemes(page, 'home')
    const prompt = '帮我写一组清晨海边的分镜，三个镜头就好。'
    await sendOrdinaryMessage(page, prompt)
    await expect(page.getByText(/薄雾中/).first()).toBeVisible()
    const title = row.getByText(/可以用三个镜头/)
    const heading = page.getByText('最近会话', { exact: true })
    await expect(title).toBeVisible()
    await expect(heading).toBeVisible()
    await expect(page.locator('[data-hua-brand]')).toHaveText('hua')
    await expect(page.getByRole('tab', { name: '轨迹' })).toHaveCount(0)
    const environment = button('环境')
    await expect(environment).toHaveAttribute('aria-expanded', 'false')
    await environment.click()
    await expect(environment).toHaveAttribute('aria-expanded', 'true')
    await environment.click()
    await button('更多操作').click()
    await page.getByRole('menuitem', { name: '轨迹' }).click()
    await expect(page.getByRole('toolbar', { name: '轨迹工具栏' })).toBeVisible()
    await button('更多操作').click()
    await page.getByRole('menuitem', { name: '对话' }).click()
    await expect(input).toBeVisible()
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
      const panels = page.getByRole('navigation', { name: '全局面板' })
      const folder = '[data-icon*="folder-open-outline"]'
      await expect(panels.getByRole('button', { name: '知识库', exact: true }).locator(folder)).toBeVisible()
      await expect(picker.locator(folder)).toBeVisible()
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`conversation-${mode}.png`) })
      await expect(page.locator('body')).toHaveCSS('background-color', dark ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
      await expect(page.locator('[data-composer-card]')).toHaveCSS('border-radius', '16px')
      const bubble = page.locator('[data-message-bubble]')
      await expect(bubble).toHaveCount(1)
      await expect(bubble).toHaveText(prompt)
      await expect(page.locator('[data-composer-stat]')).toHaveCount(1)
      await button('会话统计').click()
      const stats = page.getByRole('dialog', { name: '会话统计' })
      await expect(stats).toContainText('Token 用量')
      await expect(stats).toContainText('缓存命中')
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`statistics-${mode}.png`) })
      await page.keyboard.press('Escape')
      await expect(stats).toHaveCount(0)
      await expect(bubble).toHaveCSS('background-color', dark ? 'rgb(59, 57, 51)' : 'rgb(238, 235, 227)')
    }
    await expect(page.locator('[data-sidebar-workspace-header]')).toContainText('最近会话')
    await expect(page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: /^(?!从侧边栏取消固定)/ }))
      .toHaveText(['画布', '文字创作', '资产', '知识库', '插件', '自动化任务', '更多'])
    await expect(page.locator('[data-side="sidebar"]')).toHaveCSS('left', '204px')
    await page.locator('[data-sidebar-toggle]').click()
    await expect(button('账号')).toBeHidden()
    await expandSidebar(page)
    await expect(button('账号')).toHaveText('账号')
    await input.fill('未发送的草稿')
    await page.locator('[data-sidebar-toggle]').focus()
    await page.keyboard.press('ControlOrMeta+b')
    await expect(page.locator('[data-sidebar-opener]')).toBeFocused()
    await expect(button('账号')).toBeHidden()
    await expect(page.locator('[data-shell-leading] button')).toHaveCount(2)
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('collapsed.png') })
    await expandSidebar(page)
    await button('账号').click()
    await expect(settings.getByRole('region', { name: 'hua 账号' })).toBeVisible()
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

test('macOS 各创作页收起导航后标题避开窗口按钮，搜索和下拉控件保留点击区域', async () => {
  await withApp(async ({ page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await page.evaluate(() => {
      document.documentElement.dataset.platform = 'darwin'
      delete document.documentElement.dataset.windowsTitlebar
    })
    const navigation = page.getByRole('navigation', { name: 'Global panels' })
    const checkHeader = async () => {
      await page.locator('[data-sidebar-toggle]').click()
      const header = page.locator('[data-global-panel] header[data-window-drag]').first()
      await expect(header).toHaveCSS('-webkit-app-region', 'drag')
      await expect.poll(async () => (await header.boundingBox())?.x).toBe(0)
      expect((await header.boundingBox())?.y).toBe(0)
      const controls = header.locator('button, input, select, [role=radio]').filter({ visible: true })
      const title = header.getByRole('heading').first()
      await expect(title).toBeVisible()
      expect((await title.boundingBox())?.y).toBeGreaterThanOrEqual(48)
      const exceptions = await controls.evaluateAll(items => items.filter(item =>
        item.getBoundingClientRect().top < 48 || getComputedStyle(item).getPropertyValue('-webkit-app-region') !== 'no-drag',
      ).map(item => item.outerHTML))
      expect(exceptions).toEqual([])
      await expandSidebar(page)
    }
    await expect(page.getByRole('heading', { name: 'Your canvases' })).toBeVisible()
    await checkHeader()
    for (const [name, id] of [['Assets', 'hua-library'], ['Knowledge', 'hua-knowledge'], ['Writing', 'playbooks-workspace']] as const) {
      await navigation.getByRole('button', { name, exact: true }).click()
      await expect(page.getByTestId(id)).toBeVisible()
      await checkHeader()
    }
    await page.getByTestId('playbooks-new-script-button').click()
    const form = page.getByTestId('create-script-modal')
    await form.getByTestId('create-script-title').fill('The lighthouse')
    await form.getByTestId('create-script-story').fill('A keeper reads a letter from the sea.')
    await form.getByRole('button', { name: 'Create work', exact: true }).click()
    await expect(page.getByTestId('script-detail-title')).toHaveText('The lighthouse')
    await checkHeader()
    await page.getByTestId('script-detail-back').click()
    await expect(page.getByTestId('playbooks-new-script-button')).toBeVisible()
    await expect(page.getByTestId('writing-documents')).toHaveCount(0)
    await checkHeader()
  })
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
      await expect(settings.getByText(/^当前版本：/u)).toBeAttached()
      await shot('general')
      await button('助手').click()
      await expect(settings.getByRole('heading', { name: '会话偏好' })).toBeVisible()
      await shot('preferences')
      await page.keyboard.press('Escape')
      await button('账号').click()
      await expect(settings.getByRole('region', { name: 'hua 账号' })).toBeVisible()
      await shot('account')
      await page.keyboard.press('Escape')
      await panels.getByRole('button', { name: '画布', exact: true }).click()
      await expect(button('新建画布')).toBeEnabled()
      await shot('home')
      await panels.getByRole('button', { name: '文字创作', exact: true }).click()
      await expect(page.getByTestId('playbooks-workspace')).toBeVisible()
      await expect(page.getByTestId('playbooks-loading-scopes')).toHaveCount(0)
      await shot('writing')
      await panels.getByRole('button', { name: '资产', exact: true }).click()
      await expect(page.getByTestId('hua-library')).toBeVisible()
      await expect(page.getByTestId('hua-assets-empty')).toBeVisible()
      await expect(button('上传')).toBeEnabled()
      await shot('assets')
    }
  })
})

test('独立画布可新建资产，作品内可编辑原文，弹窗可用 Escape 返回', async () => {
  await withApp(async ({ page, openCanvas, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await button('Settings').click()
    await button('General').click()
    await button('English').click()
    await page.getByRole('menuitem', { name: '中文' }).click()
    await page.keyboard.press('Escape')
    await openCanvas()
    await expect(page.getByTestId('canvas-compose')).toBeDisabled()
    const panels = page.getByRole('navigation', { name: '全局面板' })
    const shot = async (name: string) => {
      await page.mouse.move(1, 1)
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect(page.locator('body')).toHaveCSS('background-color',
          colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
        await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`${name}-${colorScheme}.png`) })
      }
    }
    const dismiss = async (testId: string, name: string) => {
      const dialog = page.getByTestId(testId)
      await expect(dialog).toBeVisible()
      await shot(name)
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }
    await button('角色与场景').click()
    await expect(page.getByTestId('hua-assets-empty')).toBeVisible()
    await shot('library')
    await page.getByTestId('hua-assets-board').getByRole('button', { name: '手动新建', exact: true }).click()
    await dismiss('hua-assets-form-dialog', 'new-asset')
    await expandSidebar(page)
    await panels.getByRole('button', { name: '文字创作', exact: true }).click()
    await page.getByTestId('playbooks-new-script-button').click()
    await dismiss('create-script-modal', 'new-script')
    await expect(page.getByTestId('writing-documents')).toHaveCount(0)
    await page.getByTestId('playbooks-new-script-button').click()
    const form = page.getByTestId('create-script-modal')
    await form.getByTestId('create-script-title').fill('雾港来信')
    await form.getByTestId('create-script-story').fill('林岚在渡口拆开一封迟到三年的信。')
    await form.getByRole('button', { name: '新建作品', exact: true }).click()
    await button('故事资料').click()
    await page.getByTestId('writing-materials').getByRole('button', { name: '打开', exact: true }).click()
    const editor = page.getByTestId('document-editor-dialog')
    await expect(editor.getByTestId('document-plate-editor')).toContainText('一封迟到三年的信')
    await dismiss('document-editor-dialog', 'writing-source')
    await expect(page.getByTestId('writing-materials')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('script-detail-title')).toHaveText('雾港来信')
    await page.getByTestId('script-detail-back').click()
    await expect(page.getByTestId('playbooks-script-grid')).toContainText('雾港来信')
    await shot('writing')
  })
})
