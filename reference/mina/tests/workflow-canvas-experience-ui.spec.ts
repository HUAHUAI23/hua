import { expect, test, type Page } from '@playwright/test'
import type { WorkflowCanvasNode } from '../packages/contracts/src/modules/canvas/canvas.schemas'

const nodes: WorkflowCanvasNode[] = [
  { id: 'section', type: 'node_group', position: { x: 100, y: 100 }, width: 760, height: 500,
    data: { nodeType: 'node_group', title: '资产', config: { section: { episodeId: 'episode', kind: 'episode_assets' } } } },
  { id: 'flow', type: 'flow_group', parentId: 'section', extent: 'parent', position: { x: 40, y: 70 }, width: 420, height: 320,
    data: { nodeType: 'flow_group', title: '角色', config: { assetIds: ['asset'] } } },
  { id: 'empty', type: 'image_generation', parentId: 'flow', extent: 'parent', position: { x: 40, y: 70 },
    data: { nodeType: 'image_generation', title: '未生成', mediaSlots: {}, config: {
      task: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: '', params: {}, media: {} },
    } } },
  { id: 'outside', type: 'text', position: { x: 920, y: 200 }, width: 280, height: 180,
    data: { nodeType: 'text', title: '组外内容', config: { text: '拖动分组时保持可见' } } },
]

const open = async (page: Page, theme: string, offscreenNodeCount = 0) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(theme => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina-theme', theme)
  }, theme)
  await page.routeWebSocket(/\/api\//, () => {})
  const graphNodes = [...nodes, ...Array.from({ length: offscreenNodeCount }, (_, index): WorkflowCanvasNode => ({
    ...nodes[2]!, id: `offscreen-${index}`, parentId: undefined, extent: undefined,
    position: { x: 8000 + index * 450, y: 100 },
  }))]
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/workflows/runtime-workflow') return route.fulfill({ json: {
      item: { id: 'runtime-workflow', accountId: 'account', name: 'Canvas', version: 1, nodes: graphNodes, edges: [],
        createdAt: '2026-10-21T00:00:00.000Z', updatedAt: '2026-10-21T00:00:00.000Z' },
      viewerRole: 'owner', nodeRuntime: [],
    } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/src/test-harnesses/canvas-runtime/index.html')
  await expect(page.getByRole('application')).toBeVisible({ timeout: 20_000 })
  if (offscreenNodeCount) {
    await page.evaluate(async () => {
      const modulePath = '/src/features/workflow-canvas/react-flow/canvas-viewport-focus.ts'
      const { focusCanvasNode } = await import(modulePath)
      focusCanvasNode('flow', { select: false })
    })
  } else {
    await page.keyboard.press('Shift+F')
  }
  await expect(page.locator('.react-flow__node[data-id="empty"]')).toBeVisible()
  await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme)
  await expect(page.getByRole('button', { name: '缩放比例', exact: true })).not.toHaveText('25%')
  await expect(page.locator('.mina-wc-flow-shell')).not.toHaveAttribute('data-viewport-moving', 'true')
  return errors
}

for (const count of [100, 500]) {
  test(`large canvas keeps visible previews mounted and offscreen nodes culled through drag (${count} offscreen nodes)`, async ({ page }) => {
    const errors = await open(page, 'light', count)
    const offscreen = page.locator('.react-flow__node[data-id^="offscreen-"]')
    await expect(offscreen).toHaveCount(0)
    const preview = await page.locator('[data-id="empty"] .mina-wc-node-placeholder').elementHandle()
    const header = page.locator('[data-id="flow"] .workflow-group-drag-handle')
    const box = (await header.boundingBox())!
    await page.mouse.move(box.x + 25, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + 45, box.y + box.height / 2 + 20, { steps: 10 })
    await expect(offscreen).toHaveCount(0)
    expect(await preview!.evaluate(el => el.isConnected)).toBe(true)
    await page.mouse.up()
    await expect(offscreen).toHaveCount(0)
    expect(await preview!.evaluate(el => el.isConnected)).toBe(true)
    expect(errors).toEqual([])
  })
}

for (const theme of ['light', 'dark']) {
  test(`group frames preserve content contrast on hover and selection (${theme})`, async ({ page }) => {
    const errors = await open(page, theme)
    const placeholder = page.locator('[data-id="empty"] .mina-wc-node-placeholder')
    const placeholderColor = await placeholder.evaluate(el => getComputedStyle(el).backgroundColor)
    for (const id of ['section', 'flow']) {
      const group = page.locator(`.react-flow__node[data-id="${id}"]`)
      const shell = group.locator('.mina-wc-group-node')
      const header = group.locator('.workflow-group-drag-handle')
      const before = await shell.evaluate(el => ({ background: getComputedStyle(el).backgroundColor, border: getComputedStyle(el).borderColor }))
      expect(before.background).toBe('rgba(0, 0, 0, 0)')
      await header.hover()
      await expect.poll(() => shell.evaluate(el => getComputedStyle(el).borderColor)).not.toBe(before.border)
      await expect(shell).toHaveCSS('background-color', before.background)
      await expect(placeholder).toHaveCSS('background-color', placeholderColor)
      const originalZ = await group.evaluate(el => getComputedStyle(el).zIndex)
      await header.click()
      await expect(shell).toHaveAttribute('data-selected', 'true')
      await expect(group).toHaveCSS('z-index', originalZ)
      await expect(shell).toHaveCSS('background-color', before.background)
      const z = await page.locator('.react-flow__node[data-id="outside"]').evaluate(el => Number(getComputedStyle(el).zIndex))
      expect(Number(originalZ)).toBeLessThan(z)
      await page.locator('.react-flow__pane').click({ position: { x: 40, y: 800 } })
    }
    await page.screenshot({ path: `test-results/canvas-group-frames-${theme}.png` })
    expect(errors).toEqual([])
  })

  test(`dragging a group over unrelated content preserves its surface and layer (${theme})`, async ({ page }) => {
    const errors = await open(page, theme)
    const group = page.locator('.react-flow__node[data-id="flow"]')
    const header = group.locator('.workflow-group-drag-handle')
    const outside = page.locator('.react-flow__node[data-id="outside"]')
    const outsideBox = (await outside.boundingBox())!
    const groupBox = (await group.boundingBox())!
    const headerBox = (await header.boundingBox())!
    await header.click()
    const start = { x: headerBox.x + 25, y: headerBox.y + headerBox.height / 2 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + outsideBox.x - groupBox.x, start.y + outsideBox.y - groupBox.y, { steps: 20 })
    await expect(group).toHaveClass(/dragging/)
    await page.screenshot({ path: `test-results/canvas-group-overlap-${theme}.png` })
    const groupZ = await group.evaluate(el => Number(getComputedStyle(el).zIndex))
    const outsideZ = await outside.evaluate(el => Number(getComputedStyle(el).zIndex))
    expect(groupZ).toBeLessThan(outsideZ)
    await expect(outside).toBeVisible()
    await expect(group.locator('.mina-wc-group-node')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(group.locator('.mina-wc-group-node')).toHaveCSS('box-shadow', 'none')
    await page.mouse.up()
    expect(errors).toEqual([])
  })
}
