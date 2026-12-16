import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { recording } from '../packages/generation/generation-openai-images/tests/fixtures/images.ts'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'

test('启动桌面应用并新建画布', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    await expect(page.getByText(/Add a text node to begin|添加文本节点以开始创作/)).toBeVisible()
  })
})

test('画布首条消息由本地模型回放', async () => {
  await withApp(async ({ openCanvas, chat, page }) => {
    await openCanvas()
    await chat('你好')
    await expect(page.getByText('Hua mock reply', { exact: true })).toBeVisible()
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
