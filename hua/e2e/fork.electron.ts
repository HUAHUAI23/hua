/** 产品桌面配置下的普通对话分支，厂商请求仅发送到本地回放服务。 */
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Page } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { openFirstSession, sendOrdinaryMessage, useChinese } from './helpers/creation.ts'
import { collectInvocations, createScriptedLlmServer } from './fixtures/three-shot-llm.ts'
import { THREE_SHOT_VIDEO_MODEL_KEY } from './fixtures/three-shot-video-chain.ts'

type Entry = '回复' | '侧栏'
const sourceName = '雾港漫游'
const draw = '画一只在雾港等船的橘猫'
const animate = '让橘猫转头看海'
const first = '写一份码头说明，在画布上添加码头'
const childEdit = '确认能看到码头说明，在画布上添加灯塔'
const parentEdit = '在画布上添加帆船'
const rows = (page: Page) => page.locator('[data-row-key^="session:"]')
const selected = (page: Page) => page.locator('[data-row-key^="session:"][aria-selected=true]')
const sourceLink = (page: Page) => page.getByRole('button', { name: /来自“.*”，点击返回原对话/ })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function startSession(page: Page) {
  await useChinese(page)
  const { input } = await openFirstSession(page)
  await expect(input).toBeFocused()
}

async function branch(page: Page, entry: Entry, reply: string) {
  const answer = page.locator('[data-chat-turn]').getByText(reply, { exact: true }).last()
  await expect(answer).toBeVisible()
  // 回复可见时，本轮操作栏可能尚未挂载。两个入口都等到该轮可以创建分支。
  const turn = await answer.evaluate(el => el.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn)
  if (!turn) throw new Error('回复没有所属轮次')
  const create = page.locator(`[data-turn-tail="${turn}"]`).getByRole('button', { name: '创建分支', exact: true })
  await expect(create).toBeEnabled()
  const original = await selected(page).getAttribute('data-row-key')
  if (!original) throw new Error('未选中原对话')
  if (entry === '回复') {
    await answer.hover()
    await create.click()
  } else {
    await selected(page).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '创建分支', exact: true }).click()
    await expect(rows(page)).toHaveCount(2)
    await rows(page).filter({ has: sourceLink(page) }).click()
  }
  await expect(selected(page)).not.toHaveAttribute('data-row-key', original)
  await expect(selected(page).getByRole('button', { name: /点击返回原对话/ })).toBeVisible()
  await expect(answer).toBeVisible()
  await expect(page.getByText('以上为继承的历史消息')).toBeVisible()
  return original
}

function accounting(home: string) {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    return db.prepare(`
      SELECT json_extract(t.origin_json, '$.initiator.sessionId') AS owner,
        u.session_id AS charged, COUNT(*) AS charges, d.session_id AS recipient, d.state AS delivery
      FROM gen_tasks t LEFT JOIN usage_records u ON u.task_id=t.id AND u.cost_ref IS NOT NULL
      LEFT JOIN gen_task_deliveries d ON d.task_id=t.id AND d.status_version=t.status_version
      GROUP BY t.id, u.session_id, d.session_id, d.state
    `).all()
  } finally {
    db.close()
  }
}

function llm({ apiKey }: { apiKey: string }) {
  return createScriptedLlmServer({ apiKey }, blocks => {
    if (blocks.some(block => block.text === '视频开始生成了吗？')) return '视频已提交。'
    const prompts = [first, childEdit, parentEdit, draw, animate]
    const start = blocks.findLastIndex(block => prompts.some(prompt => block.text === prompt))
    if (start < 0) return sourceName
    const prompt = blocks[start].text
    const calls = collectInvocations(blocks).filter(call => call.index > start)
    const failure = calls.find(call => call.failed)
    if (failure) return failure.text
    if (prompt === first && !calls.some(call => call.name === 'doc_create')) {
      return { name: 'doc_create', input: { title: '码头说明', kind: 'text', content: '码头在港口北侧' } }
    }
    if (prompt === childEdit) {
      const list = calls.find(call => call.name === 'doc_list')
      if (!list) return { name: 'doc_list', input: {} }
      if (!list.text.includes('码头说明')) return '分支中找不到码头说明'
    }
    const node = calls.find(call => call.name === 'canvas_add_nodes')
    if (prompt !== draw && prompt !== animate) {
      if (node) return '已添加' + prompt?.slice(-2)
      return { name: 'canvas_add_nodes', input: { nodes: [{ title: prompt?.slice(-2), text: prompt }] } }
    }
    const video = prompt === animate
    if (!calls.some(call => call.name === 'canvas_set_default')) return {
      name: 'canvas_set_default', input: { kind: video ? 'video' : 'image', model: video ? THREE_SHOT_VIDEO_MODEL_KEY : 'image/openai/gpt-image-1' },
    }
    if (!node) return { name: 'canvas_add_nodes', input: { nodes: [{
      nodeType: video ? 'video_generation' : 'image_generation', title: video ? '看海' : '橘猫',
      prompt, model: video ? THREE_SHOT_VIDEO_MODEL_KEY : 'image/openai/gpt-image-1',
    }] } }
    const name = video ? 'generate_video' : 'generate_image'
    if (!calls.some(call => call.name === name)) {
      const nodeId = /^([\da-f-]{36}) \[/m.exec(node.text)?.[1]
      if (!nodeId) throw new Error('没有返回生成节点')
      return { name, input: { nodeId } }
    }
    return video ? '视频已提交。' : '图片已提交。'
  })
}

for (const entry of ['回复', '侧栏'] as const) {
  test(entry + '创建分支保留普通对话，重启后能返回原对话', async () => {
    await withApp(async app => {
      const { page } = app
      await startSession(page)
      await sendOrdinaryMessage(page, '给港口短片起个名字')
      await expect(page.locator('[data-chat-turn]').getByText(sourceName, { exact: true }).last()).toBeVisible()
      const permissions = page.getByRole('button', { name: /^访问模式/ })
      await permissions.click()
      await expect(page.getByRole('menuitem', { name: '生成前问我' }).locator('svg')).toBeVisible()
      await page.getByRole('menuitem', { name: '直接生成' }).click()
      await permissions.click()
      await expect(page.getByRole('menuitem', { name: '直接生成' }).locator('svg')).toBeVisible()
      await page.keyboard.press('Escape')
      const original = await branch(page, entry, sourceName)
      await expect(page.getByText('给港口短片起个名字', { exact: true }).first()).toBeVisible()
      await permissions.click()
      await expect(page.getByRole('menuitem', { name: '生成前问我' }).locator('svg')).toBeVisible()
      await page.keyboard.press('Escape')
      await sourceLink(page).hover()
      await expect(page.getByRole('tooltip').filter({ hasText: '点击返回原对话' })).toBeVisible()
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath('source.png') })
      const restored = await app.restart()
      await rows(restored).filter({ has: sourceLink(restored) }).click()
      const divider = restored.getByText('以上为继承的历史消息')
      await expect(divider).toBeVisible()
      await sourceLink(restored).click()
      await expect(selected(restored)).toHaveAttribute('data-row-key', original)
      await expect(divider).toHaveCount(0)
      await expect(restored.getByText('给港口短片起个名字', { exact: true }).first()).toBeVisible()
    }, { llm })
  })

  test(entry + '创建分支后原对话和分支先后编辑同一张画布', async () => {
    await withApp(async ({ page }) => {
      await startSession(page)
      await sendOrdinaryMessage(page, first)
      await expect(page.getByText('已添加码头', { exact: true }).last()).toBeVisible()
      const nodes = page.locator('[data-canvas-surface] [data-node-id]')
      await button(page, '打开画布').click()
      await expect(nodes).toHaveCount(1)
      const pier = await nodes.first().getAttribute('data-node-id')
      await button(page, '关闭画布').click()
      const original = await branch(page, entry, '已添加码头')
      // 发送后的气泡无法反映输入瞬间的焦点和选区。
      const editor = page.locator('[data-ordinary=true] [data-composer-input][contenteditable=true]')
      const events = await editor.evaluateHandle(input => {
        const observed: string[] = []
        input.addEventListener('click', () => observed.push('click'), { once: true })
        input.addEventListener('beforeinput', () => {
          const selection = window.getSelection()
          if (input.matches(':focus') && selection?.isCollapsed && input.contains(selection.anchorNode)) {
            observed.push('beforeinput')
          }
        }, { once: true })
        return observed
      })
      await sendOrdinaryMessage(page, childEdit)
      expect(await events.jsonValue()).toEqual(['click', 'beforeinput'])
      await events.dispose()
      await expect(page.getByText('已添加灯塔', { exact: true }).last()).toBeVisible()
      await sourceLink(page).click()
      await expect(selected(page)).toHaveAttribute('data-row-key', original)
      await sendOrdinaryMessage(page, parentEdit)
      await expect(page.getByText('已添加帆船', { exact: true }).last()).toBeVisible()
      await button(page, '打开画布').click()
      await expect(nodes).toHaveCount(3)
      const ids = await nodes.evaluateAll(items => items.map(item => item.getAttribute('data-node-id')).sort())
      expect(ids).toContain(pier)
      await rows(page).filter({ has: sourceLink(page) }).click()
      await button(page, '打开画布').click()
      await expect(nodes).toHaveCount(3)
      expect(await nodes.evaluateAll(items => items.map(item => item.getAttribute('data-node-id')).sort())).toEqual(ids)
      await button(page, '适应视图').click()
      await expect(nodes.last()).toBeInViewport()
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath('shared.png') })
    }, { llm })
  })

  test(entry + '创建分支后保留图像与视频卡，跟随原任务完成且只提交一次', async () => {
    test.setTimeout(150_000)
    const gate = Promise.withResolvers<void>()
    await withApp(async app => {
      const { page, providerReplay } = app
      try {
        await app.resizeWindow(1440, 900)
        await startSession(page)
        await sendOrdinaryMessage(page, draw)
        await app.approveSpend()
        const image = page.locator('[data-card-kind="image"] figure img')
        await expect(image).toBeVisible()
        await sendOrdinaryMessage(page, animate)
        await app.approveSpend()
        const video = page.locator('[data-card-kind="video"]')
        await expect(video).toHaveAttribute('data-task-status', 'running')
        await expect(video.getByRole('button', { name: '取消任务' })).toBeVisible()
        const task = await video.getAttribute('data-task-id')
        if (!task) throw new Error('视频任务无编号')
        // 后台生成提交轮只有工具卡。让下一轮产生可用于创建分支的文字回复。
        await sendOrdinaryMessage(page, '视频开始生成了吗？')
        const original = await branch(page, entry, '视频已提交。')
        await expect(video).toHaveAttribute('data-task-id', task)
        await expect(video.getByText('原对话的任务')).toBeVisible()
        await expect(video).toHaveAttribute('data-task-status', 'running')
        await expect(video.getByRole('button', { name: '取消任务' })).toHaveCount(0)
        await page.screenshot({ animations: 'disabled', path: test.info().outputPath('running.png') })
        gate.resolve()
        await expect(video.locator('figure video')).toBeVisible()
        await expect.poll(() => image.evaluate(el => el instanceof HTMLImageElement && el.naturalWidth > 0)).toBe(true)
        await page.screenshot({ animations: 'disabled', path: test.info().outputPath('completed.png') })
        await sourceLink(page).click()
        await expect(selected(page)).toHaveAttribute('data-row-key', original)
        await expect(video).toHaveAttribute('data-task-id', task)
        await expect(video).toHaveAttribute('data-task-status', 'succeeded')
        expect(providerReplay!.imageRequests).toHaveLength(1)
        expect(providerReplay!.videoRequests).toHaveLength(1)
        const owner = original.slice('session:'.length)
        const record = { owner, charged: owner, charges: 1, recipient: owner, delivery: 'delivered' }
        await expect.poll(() => accounting(app.home)).toEqual([record, record])
      } finally {
        gate.resolve()
      }
    }, { llm, mediaImport: true, asyncProviders: { videoPollsBeforeSuccess: 1, beforeVideoPoll: () => gate.promise } })
  })
}
