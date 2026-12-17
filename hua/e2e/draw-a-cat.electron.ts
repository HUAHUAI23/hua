import { DatabaseSync } from 'node:sqlite'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Locator } from 'playwright/test'
import { catServer, draw, orange, redraw } from './cat-script.ts'
import { withApp } from './fixtures.ts'

test.describe('「画一只猫」演示脚本（第 1–6 步）', () => {
  test('第 1–2 步：配置 mock BYOK 后新建画布，主区画布与右侧对话并排展示', async () => {
    await withApp(async ({ openCanvas, home, page }) => {
      const profilePatch = await readFile(join(home, 'providers.yml'), 'utf8')
      expect(profilePatch).toContain('hua-mock')
      expect(profilePatch).toContain('hua-image-replay')

      await openCanvas()

      const workspace = page.locator('main[data-mode]')
      await expect(workspace).toHaveAttribute('data-mode', 'docked')
      await expect(workspace).toHaveAttribute('data-collapsed', 'false')

      const surface = page.locator('[data-canvas-surface="true"]')
      const conversation = workspace.locator('> aside')
      await expect(surface).toBeVisible()
      await expect(conversation).toBeVisible()
      await expect(page.getByPlaceholder(/Describe what you want to create|描述你想创作的内容/)).toBeVisible()

      const surfaceBox = await surface.boundingBox()
      const conversationBox = await conversation.boundingBox()
      expect(surfaceBox).not.toBeNull()
      expect(conversationBox).not.toBeNull()
      if (surfaceBox && conversationBox) {
        expect(surfaceBox.width).toBeGreaterThan(0)
        expect(conversationBox.width).toBeGreaterThan(0)
        expect(surfaceBox.x + surfaceBox.width).toBeLessThanOrEqual(conversationBox.x + 24)
      }

      await page.screenshot({ path: test.info().outputPath('draw-a-cat-step1-2-layout.png') })
    })
  })

  test('第 3–5 步：Agent 生图、卡片定位与按提示词变更重新生成', async () => {
    const gate = Promise.withResolvers<void>()
    await withApp(async ({ openCanvas, chat, page, home, requests }) => {
      await openCanvas()
      const node = page.locator('.react-flow__node-image_generation')
      const approve = page.getByRole('button', { name: /Allow once|允许一次/ })
      try {
        await chat(draw)
        await expect(node.locator('[data-author="agent"]')).toBeVisible()
        await page.screenshot({ path: test.info().outputPath('agent-badge.png') })
        await approve.click()
        await expect(node.locator('[data-run-status="submitting"], [data-run-status="running"]').first()).toBeVisible()
        await page.screenshot({ path: test.info().outputPath('running.png') })
      } finally {
        gate.resolve()
      }
      await completed(node, home, 'agent', 1)
      const cards = page.locator('[data-task-status="succeeded"]')
      await expect(cards).toHaveCount(1)
      await expect(page.getByText('橘猫已生成', { exact: true })).toBeVisible()
      await page.locator('button[data-turn-process][aria-expanded="false"]').first().click()
      await page.locator('[data-step-process]').filter({ has: cards }).locator('button[data-process-activity]').click()
      await cards.getByRole('button', { name: /Locate|定位/ }).click()
      await expect(node).toHaveClass(/selected/)
      await page.screenshot({ path: test.info().outputPath('agent.png') })
      await page.getByTestId('generation-node-inspector').getByRole('textbox', { name: /Prompt|提示词/ }).fill('黑猫')
      await expect(node).toContainText('黑猫')
      await page.getByRole('textbox', { name: /Message or run a task|发消息或创建任务/ }).fill(redraw)
      await page.getByRole('button', { name: /Send message|发送消息/ }).click()
      await approve.click()
      await expect(page.getByText('黑猫已生成', { exact: true })).toBeVisible()
      await expect(cards).toHaveCount(2)
      await completed(node, home, 'agent', 2)
      await expect(page.getByTestId(/^version-item-/)).toHaveCount(2)
      expect(requests).toMatchObject([{ prompt: orange }, { prompt: '黑猫' }])
      await page.screenshot({ path: test.info().outputPath('redraw.png') })
    }, { llm: catServer, beforeImage: () => gate.promise })
  })

  test('第 6 步：手动创建并运行生图节点', async () => {
    await withApp(async ({ openCanvas, page, home, requests }) => {
      await openCanvas()
      await page.getByRole('button', { name: /New node|新建节点/ }).click()
      await page.getByRole('menuitem', { name: /Generate image|生成图片/ }).click()
      const node = page.locator('.react-flow__node-image_generation')
      await node.click()
      await page.getByLabel(/^(Prompt|提示词)$/).fill('画一只猫')
      await page.getByRole('button', { name: /^(Run|运行)$/ }).click()
      await completed(node, home, 'person', 1)
      expect(requests).toMatchObject([{ prompt: '画一只猫' }])
      await page.screenshot({ path: test.info().outputPath('manual.png') })
    })
  })
})

async function completed(node: Locator, home: string, author: 'person' | 'agent', count: number) {
  await expect(node).toContainText(/Completed|已完成/)
  await expect.poll(() => node.getByRole('img').first().evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const tasks = db.prepare(`SELECT t.id, r.media_id AS media FROM gen_tasks t
      JOIN gen_task_resources r ON t.id = r.task_id
      WHERE t.status = 'succeeded' AND json_extract(t.origin_json, '$.initiator.author') = ?
      AND json_extract(t.origin_json, '$.nodeId') = ?`).all(author, await node.getAttribute('data-id'))
    expect(new Set(tasks.map(task => task.id)).size).toBe(count)
    expect(tasks.map(task => task.media)).toContain((await node.getByRole('img').first().getAttribute('src'))?.split('/').at(-1))
  } finally {
    db.close()
  }
}
