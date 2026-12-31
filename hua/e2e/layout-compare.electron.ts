import { expect, test } from 'playwright/test'
import { waitForEditorLayout, withApp } from './fixtures.ts'

test('画布顶栏的插槽按钮和布局按钮在并排视图中居中对齐', async () => {
  await withApp(async ({ page, openCanvas, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    const header = page.locator('header:has([data-layout-controls])')
    await expect(header.getByRole('button', { name: 'Characters and scenes' })).toBeVisible()
    await expect(header.getByTestId('canvas-compose')).toBeDisabled()
    await expect(page.locator('.react-flow__pane')).toBeVisible()
    await page.mouse.move(1, 1)
    for (const [width, height, colorScheme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [1024, 720, 'light']] as const) {
      await resizeWindow(width, height)
      await page.emulateMedia({ colorScheme })
      await expect(page.locator('body')).toHaveCSS('background-color',
        colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`header-${width}-${colorScheme}.png`) })
      const buttons = await header.getByRole('button').evaluateAll(elements => elements.map(button => {
        const style = getComputedStyle(button)
        const rect = button.getBoundingClientRect()
        return { name: button.getAttribute('aria-label'), border: style.borderTopWidth, align: style.alignItems, center: rect.top + rect.height / 2 }
      }))
      for (const button of buttons) {
        expect(button, button.name ?? '').toMatchObject({ border: '0px', align: 'center', center: buttons[0]?.center })
      }
    }
  })
})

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
    await expect(settings.getByRole('button', { name: '提示词包' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
    await openCanvas()
    await chat('在画布上添加文本节点「黄昏街景」')
    await expect(page.locator('.react-flow__node').filter({ hasText: '黄昏街景' })).toBeVisible()
    await expect(page.getByText(/已在画布上添加文本节点/).first()).toBeVisible()
    const input = page.locator('[data-composer-input][contenteditable=true]')
    await expect(page.getByTestId('canvas-compose')).toBeDisabled()
    await input.fill('把街角的路灯也写进去')
    for (const mode of ['light', 'dark'] as const) {
      if (mode === 'dark') {
        await page.keyboard.press('ControlOrMeta+,')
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
      await button('画布设置').click()
      await expect(page.getByRole('dialog', { name: '画布设置' })).toBeVisible()
      await expect(settings).toHaveCSS('width', '960px')
      const box = (await settings.boundingBox())!
      expect(box.height).toBeLessThanOrEqual(810)
      expect(box.y * 2 + box.height).toBeCloseTo(900, 0)
      await expect(settings).not.toHaveCSS('border-radius', '0px')
      await expect(settings.locator('[data-capability="image"]')).toBeVisible()
      await expect(settings.locator('[data-capability="video"]')).toBeVisible()
      await expect(settings.getByRole('switch', { name: '真人模式' })).toBeDisabled()
      await expect(settings.getByText(/首尾帧或参考图含人物时/)).toBeVisible()
      const setup = settings.getByRole('button', { name: '设置素材备案' })
      expect(await setup.evaluate(button => button.clientWidth < button.parentElement!.clientWidth)).toBe(true)
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`defaults-${mode}.png`) })
      await settings.getByRole('button', { name: '提示词包', exact: true }).click()
      await expect(settings.getByText('内置提示词', { exact: true }).first()).toBeVisible()
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`prompts-${mode}.png`) })
      await page.keyboard.press('Escape')
      await expect(settings).toHaveCount(0)
      await expect(input).toHaveText('把街角的路灯也写进去')
    }
  }, { asyncProviders: {} })
})

test('没有模型连接时从画布设置直达生成服务', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await openCanvas()
    await page.getByRole('button', { name: 'Canvas settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Canvas settings' })
    await expect(settings.getByRole('switch', { name: 'Real person mode' })).toBeDisabled()
    await expect(settings.getByText('Set up media registration on your own video connection first.')).toBeVisible()
    await settings.getByRole('button', { name: 'Set up models' }).click()
    await expect(settings).toBeHidden()
    await expect(page.getByRole('dialog')).toHaveCount(1)
    await expect(page.getByRole('heading', { name: 'Generation services' })).toBeVisible()
    await page.getByText('hua cloud', { exact: true }).click()
    await expect(page.locator('[data-capability="image"]')).toBeVisible()
    await expect(page.locator('[data-capability="video"]')).toBeVisible()
  }, { models: 'product', imageConnection: false })
})

test('画布默认值用于本画布的新节点，恢复提示词后保留个人副本', async () => {
  await withApp(async ({ openCanvas, page, resizeWindow }) => {
    await openCanvas()
    const canvas = page.locator('[data-canvas-surface]')
    const sync = canvas.locator('[data-sync]')
    const panel = page.getByRole('dialog', { name: 'Canvas settings' })
    const quality = panel.locator('[data-param-key="quality"] select')
    const openSettings = async () => {
      await expect(sync).toHaveAttribute('data-sync', 'synced')
      await page.getByRole('button', { name: 'Canvas settings', exact: true }).click()
      await expect(panel).toBeVisible()
    }
    const closeSettings = async () => {
      await page.keyboard.press('Escape')
      await expect(panel).toHaveCount(0)
    }
    await openSettings()
    await quality.selectOption('high')
    const duration = panel.locator('[data-param-key="durationSeconds"] select')
    await expect(duration).toHaveAccessibleName('Reference duration')
    await duration.selectOption('8')
    await expect(duration).toHaveValue('8')
    await panel.getByRole('button', { name: 'Prompt packages' }).click()
    await panel.getByRole('button', { name: 'Edit', exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Built-in prompts' })
    await expect(editor).toHaveCSS('width', '960px')
    const body = editor.locator('textarea').first()
    await body.fill('Keep the light soft.')
    const copy = page.getByRole('dialog', { name: 'My version' })
    await expect(copy).toBeVisible()
    await copy.getByRole('button', { name: 'Close', exact: true }).click()
    await panel.getByRole('button', { name: 'Restore defaults' }).click()
    await page.getByRole('dialog', { name: 'Restore defaults' }).getByRole('button', { name: 'Restore defaults' }).click()
    await expect(panel.getByText('My version', { exact: true })).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Restore defaults' })).toHaveCount(0)
    await closeSettings()
    const home = page.getByRole('button', { name: 'Your canvases' })
    await home.click()
    await page.locator('header').getByRole('button', { name: 'New canvas', exact: true }).click()
    await waitForEditorLayout(page, /^Untitled canvas 2$/)
    await openSettings()
    await resizeWindow(700, 780)
    await expect(quality).toBeVisible()
    await expect(quality).toHaveValue('medium')
    await expect(duration).toHaveValue('5')
    await expect(panel.locator(':focus')).toHaveCount(1)
    await closeSettings()
    await resizeWindow(1440, 900)
    await home.click()
    await page.getByRole('list').getByTitle('Untitled canvas 1', { exact: true }).click()
    await waitForEditorLayout(page, /^Untitled canvas 1$/)
    await openSettings()
    await expect(quality).toHaveValue('high')
    await expect(duration).toHaveValue('8')
    await closeSettings()
    const undoCreation = canvas.getByRole('button', { name: 'Undo creation', exact: true })
    for (const [kind, key, value] of [
      ['image_generation', 'quality', 'high'],
      ['video_generation', 'durationSeconds', '8'],
    ] as const) {
      const node = canvas.locator(`.react-flow__node-${kind}`)
      const parameter = page.getByTestId('generation-composer').locator(`[data-param-key="${key}"] select`)
      const create = async () => {
        await page.getByRole('button', { name: 'New node', exact: true }).click()
        await page.locator(`[data-canvas-add-menu] [data-node-kind="${kind}"]`).click()
        await expect(parameter).toHaveValue(value)
        await expect(sync).toHaveAttribute('data-sync', 'synced')
        await expect(undoCreation).toBeEnabled()
      }
      await create()
      await undoCreation.click()
      await expect(node).toHaveCount(0)
      await create()
      await canvas.press('ControlOrMeta+z')
      await expect(node).toHaveCount(0)
      await canvas.press('ControlOrMeta+Shift+z')
      await node.click()
      await expect(parameter).toHaveValue(value)
      await canvas.press('ControlOrMeta+z')
      await expect(node).toHaveCount(0)
    }
  }, { asyncProviders: {} })
})

test('画布设置滚到窗口上沿时分辨率面板向下展开', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    await page.setViewportSize({ width: 860, height: 385 })
    await page.getByRole('button', { name: 'Canvas settings', exact: true }).click()
    const video = page.locator('[data-capability="video"]')
    const picker = video.locator('[data-picker="frame"]')
    const trigger = picker.locator(':scope > button')
    // Leave room to scroll the last group to the same height as an earlier group.
    await video.evaluate(section => { section.style.marginBlockEnd = '100vh' })
    async function openAt(scrollMargin: number) {
      await trigger.evaluate((button, margin) => {
        button.style.scrollMarginTop = margin + 'px'
        button.scrollIntoView({ block: 'start' })
      }, scrollMargin)
      await trigger.click()
      const panel = picker.locator('[popover]')
      await expect(panel).toBeVisible()
      await expect(panel.getByRole('button', { name: '720p' })).toBeInViewport({ ratio: 1 })
      return { button: (await trigger.boundingBox())!, bounds: (await panel.boundingBox())! }
    }

    const upper = await openAt(4)
    expect(upper.button.y).toBeLessThan(100)
    expect(upper.bounds.y).toBeGreaterThanOrEqual(upper.button.y + upper.button.height + 12)
    expect(upper.bounds.y + upper.bounds.height).toBeLessThanOrEqual(385 - 12)
    await page.screenshot({ path: test.info().outputPath('frame-top.png') })
    await trigger.click()
    await expect(picker.locator('[popover]')).toBeHidden()

    const lower = await openAt(230)
    expect(lower.bounds.y).toBeGreaterThanOrEqual(12)
    expect(lower.bounds.y + lower.bounds.height).toBeLessThanOrEqual(lower.button.y - 12)
    await page.screenshot({ path: test.info().outputPath('frame-bottom.png') })
  }, { asyncProviders: {} })
})

test('会话加载提示留在对话区，画布顶栏仍可操作', async () => {
  await withApp(async ({ page, openCanvas, resizeWindow }) => {
    await resizeWindow(1440, 900)
    await page.evaluate(() => {
      const fetch = window.fetch
      const pending = new Promise<void>(resolve => window.addEventListener('resume-session', () => resolve(), { once: true }))
      window.fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input)
        if (url.endsWith('/canvasLayout/ensureMainSession')) await pending
        return fetch(input, init)
      }
    })
    await openCanvas()
    const loading = page.getByText('Loading canvases…', { exact: true })
    await expect(loading).toBeVisible()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(page.locator('body')).toHaveCSS('background-color',
        colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`loading-${colorScheme}.png`) })
    }
    const settings = page.getByRole('button', { name: 'Canvas settings', exact: true })
    for (const width of [1440, 1024]) {
      await resizeWindow(width, 900)
      await expect(page.locator('main aside [data-session-loading]')).toBeVisible()
      await settings.click({ trial: true })
    }
    await page.getByRole('button', { name: 'Enlarge canvas' }).click()
    await expect(loading).toBeHidden()
    await page.getByRole('button', { name: 'Show conversation' }).click()
    await expect(loading).toBeVisible()
    await settings.click()
    const panel = page.getByRole('dialog', { name: 'Canvas settings' })
    await expect(panel.locator(':focus')).toHaveCount(1)
    await page.evaluate(() => window.dispatchEvent(new Event('resume-session')))
    await expect(loading).toHaveCount(0)
    await expect(page.locator('main aside [data-composer-input][contenteditable=true]')).toBeVisible()
    await expect(panel.locator(':focus')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
  })
})
