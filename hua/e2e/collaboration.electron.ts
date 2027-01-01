import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer } from './fixtures/three-shot-llm.ts'

test('助手在画布添加镜头后，可在对话旁编辑提示词', async () => {
  const release = Promise.withResolvers<void>()
  let latest = ''
  let message = ''
  const requestText = '把灯塔前的船换成帆船'
  await withApp(async ({ openCanvas, page, chat, resizeWindow }) => {
    await resizeWindow(1440, 900)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await openCanvas()
    await chat('请添加一张雾港清晨的分镜图')
    const node = page.locator('.react-flow__node-image_generation')
    await expect(node).toBeVisible()
    await expect(page.getByText('已添加镜头 2，可以继续调整提示词。')).toBeVisible()
    const id = await node.getAttribute('data-id')
    await node.click()
    const topic = page.getByRole('button', { name: '取消引用' })
    await expect(topic).toContainText('正在说：镜头 2')
    const prompt = page.getByRole('textbox', { name: '提示词', exact: true })
    await expect(prompt).toHaveValue('薄雾笼罩清晨的港口，远处有一座白色灯塔')
    const input = page.locator('[data-composer-input][contenteditable=true]')
    await input.fill(requestText)
    await topic.click()
    await expect(input).toHaveText(requestText)
    await expect(topic).toHaveCount(0)
    await expect(prompt).toBeVisible()
    await page.locator('.react-flow__pane').click({ position: { x: 32, y: 100 } })
    await node.click()
    await expect(topic).toBeVisible()
    await expect(node.locator('[data-agent-highlighted]')).toHaveCount(0)
    // 写入主题设置会刷新模型目录，期间 Enter 无法发送已引用镜头的草稿。
    for (const mode of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: mode })
      await expect(page.locator('html')).toHaveCSS('color-scheme', mode)
      await expect(input).toHaveText(requestText)
      await expect(topic).toContainText('正在说：镜头 2')
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`split-${mode}.png`) })
    }
    await prompt.fill('渔船正驶过白色灯塔')
    const viewport = page.locator('.react-flow__viewport')
    const transform = () => viewport.evaluate(element => element.style.transform)
    const before = await transform()
    try {
      await expect(input).toHaveText(requestText)
      await expect(button('发送消息')).toBeEnabled()
      await input.press('Enter')
      await expect(page.locator('[data-message-bubble]').filter({ hasText: requestText })).toHaveCount(1)
      await expect.poll(() => latest).not.toBe('')
      expect(message).toContain(`@[镜头 2](node:${id})`)
      expect(latest).toContain('渔船正驶过白色灯塔')
      await prompt.fill('渔船正驶过白色灯塔，海面平静')
      await expect(prompt).toBeFocused()
    } finally {
      release.resolve()
    }
    await expect(node.getByLabel('助手正在改', { exact: true })).toBeVisible()
    await expect(prompt).toBeFocused()
    await expect(prompt).toHaveValue('渔船正驶过白色灯塔，海面平静')
    await expect(page.getByText('提示词有新版本')).toBeVisible()
    await expect(page.getByTestId('node-run-button')).toBeDisabled()
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('editing-dark.png') })
    expect(await transform()).toBe(before)
    await prompt.fill('草稿：海面平静')
    await page.locator('.react-flow__pane').click({ position: { x: 32, y: 100 } })
    await expect(prompt).toHaveCount(0)
    await node.click()
    await expect(prompt).toHaveValue('草稿：海面平静')
    await expect(page.getByTestId('node-run-button')).toBeDisabled()
    await page.locator('[data-action="expand-prompt"]').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator('textarea')).toHaveValue('草稿：海面平静')
    await dialog.getByRole('button', { name: '保留我的修改' }).click()
    await dialog.getByRole('button', { name: '关闭', exact: true }).last().click()
    await expect(page.getByText('提示词有新版本')).toHaveCount(0)
    await page.locator('.react-flow__pane').click({ position: { x: 32, y: 100 } })
    await node.click()
    await expect(prompt).toHaveValue('草稿：海面平静')
  }, {
    patch: '- id: locale\n  config:\n    preference: zh\n',
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, async blocks => {
      const request = blocks.findLastIndex(block => block.type === 'text' && block.text?.includes(requestText))
      if (request >= 0) {
        message = blocks[request]?.text ?? ''
        const nodeId = /\(node:([^)]+)\)/.exec(message)?.[1]
        const results = blocks.slice(request + 1).filter(block => block.type === 'tool_result')
        if (nodeId && !results.length) return { name: 'canvas_read', input: { depth: 'full', nodeIds: [nodeId] } }
        latest = JSON.stringify(results[0] ?? {})
        await release.promise
        if (nodeId && results.length === 1) return {
          name: 'canvas_update_node', input: { nodeId, patch: { nodeType: 'image_generation', prompt: '帆船正驶过白色灯塔' } },
        }
        return '已改为帆船。'
      }
      if (blocks.some(block => block.type === 'tool_result')) return '已添加镜头 2，可以继续调整提示词。'
      if (blocks.some(block => block.text?.includes('请添加一张雾港清晨的分镜图'))) return {
        name: 'canvas_add_nodes',
        input: { nodes: [{ nodeType: 'image_generation', title: '镜头 2', prompt: '薄雾笼罩清晨的港口，远处有一座白色灯塔', frame: { position: { x: 230, y: 130 } } }] },
      }
      return options.defaultReply
    }),
  })
})

test('首条消息和后续发送可引用所选节点，取消后只发草稿', async () => {
  const messages: string[] = []
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    await page.getByRole('button', { name: /^(New node|新建节点)$/ }).click()
    await page.locator('[data-node-kind="image_generation"]').click()
    const node = page.locator('.react-flow__node-image_generation')
    const remove = page.getByRole('button', { name: /^(Remove reference|取消引用)$/ })
    await expect(remove).toBeVisible()
    const id = await node.getAttribute('data-id')
    const send = page.getByRole('button', { name: /^(Send( message)?|发送(消息)?)$/ })
    const input = page.locator('[data-composer-input][contenteditable=true]')
    await input.fill('第一条问题')
    await send.click()
    await expect(page.getByText('收到第 1 条')).toBeVisible()
    await input.fill('第二条问题')
    await input.press('Shift+Enter')
    await expect(input).toHaveText('第二条问题')
    await send.click()
    await expect(page.getByText('收到第 2 条')).toBeVisible()
    await input.fill('// 第三条问题')
    await expect(send).toBeEnabled()
    await input.press('Enter')
    await expect(page.getByText('收到第 3 条')).toBeVisible()
    await input.fill('/ 第四条问题')
    await send.click()
    await expect(page.getByText('收到第 4 条')).toBeVisible()
    await input.fill('/model')
    await expect(page.getByRole('option', { name: /^(Model|模型)/ })).toHaveAttribute('aria-selected', 'true')
    await input.press('Enter')
    const search = page.getByPlaceholder(/^(Search models|搜索模型)…$/)
    await expect(search).toBeVisible()
    await search.press('Escape')
    await expect(page.locator('[data-message-bubble]')).toHaveCount(4)
    await input.fill('第五条问题')
    await remove.click()
    await send.click()
    await expect(page.getByText('收到第 5 条')).toBeVisible()
    expect(messages).toEqual([
      expect.stringContaining(`(node:${id}) 第一条问题`),
      expect.stringContaining(`(node:${id}) 第二条问题`),
      expect.stringContaining(`(node:${id}) // 第三条问题`),
      expect.stringContaining(`(node:${id}) / 第四条问题`),
      '第五条问题',
    ])
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, (blocks, tools) => {
      if (!tools.includes('canvas_read')) return options.defaultReply
      const message = blocks.findLast(block => block.type === 'text' && block.text?.includes('条问题'))
      if (!message?.text) return options.defaultReply
      messages.push(message.text)
      return `收到第 ${messages.length} 条`
    }),
  })
})
