import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { createScriptedLlmServer } from './fixtures/three-shot-llm.ts'

test('助手在画布添加镜头后，可在对话旁编辑提示词', async () => {
  const release = Promise.withResolvers<void>()
  let latest = ''
  let message = ''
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
    await input.fill('把灯塔前的船换成帆船')
    await topic.click()
    await expect(input).toHaveText('把灯塔前的船换成帆船')
    await expect(topic).toHaveCount(0)
    await expect(prompt).toBeVisible()
    await page.locator('.react-flow__pane').click({ position: { x: 32, y: 100 } })
    await node.click()
    await expect(topic).toBeVisible()
    await expect(node.locator('[data-agent-highlighted]')).toHaveCount(0)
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
    }
    await prompt.fill('渔船正驶过白色灯塔')
    const viewport = page.locator('.react-flow__viewport')
    const transform = () => viewport.evaluate(element => element.style.transform)
    const before = await transform()
    try {
      await input.press('Enter')
      await expect.poll(() => latest).not.toBe('')
      expect(message).toContain(`@[镜头 2](node:${id})`)
      expect(latest).toContain('渔船正驶过白色灯塔')
      await prompt.fill('渔船正驶过白色灯塔，海面平静')
      await expect(prompt).toBeFocused()
    } finally {
      release.resolve()
    }
    await expect(node.getByText('助手正在改')).toBeVisible()
    await expect(prompt).toBeFocused()
    await expect(prompt).toHaveValue('渔船正驶过白色灯塔，海面平静')
    await expect(page.getByText('提示词有新版本')).toBeVisible()
    await expect(page.getByTestId('node-run-button')).toBeDisabled()
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath('editing-dark.png') })
    expect(await transform()).toBe(before)
    await button('保留我的修改').click()
    await expect(page.getByText('提示词有新版本')).toHaveCount(0)
    await page.locator('.react-flow__pane').click({ position: { x: 32, y: 100 } })
    await node.click()
    await expect(prompt).toHaveValue('渔船正驶过白色灯塔，海面平静')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, async blocks => {
      const request = blocks.findLastIndex(block => block.type === 'text' && block.text?.includes('把灯塔前的船换成帆船'))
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
    await page.locator('[data-first-message] textarea').fill('第一条问题')
    await send.click()
    await expect(page.getByText('收到第 1 条')).toBeVisible()
    const input = page.locator('[data-composer-input][contenteditable=true]')
    await input.fill('第二条问题')
    await input.press('Shift+Enter')
    await expect(input).toHaveText('第二条问题')
    await send.click()
    await expect(page.getByText('收到第 2 条')).toBeVisible()
    await input.fill('第三条问题')
    await remove.click()
    await input.press('Enter')
    await expect(page.getByText('收到第 3 条')).toBeVisible()
    expect(messages[0]).toContain(`(node:${id}) 第一条问题`)
    expect(messages[1]).toContain(`(node:${id}) 第二条问题`)
    expect(messages[2]).not.toContain(`(node:${id})`)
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
