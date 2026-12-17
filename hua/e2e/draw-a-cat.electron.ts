import { DatabaseSync } from 'node:sqlite'
import type { Locator } from 'playwright/test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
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

  // 前置依赖：#327（TOOL-CNVb：canvas_add_nodes 支持生图节点）与 #328（TOOL-GENd：generate_image 经 flows.run 回写节点）。
  test.fixme('第 3–4 步：对话让 Agent 放生图节点画戴墨镜橘猫并生成，节点带 Agent 标记、回写图片、结果卡定位', async () => {
    await withApp(async ({ openCanvas, chat }) => {
      await openCanvas()
      await chat('在画布上放一个生图节点，画一只戴墨镜的橘猫，然后生成')
      // 1. 脚本化 mock LLM 先调用 canvas_add_nodes 添加 image_generation 节点，再调用 generate_image
      // 2. 在对话区同意花费审批，等待节点状态进入运行中并完成回写
      // 3. 断言节点可见 Agent 标记、图片 naturalWidth > 0、对话结果卡点击「定位」高亮并聚焦该节点
      // 4. 产出 draw-a-cat-step3-4-agent-generate.png 截图
    })
  })

  // 前置依赖：#327（TOOL-CNVb）与 #328（TOOL-GENd）。
  test.fixme('第 5 步：人手修改节点提示词为「黑猫」后通知 Agent，验证事实注入触发重新生成', async () => {
    await withApp(async ({ openCanvas, chat }) => {
      await openCanvas()
      // 1. 选中第 3–4 步生成的生图节点，在 GenerationNodeInspector 中将提示词修改为「黑猫」
      await chat('我改了提示词，按新的再生成一次')
      // 2. 断言 mock LLM 请求中收到 @hua/facts 注入的 prompt 变更事实
      // 3. Agent 识别修改后再次调用 generate_image，同意审批并等待新图片回写
      // 4. 断言图片回放服务器收到「黑猫」请求，产出 draw-a-cat-step5-fact-injection.png 截图
    })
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
    expect(tasks).toHaveLength(count)
    expect(tasks.map(task => task.media)).toContain((await node.getByRole('img').first().getAttribute('src'))?.split('/').at(-1))
  } finally {
    db.close()
  }
}
