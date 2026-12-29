/** Exercise the real canvas, story assets, media store and conversation editor together. */
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { sendOrdinaryMessage } from './helpers/creation.ts'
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
    await board.getByRole('button', { name: 'Delete', exact: true }).click()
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
