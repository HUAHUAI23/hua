/** Exercise the real canvas, story assets, media store and conversation editor together. */
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { captureThemes, sendOrdinaryMessage, useChinese } from './helpers/creation.ts'
import { MOCK_PNG_BASE64 } from './fixtures/three-shot-media.ts'
import { createScriptedLlmServer } from './fixtures/three-shot-llm.ts'

test('画布抽屉保留草稿，已有图片可拖入画布，发送的引用可返回详情', async () => {
  let submissions = 0
  await withApp(async ({ page, openCanvas, resizeWindow }) => {
    await resizeWindow(1024, 700)
    await openCanvas()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const board = page.getByTestId('hua-assets-board')
    const detail = page.getByTestId('hua-asset-detail-panel')
    const input = page.locator('[data-composer-input][contenteditable=true]')
    await input.fill('Keep this draft')
    const sent = submissions
    await button('Characters and scenes').click()
    await expect(board.getByRole('combobox')).toHaveCount(0)
    await expect(board.getByTestId('hua-assets-empty')).toBeVisible()
    await expect(board.getByRole('tablist')).toHaveCount(0)
    await expect(board.getByRole('searchbox')).toHaveCount(0)
    const remaining = () => page.locator('[data-canvas-surface]').evaluate(el =>
      el.closest('section')!.clientWidth - el.clientWidth)
    await expect.poll(remaining).toBe(0)
    await resizeWindow(1440, 900)
    await expect.poll(remaining).toBe(320)
    await button('Characters and scenes').click()
    await expect(board).toHaveCount(0)
    await expect.poll(remaining).toBe(0)
    await button('Characters and scenes').click()
    await button('Ask the assistant to extract from the script').click()
    await expect(input).toContainText('Extract characters, scenes, and props from the script and add them to the story assets.')
    await expect(input).toContainText('Keep this draft')
    expect(submissions).toBe(sent)
    await input.fill('Describe ')
    await button('Create manually').click()
    await page.getByPlaceholder(/Enter a clear name/).fill('Iris')
    await button('Create asset').click()
    await expect(detail).toContainText('Iris')
    const chooser = page.waitForEvent('filechooser')
    await button('Upload image').click()
    await (await chooser).setFiles({
      name: 'iris.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
    })
    await expect(detail.getByRole('button', { name: /Open image in media viewer/ })).toBeVisible()
    await button('Back to list').click()
    const card = board.getByRole('button', { name: /Iris.*Character/ })
    await expect(card.locator('img')).toBeVisible()
    await board.getByRole('searchbox').fill('absent')
    await expect(card).toHaveCount(0)
    await board.getByRole('searchbox').fill('ir')
    await card.dragTo(page.locator('.react-flow__pane'), { targetPosition: { x: 80, y: 150 } })
    await expect(page.locator('.react-flow__node-local_upload')).toHaveCount(1)
    await button('Undo').click()
    await expect(page.locator('.react-flow__node-local_upload')).toHaveCount(0)
    await button('Reference in chat').click()
    await expect(input).toContainText('Iris')
    await expect(input).toContainText('Describe')
    await button('Close drawer').click()
    await button('Send message').click()
    const mention = page.locator('[data-story-ref="char_iris"]')
    await expect(mention).toContainText('Iris')
    await button('Close canvas').click()
    await expect(page.locator('[data-canvas-surface]')).toBeHidden()
    await mention.click()
    await expect(detail).toContainText('Iris')
    await button('Back to list').click()
    await mention.click()
    await expect(detail).toContainText('Iris')
    await detail.getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
    await button('Delete asset').click()
    await expect(page.getByTestId('hua-assets-empty')).toBeVisible()
  }, {
    mediaImport: true,
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, (blocks, tools) => {
      if (tools.includes('canvas_read') && blocks.some(block => block.text?.includes('Keep this draft'))) submissions++
      return options.defaultReply
    }),
  })
})

test('普通会话从「打开画布」创建角色，关闭画布后可从已发引用回到角色详情', async () => {
  await withApp(async ({ page }) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await expect(button('New canvas')).toBeEnabled()
    await button('New session').last().click()
    const editor = page.locator('[data-ordinary=true][data-mode]')
    const input = editor.locator('[data-composer-input][contenteditable=true]')
    const choose = button('Choose workspace').filter({ hasText: 'Choose workspace' })
    await expect(input.or(choose).first()).toBeVisible()
    if (!await input.isVisible()) {
      await choose.click()
      await page.getByRole('menuitem', { name: /^(Default workspace|默认工作区)$/u }).click()
    }
    const prompt = 'Describe @char_missing'
    await sendOrdinaryMessage(page, prompt, 'Enter')
    await expect(page.locator('[data-message-bubble]').filter({ hasText: prompt })).toHaveCount(1)
    await expect(editor.getByText('Hua mock reply', { exact: true })).toBeVisible()
    await expect(editor.getByText(prompt, { exact: true })).toBeVisible()
    await expect(editor.locator('[data-story-ref]')).toHaveCount(0)

    await button('Open canvas').click()
    await button('Characters and scenes').click()
    await button('Create manually').click()
    await page.getByPlaceholder(/Enter a clear name/).fill('Iris')
    await button('Create asset').click()
    const chooser = page.waitForEvent('filechooser')
    await button('Upload image').click()
    await (await chooser).setFiles({
      name: 'iris.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
    })
    await expect(page.getByTestId('hua-asset-gallery-section').locator('img')).toBeVisible()
    await button('Back to list').click()
    await button('Reference in chat').click()
    await expect(input).toContainText('Iris')
    await button('Close drawer').click()
    await button('Send message').click()
    await button('Close canvas').click()
    await expect(editor).toHaveAttribute('data-mode', 'closed')
    const mention = editor.locator('[data-story-ref="char_iris"]')
    await expect(mention).toContainText('Iris')
    await mention.click()
    await expect(editor.getByTestId('hua-asset-detail-panel')).toContainText('Iris')
  }, {
    mediaImport: true,
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, () => options.defaultReply),
  })
})

test('助手创建的场景可从结果卡片定位到画布抽屉', async () => {
  await withApp(async ({ page, openCanvas, chat }) => {
    await openCanvas()
    await chat('Create a scene')
    await page.getByRole('button', { name: /^Completed in/ }).last().click()
    await page.getByRole('button', { name: 'Called tools' }).last().click()
    await page.getByRole('button', { name: 'Locate in assets' }).click()
    await expect(page.getByTestId('hua-asset-detail-panel')).toContainText('Harbor')
    await expect(page.locator('[data-canvas-surface]')).toBeVisible()
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks =>
      blocks.some(block => block.type === 'tool_result') ? 'Created the scene.'
        : { name: 'create_asset', input: { type: 'scene', name: 'Harbor', description: 'A foggy port' } }),
  })
})

test('角色卡片可拖到生图节点或用作视频参考，详情列出用到它的镜头', async () => {
  await withApp(async ({ page, resizeWindow, openCanvas }) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await resizeWindow(1440, 900)
    await useChinese(page)
    await openCanvas()
    await button('新建节点').click()
    await page.locator('[data-node-kind="image_generation"]').click()
    const image = page.locator('.react-flow__node-image_generation')
    await button('角色与场景').click()
    const board = page.getByTestId('hua-assets-board')
    await expect(board.getByTestId('hua-assets-empty')).toBeVisible()
    await expect(board.getByRole('alert')).toHaveCount(0)
    await captureThemes(page, 'empty')
    for (const name of ['林岚', '守塔人']) {
      await board.getByRole('button', { name: name === '林岚' ? '手动新建' : '新建', exact: true }).click()
      await page.getByPlaceholder(/输入清晰/).fill(name)
      await button('创建资产').click()
      await expect(page.getByTestId('hua-asset-detail-panel')).toContainText(name)
      if (name === '林岚') {
        const chooser = page.waitForEvent('filechooser')
        await button('上传图片').click()
        await (await chooser).setFiles({
          name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
        })
        await expect(board.getByTestId('hua-asset-gallery-section').locator('img')).toBeVisible()
      }
      await button('返回列表').click()
    }
    const card = board.getByRole('button', { name: /林岚.*角色/ })
    const use = board.getByRole('button', { name: '用作参考' }).and(page.locator(':enabled'))
    const dock = page.getByTestId('generation-composer')
    await expect(use).toBeVisible()
    await expect(button('生成参考图')).toBeEnabled()
    await expect(board.getByRole('button', { name: '用作参考' })).toHaveCount(1)
    await expect(board.getByRole('button', { name: /守塔人.*角色/ })).toContainText('守')
    await expect(card.locator('img')).toBeVisible()
    await expect.poll(async () => {
      const panel = await board.boundingBox()
      const boxes = await Promise.all([image, dock, page.locator('[data-node-toolbar]')].map(item => item.boundingBox()))
      return panel && boxes.every(box => box && box.x + box.width <= panel.x + 1)
    }).toBe(true)
    await card.dragTo(image)
    const slot = dock.locator('[data-media-slot="inputImages"] img')
    await expect(slot).toBeVisible()
    await expect(page.locator('.react-flow__node-local_upload')).toHaveCount(0)
    await expect(card).toContainText('使用中')
    await card.hover()
    await expect(image.locator('[data-asset-highlighted]')).toHaveCount(1)
    await captureThemes(page, 'cards')
    await expect(image.locator('[data-asset-highlighted]')).toHaveCount(0)
    await button('撤销').click()
    await expect(slot).toHaveCount(0)
    await expect(card).not.toContainText('使用中')
    await use.click()
    await expect(slot).toBeVisible()
    await resizeWindow(1024, 700)
    const surface = page.locator('[data-canvas-surface]')
    await expect.poll(() => surface.evaluate(el => el.clientWidth)).toBeLessThan(680)
    await use.click()
    const alert = surface.getByRole('alert').filter({ hasText: '已使用这张参考图' })
    await expect(alert).toBeVisible()
    await alert.getByRole('button').click()
    await expect(alert).toHaveCount(0)
    await resizeWindow(1440, 900)
    await card.click()
    const panel = board.getByTestId('hua-asset-detail-panel')
    await expect(panel).not.toContainText(/@(img|var)_/)
    await expect(panel.getByRole('button', { name: '生成参考图' })).toBeVisible()
    await panel.getByRole('button', { name: '林岚', exact: true }).click()
    await expect(panel.getByRole('textbox', { name: '名称' })).toHaveValue('林岚')
    await panel.getByRole('button', { name: '取消' }).click()
    await panel.getByRole('button', { name: '暂无描述。' }).click()
    const description = '海港的守夜人，常穿深蓝色外套，随身带着一盏旧提灯。'
    await panel.getByRole('textbox', { name: '描述' }).fill(description)
    await panel.getByRole('button', { name: '保存修改' }).click()
    await expect(panel.getByText(description)).toBeVisible()
    await panel.getByTestId('hua-variant-add-btn').click()
    await panel.getByRole('textbox', { name: '造型名称' }).fill('雨衣')
    await panel.getByTestId('hua-variant-form').getByRole('button', { name: '添加造型' }).click()
    await expect(panel.getByText('雨衣', { exact: true })).toBeVisible()
    await captureThemes(page, 'detail')
    await button('返回列表').click()
    await button('新建节点').click()
    await page.locator('[data-node-kind="video_generation"]').click()
    await expect(dock.locator('[data-video-mode="references"]')).toBeVisible()
    await use.click()
    await expect(dock.locator('[data-media-slot="referenceImages"] img')).toBeVisible()
    await card.click()
    await expect(board.getByTestId('hua-asset-uses').getByRole('button')).toHaveCount(2)
    await expect(board.getByRole('dialog')).toHaveCount(0)
    await button('返回列表').click()
    const second = board.getByRole('listitem').filter({ hasText: '守塔人' })
    await second.hover()
    const chooser = page.waitForEvent('filechooser')
    await second.getByRole('button', { name: '上传图片' }).click()
    await (await chooser).setFiles({
      name: 'keeper.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64'),
    })
    await expect(second.locator('img')).toBeVisible()
    await board.getByRole('tab', { name: '道具' }).click()
    await expect(board.getByText('还没有道具')).toBeVisible()
    await expect(board.getByRole('alert')).toHaveCount(0)
    await board.getByRole('tab', { name: '全部' }).click()
    await card.click()
    await panel.getByText('雨衣', { exact: true }).click()
    await panel.getByRole('button', { name: '生成参考图' }).click()
    await expect(panel.getByRole('button', { name: '查看生图节点' })).toBeVisible()
    await expect(image).toHaveCount(2)
    await expect(dock.getByRole('textbox', { name: '提示词' })).toHaveValue(/^@林岚 · 雨衣 /)
    await panel.getByRole('button', { name: '查看生图节点' }).click()
    await expect(panel.getByTestId('hua-asset-canvas-notice')).toContainText('已定位')
    await expect(image).toHaveCount(2)
  }, { mediaImport: true, asyncProviders: {} })
})
