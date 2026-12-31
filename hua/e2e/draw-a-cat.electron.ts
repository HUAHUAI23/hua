import { DatabaseSync } from 'node:sqlite'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Locator } from 'playwright/test'
import { ask, catServer, draw, orange, place, redraw, selection } from './cat-script.ts'
import { withApp } from './fixtures.ts'

test.describe('「画一只猫」演示脚本（第 1–8 步）', () => {
  test('第 1–2 步：配置 mock BYOK 后新建画布，左侧对话与右侧画布并排展示', async () => {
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
      await expect(page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]')).toBeVisible()

      const surfaceBox = await surface.boundingBox()
      const conversationBox = await conversation.boundingBox()
      expect(surfaceBox).not.toBeNull()
      expect(conversationBox).not.toBeNull()
      if (surfaceBox && conversationBox) {
        expect(surfaceBox.width).toBeGreaterThan(0)
        expect(conversationBox.width).toBeGreaterThan(0)
        expect(conversationBox.x + conversationBox.width).toBeLessThanOrEqual(surfaceBox.x + 24)
      }

      await page.screenshot({ path: test.info().outputPath('draw-a-cat-step1-2-layout.png') })
    })
  })

  test('第 3–5 步：Agent 生图、卡片定位与按提示词变更重新生成', async () => {
    const gate = Promise.withResolvers<void>()
    await withApp(async ({ openCanvas, chat, page, home, requests, resizeWindow }) => {
      await resizeWindow(1440, 900)
      await openCanvas()
      const node = page.locator('.react-flow__node-image_generation')
      const approve = page.getByRole('button', { name: /Allow once|允许一次/ })
      try {
        await chat(ask)
        await expect(page.getByText(selection, { exact: true })).toBeVisible()
        await expect(approve).toHaveCount(0)
        expect(requests).toHaveLength(0)
        await chat(draw)
        await expect(node.locator('[data-author="agent"]')).toBeVisible()
        await page.screenshot({ path: test.info().outputPath('agent-badge.png') })
        const approval = page.locator('[data-approval-card="interactive"]')
        await expect(approval).toContainText('GPT image 1 · 1024x1024 · 1:1')
        await expect(approval.getByText(/GPT image 1/)).toHaveCount(1)
        await expect(approval.getByText(/1024x1024/)).toHaveCount(1)
        await expect(page.getByText('用 GPT image 1 生成 1 张 1024x1024（1:1）图片，预计 0.042 USD。', { exact: true })).toBeVisible()
        expect(requests).toHaveLength(0)
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme })
          await expect(page.locator('body')).toHaveCSS('background-color',
            colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
          await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`approval-${colorScheme}.png`) })
        }
        await approve.click()
        await expect(node.locator('[data-run-status="submitting"], [data-run-status="running"]').first()).toBeVisible()
        await node.click({ position: { x: 20, y: 20 } })
        const composer = page.getByTestId('generation-composer')
        const submitted = composer.locator('[data-submission]')
        await expect(submitted).toContainText(orange)
        await expect(composer.locator('textarea, [data-action="reference-agent"], button:disabled')).toHaveCount(0)
        await expect(composer.getByTestId('node-cancel-button')).toBeVisible()
        await expect(submitted).toContainText('1024x1024')
        await expect(submitted).toContainText(/服务 openai|Service openai/i)
        await submitted.getByRole('button').click()
        await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(orange)
        await expect(page.locator('[data-card-kind="image"] > div > span > small').first()).toContainText(/openai/i)
        const details = page.locator('[data-card-kind="image"] details').filter({ has: page.locator('[data-submission]') })
        await details.locator('summary').click()
        await expect(details.locator('[data-submission]')).toContainText(orange)
        await expect(details.locator('[data-submission]')).toContainText('1024x1024')
        await expect(details.locator('[data-submission]')).toContainText(/服务 openai|Service openai/i)
        await page.screenshot({ path: test.info().outputPath('running.png') })
        await page.getByRole('button', { name: /^(Generating|生成中) 1$/ }).click()
        await expect(page.locator('li[data-task-id]')).toHaveCount(1)
        await expect(page.getByText(/Generation task [0-9a-f-]+/i)).toHaveCount(0)
        for (const colorScheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme })
          await expect(page.locator('body')).toHaveCSS('background-color',
            colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
          await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`queue-${colorScheme}.png`) })
        }
        await page.getByRole('button', { name: /Close task list|关闭任务列表/ }).click()
        // 助手的生成任务只在任务入口计数，对话的「后台任务」不重复列出。
        await expect(page.getByText(/Background jobs|后台任务/)).toHaveCount(0)
        await expect(page.getByRole('button', { name: /Background jobs|后台任务/ })).toHaveCount(0)
      } finally {
        gate.resolve()
      }
      await completed(node, home, 'agent', 1)
      const cards = page.locator('[data-card-kind="image"][data-task-status="succeeded"]')
      await expect(cards).toHaveCount(1)
      await expect(page.getByText('橘猫已生成', { exact: true })).toBeVisible()
      await expect(page.locator('button[data-turn-process="2"]')).toHaveAttribute('aria-expanded', 'false')
      await expect(cards.locator('figure img')).toBeVisible()
      await cards.getByRole('button', { name: /View on canvas|在画布中查看/ }).click()
      await expect(node).toHaveClass(/selected/)
      const badge = node.locator('button[data-author="agent"]')
      await badge.hover()
      await expect(page.getByRole('tooltip')).toContainText(/ · /)
      const version = await node.locator('[data-node-version]').boundingBox()
      expect(version!.x + version!.width).toBeLessThanOrEqual((await badge.boundingBox())!.x)
      await page.screenshot({ path: test.info().outputPath('agent.png') })
      await badge.click()
      await expect(page.locator('[data-conversation-located=true]')).toBeVisible()
      await page.getByTestId('generation-composer').getByRole('textbox', { name: /Prompt|提示词/ }).fill('黑猫')
      await expect(page.getByTestId('generation-composer').getByRole('textbox', { name: /Prompt|提示词/ })).toHaveValue('黑猫')
      await expect(cards.locator('[data-submission]')).toContainText(orange)
      await page.getByRole('textbox', { name: /Message or run a task|发消息或创建任务/ }).fill(redraw)
      await page.getByRole('button', { name: /Send message|发送消息/ }).click()
      await approve.click()
      await expect(page.getByText('黑猫已生成', { exact: true })).toBeVisible()
      await expect(cards).toHaveCount(2)
      await completed(node, home, 'agent', 2)
      await expect(page.getByText(selection, { exact: true })).toHaveCount(1)
      expect(requests).toMatchObject([{ prompt: orange, size: '1024x1024' }, { prompt: '黑猫', size: '1024x1024' }])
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
      await page.getByRole('button', { name: /^(Generate|生成)$/ }).click()
      await completed(node, home, 'person', 1)
      expect(requests).toMatchObject([{ prompt: '画一只猫' }])
      await page.screenshot({ path: test.info().outputPath('manual.png') })
    })
  })

  test('第 7 步：生成任务进行中关闭应用并重启，任务对账完成、图片回写节点且唤醒 Agent 会话', async () => {
    const polling = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    await withApp(async ({ openCanvas, reopenCanvas, chat, restart, page, home, requests }) => {
      try {
        await openCanvas()
        const node = page.locator('.react-flow__node-image_generation')
        const approve = page.getByRole('button', { name: /Allow once|允许一次/ })
        await chat(draw)
        await expect(node.locator('[data-author="agent"]')).toBeVisible()
        await approve.click()
        await polling.promise
        await expect(node.locator('[data-run-status="running"]').first()).toBeVisible()
        await expect(page.getByText('橘猫已生成', { exact: true })).toHaveCount(0)

        const beforeDb = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
        try {
          const pending = beforeDb.prepare('SELECT status FROM gen_tasks').all()
          expect(pending).toEqual([{ status: 'running' }])
        } finally {
          beforeDb.close()
        }

        const page2 = await restart()
        gate.resolve()
        await reopenCanvas()

        const recoveredNode = page2.locator('.react-flow__node-image_generation')
        await completed(recoveredNode, home, 'agent', 1)
        await expect(page2.getByText('橘猫已生成', { exact: true })).toBeVisible()
        expect(requests).toMatchObject([{ prompt: orange }])

        const afterDb = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
        try {
          const deliveries = afterDb.prepare('SELECT state FROM gen_task_deliveries').all()
          expect(deliveries).toEqual([{ state: 'delivered' }])
        } finally {
          afterDb.close()
        }

        await page2.screenshot({ path: test.info().outputPath('restart-recovered.png') })
      } finally {
        polling.resolve()
        gate.resolve()
      }
    }, {
      llm: catServer,
      asyncImage: true,
      beforePoll: async () => {
        polling.resolve()
        await gate.promise
      },
    })
  })

  test('第 8 步：人与 Agent 分别撤销和重做，恢复原节点与作者标记', async () => {
    await withApp(async ({ openCanvas, chat, page }) => {
      await openCanvas()
      const nodes = page.locator('.react-flow__node-image_generation')
      await chat(place)
      await expect(nodes).toHaveCount(1)
      await expect(nodes.locator('[data-author="agent"]')).toBeVisible()
      await expect(page.getByText('已添加生图节点', { exact: true })).toBeVisible()

      const agentNodeId = await nodes.getAttribute('data-id')
      expect(agentNodeId).toBeTruthy()

      // 画布快捷键只操作当前连接的历史。
      await page.getByRole('button', { name: /New node|新建节点/ }).click()
      await page.getByRole('menuitem', { name: /Generate image|生成图片/ }).click()
      await expect(nodes).toHaveCount(2)
      await page.keyboard.press('ControlOrMeta+z')
      await expect(nodes).toHaveCount(1)
      await expect(nodes).toHaveAttribute('data-id', agentNodeId!)
      await page.keyboard.press('ControlOrMeta+Shift+z')
      await expect(nodes).toHaveCount(2)
      await page.keyboard.press('ControlOrMeta+z')
      await expect(nodes).toHaveCount(1)
      await expect(nodes.locator('[data-author="agent"]')).toBeVisible()

      // 展开工具过程并撤销 Agent 添加的节点。
      const turnToggle = page.locator('button[data-turn-process][aria-expanded="false"]').first()
      if (await turnToggle.count()) await turnToggle.click()
      const agentCard = page.locator('section[data-call-id]').first()
      const stepActivity = page.locator('[data-step-process]').filter({ has: agentCard }).locator('button[data-process-activity]')
      if (await stepActivity.count()) await stepActivity.click()
      const undoButton = agentCard.getByRole('button', { name: /^(Undo this change|撤销这次修改)$/ })
      await expect(undoButton).toBeEnabled()
      await undoButton.click()

      await expect(nodes).toHaveCount(0)
      await expect(agentCard.getByRole('status')).toContainText(/Already undone|已撤销/)
      const redoButton = agentCard.getByRole('button', { name: /^(Redo|重做)$/ })
      await expect(redoButton).toBeEnabled()
      await page.screenshot({ path: test.info().outputPath('agent-undo.png') })
      await redoButton.click()
      await expect(nodes).toHaveCount(1)
      await expect(nodes).toHaveAttribute('data-id', agentNodeId!)
      await expect(nodes.locator('[data-author="agent"]')).toBeVisible()
      await expect(undoButton).toBeEnabled()
      await page.screenshot({ path: test.info().outputPath('agent-redo.png') })
    }, { llm: catServer })
  })
})

async function completed(node: Locator, home: string, author: 'person' | 'agent', count: number) {
  if (count > 1) await expect(node.getByTestId(/^version-select-/)).toHaveCount(count)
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
