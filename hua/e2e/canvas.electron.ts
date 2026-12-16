import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'

test('启动桌面应用并新建画布', async () => {
  await withApp(async ({ openCanvas, page }) => {
    await openCanvas()
    await expect(page.getByText(/Add a text node to begin|添加文本节点以开始创作/)).toBeVisible()
  })
})
