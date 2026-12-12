import { expect, test, type Page } from '@playwright/test'

interface Frame { id: string; parentId?: string; position: { x: number; y: number }; width: number; height: number }
const state = async (page: Page, kind = 'document'): Promise<Frame[]> => JSON.parse(await page.locator(`#${kind}-state`).textContent() ?? '[]')
const absolute = (nodes: Frame[], id: string): { x: number; y: number } => {
  const node = nodes.find((item) => item.id === id)!
  const parent = node.parentId ? absolute(nodes, node.parentId) : { x: 0, y: 0 }
  return { x: parent.x + node.position.x, y: parent.y + node.position.y }
}

for (const [nodeId, delta] of [
  ['dragged', { x: -180, y: 0 }], ['dragged', { x: 460, y: 0 }],
  ['dragged', { x: 0, y: -190 }], ['dragged', { x: 0, y: 330 }],
  ['section-child', { x: -160, y: 0 }], ['flow', { x: 0, y: 240 }],
] as const) {
  test(`${nodeId} drag ${delta.x}/${delta.y} expands groups live and undo restores all frames`, async ({ page }) => {
    await page.goto('/src/test-harnesses/canvas/index.html')
    const target = page.locator(`.react-flow__node[data-id="${nodeId}"]`)
    await expect(target).toBeVisible()
    const before = await state(page)
    const box = (await target.boundingBox())!
    const start = { x: box.x + 60, y: box.y + 20 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + delta.x, start.y + delta.y, { steps: 20 })
    await expect.poll(async () => absolute(await state(page, 'render'), nodeId)).toEqual({
      x: absolute(before, nodeId).x + delta.x, y: absolute(before, nodeId).y + delta.y,
    })
    const during = await state(page, 'render')
    const section = during.find((node) => node.id === 'section')!
    const previousSection = before.find((node) => node.id === 'section')!
    expect(section.width > previousSection.width || section.height > previousSection.height).toBe(true)
    expect(absolute(during, nodeId).x).toBeCloseTo(absolute(before, nodeId).x + delta.x, 0)
    expect(absolute(during, nodeId).y).toBeCloseTo(absolute(before, nodeId).y + delta.y, 0)
    if (nodeId !== 'flow') expect(absolute(during, 'sibling')).toEqual(absolute(before, 'sibling'))
    expect(await state(page)).toEqual(before)
    await page.mouse.up()
    await expect.poll(async () => absolute(await state(page), nodeId)).toEqual(absolute(during, nodeId))
    const saved = await state(page)
    await page.getByRole('button', { name: 'Reload projection' }).click()
    expect(absolute(await state(page, 'render'), nodeId)).toEqual(absolute(saved, nodeId))
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    expect(await state(page)).toEqual(before)
  })
}

test('focused canvas places outside clicks and AI plan roots inside the current group', async ({ page }) => {
  await page.goto('/src/test-harnesses/canvas/index.html')
  await page.getByRole('button', { name: 'Focus section' }).click()
  await page.getByRole('button', { name: 'Insert outside' }).click()
  await page.getByRole('button', { name: 'Insert AI plan' }).click()
  const nodes = await state(page)
  expect(nodes.find((node) => node.id === 'ai-flow')!.parentId).toBe('section')
  expect(nodes.find((node) => node.id === 'ai-child')!.parentId).toBe('ai-flow')
  const added = nodes.find((node) => !['section', 'flow', 'dragged', 'sibling', 'section-child', 'ai-flow', 'ai-child'].includes(node.id))!
  expect(added.parentId).toBe('section')
  expect(added.position.x).toBeGreaterThanOrEqual(28)
  expect(added.position.y).toBeGreaterThanOrEqual(56)
})

for (const focused of [false, true]) {
  test(`moving a group within its current parent persists (${focused ? 'focused' : 'full'} canvas)`, async ({ page }) => {
    await page.goto('/src/test-harnesses/canvas/index.html')
    if (focused) await page.getByRole('button', { name: 'Focus section' }).click()
    const target = page.locator('.react-flow__node[data-id="flow"] .workflow-group-drag-handle')
    await expect(target).toBeVisible()
    const before = await state(page)
    const box = (await target.boundingBox())!
    const start = { x: box.x + 60, y: box.y + 15 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(start.x + 20, start.y + 20, { steps: 10 })
    const during = await state(page, 'render')
    expect(absolute(during, 'flow')).toEqual({
      x: absolute(before, 'flow').x + 20, y: absolute(before, 'flow').y + 20,
    })
    expect(await state(page)).toEqual(before)
    await page.mouse.up()
    await expect.poll(async () => absolute(await state(page), 'flow')).toEqual(absolute(during, 'flow'))
    await page.getByRole('button', { name: 'Reload projection' }).click()
    expect(absolute(await state(page, 'render'), 'flow')).toEqual(absolute(during, 'flow'))
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    expect(await state(page)).toEqual(before)
  })
}
