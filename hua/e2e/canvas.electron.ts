import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { recording } from '../packages/generation/generation-openai-images/tests/fixtures/images.ts'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'

test('启动桌面应用并新建画布', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    await expect(page.getByText(/Add an image or text node to begin|添加生图或文本节点以开始创作/)).toBeVisible()
  })
})

test('画布首条消息由本地模型回放', async () => {
  await withApp(async ({ openCanvas, chat, page }) => {
    await openCanvas()
    await chat('你好')
    await expect(page.getByText(/已在画布上添加文本节点「(Untitled canvas 1|未命名画布 1)」。/)).toBeVisible()
  })
})

test('菜单新建生图节点可撤销，预览重新打开后保留同一节点', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await page.screenshot({ path: test.info().outputPath('menu.png') })
    await page.getByRole('menuitem', { name: /Generate image|生成图片/ }).click()
    const nodes = page.locator('.react-flow__node-image_generation')
    await expect(nodes).toHaveCount(1)
    await page.getByRole('button', { name: /Undo creation|撤销新建/ }).click()
    await expect(nodes).toHaveCount(0)
    const preview = page.getByRole('button', { name: /Node preview|节点预览/ })
    await preview.click()
    await expect(nodes).toHaveCount(1)
    const id = await nodes.getAttribute('data-id')
    await page.getByRole('dialog', { name: /Node preview|节点预览/ }).getByRole('button', { name: /^(Close|关闭)$/ }).click()
    await preview.click()
    await expect(nodes).toHaveCount(1)
    expect(await nodes.getAttribute('data-id')).toBe(id)
    await page.getByRole('button', { name: /^(Generate image|生成图片)$/ }).click()
    await expect(nodes).toHaveCount(2)
  })
})

test('手动运行生图节点后显示已入库的图片', async () => {
  await withApp(async ({ openCanvas, page, requests, home, waitForNode }) => {
    await openCanvas()
    await page.getByRole('button', { name: /Node preview|节点预览/ }).click()
    await page.getByLabel(/^(Prompt|提示词)$/).fill('画一只猫')
    const card = await waitForNode('画一只猫')
    await page.screenshot({ path: test.info().outputPath('prompt.png') })
    await page.getByRole('button', { name: /^(Run|运行)$/ }).click()
    await expect(card).toContainText(/Completed|已完成/)
    const image = card.getByRole('img')
    await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    const bar = await page.locator('[data-canvas-selection-bar]').boundingBox()
    const zoom = await page.getByRole('button', { name: /Zoom out|缩小/ }).boundingBox()
    expect(bar && zoom && bar.y + bar.height <= zoom.y).toBe(true)
    await page.screenshot({ path: test.info().outputPath('result.png') })
    expect(requests).toEqual([recording.request.body])
    const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      const tasks = db.prepare(`SELECT t.status, json_extract(t.origin_json, '$.initiator.author') AS author,
        json_extract(t.origin_json, '$.nodeId') AS node, r.media_id AS media, m.purpose
        FROM gen_tasks t JOIN gen_task_resources r ON t.id = r.task_id JOIN media_objects m ON m.id = r.media_id`).all()
      expect(tasks).toEqual([{
        status: 'succeeded', author: 'person', node: await card.getAttribute('data-id'),
        media: (await image.getAttribute('src'))?.split('/').at(-1), purpose: 'generation_output',
      }])
    } finally {
      db.close()
    }
  })
})

test('右键、双击空白处与「新建节点」按钮打开同一新建菜单，并在点击处新建各类节点', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    const pane = page.locator('.react-flow__pane')
    const menu = page.getByRole('menu', { name: /New node|新建节点/ })
    const items = menu.getByRole('menuitem')
    const kinds = ['image_generation', 'video_generation', 'local_upload', 'text', 'node_group', 'flow_group']
    const box = await pane.boundingBox()
    if (!box) throw new Error('canvas pane is not visible')
    const point = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy })
    const expectCenteredAt = async (selector: string, at: { x: number; y: number }) => {
      const node = page.locator(selector)
      await expect(node).toHaveCount(1)
      const rect = await node.boundingBox()
      expect(rect && Math.abs(rect.x + rect.width / 2 - at.x)).toBeLessThan(48)
      expect(rect && Math.abs(rect.y + rect.height / 2 - at.y)).toBeLessThan(48)
    }

    const video = point(0.3, 0.35)
    await page.mouse.dblclick(video.x, video.y)
    await expect(items).toHaveCount(6)
    expect(await items.evaluateAll(elements => elements.map(element => element.getAttribute('data-node-kind')))).toEqual(kinds)
    const menuBox = await menu.boundingBox()
    expect(menuBox && Math.abs(menuBox.x - video.x) < 16 && menuBox.y <= video.y && video.y <= menuBox.y + menuBox.height).toBe(true)
    await page.screenshot({ path: test.info().outputPath('add-menu-double-click.png') })
    await menu.getByRole('menuitem', { name: /Generate video|生成视频/ }).click()
    await expect(menu).toBeHidden()
    await expectCenteredAt('.react-flow__node-video_generation', video)
    await expect(page.locator('.react-flow__node-video_generation.selected')).toHaveCount(1)

    // Selecting the new node opens its inspector on the right; clear the selection before using that side of the pane.
    await page.mouse.click(box.x + box.width * 0.04, box.y + box.height * 0.6)
    await expect(page.locator('.react-flow__node.selected')).toHaveCount(0)
    const text = point(0.7, 0.35)
    await page.mouse.click(text.x, text.y, { button: 'right' })
    await expect(items).toHaveCount(6)
    await menu.getByRole('menuitem', { name: /^(Text|文本)/ }).click()
    await expectCenteredAt('.react-flow__node-text', text)

    await page.getByRole('button', { name: /New node|新建节点/ }).click()
    await expect(items).toHaveCount(6)
    await menu.getByRole('menuitem', { name: /Local upload|本地上传/ }).click()
    await expect(page.locator('.react-flow__node-local_upload')).toHaveCount(1)

    const flow = point(0.3, 0.75)
    await page.mouse.dblclick(flow.x, flow.y)
    await menu.getByRole('menuitem', { name: /Flow group|流程组/ }).click()
    await expect(page.locator('.react-flow__node-flow_group')).toHaveCount(1)
    await expect(page.locator('.react-flow__node-image_generation')).toHaveCount(1)
    const group = point(0.7, 0.75)
    await page.mouse.dblclick(group.x, group.y)
    await menu.getByRole('menuitem', { name: /Node group|节点组/ }).click()
    await expect(page.locator('.react-flow__node-node_group')).toHaveCount(1)
    await expect(page.locator('.react-flow__node-text')).toHaveCount(2)
    // The selection bar covers the zoom controls, so the click is dispatched to the button directly.
    await page.getByRole('button', { name: /^(Fit view|适应视图)$/ }).dispatchEvent('click')
    await page.waitForTimeout(400)
    await page.screenshot({ path: test.info().outputPath('add-menu-created.png') })

    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator('.react-flow__node-node_group')).toHaveCount(0)
    await expect(page.locator('.react-flow__node-text')).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(page.locator('.react-flow__node-flow_group')).toHaveCount(0)
    await expect(page.locator('.react-flow__node-image_generation')).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(page.locator('.react-flow__node-flow_group')).toHaveCount(1)
  })
})
