import { expect, test, type Page } from '@playwright/test'
import type { WorkflowCanvasNode } from '../packages/contracts/src/modules/canvas/canvas.schemas'
import type { Workflow } from '../packages/contracts/src/modules/workflows/workflow.schemas'

const at = new Date(Date.UTC(2026, 9, 3, 10, 0, 0)).toISOString()
const seedance = { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128' } as const
const videoNode = (id: string, x: number, durationSeconds: number): WorkflowCanvasNode => ({
  id, type: 'video_generation', position: { x, y: 120 },
  data: { nodeType: 'video_generation', title: id, mediaSlots: {}, config: { task: {
    ...seedance, prompt: `Shot ${id}`, media: {},
    params: { durationSeconds, generateAudio: true, ratio: '16:9', resolution: '720p', returnLastFrame: false, webSearch: false },
  } } },
})
const workflow: Workflow = {
  id: 'runtime-workflow', accountId: 'account', name: 'Switch', version: 1, createdAt: at, updatedAt: at, edges: [],
  nodes: [videoNode('node-a', 80, 10), videoNode('node-b', 520, 12)],
}

const open = async (page: Page) => {
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/workflows/runtime-workflow') return route.fulfill({ json: { item: workflow, viewerRole: 'owner', nodeRuntime: [] } })
    if (path === '/api/tasks/models') return route.fulfill({ json: { items: [{
      ...seedance, billingMode: 'platform_credit', displayName: 'Seedance 2.0', capabilities: {}, available: true,
    }] } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/src/test-harnesses/canvas-runtime/index.html')
}
const nodeDuration = async (page: Page, id: string) =>
  JSON.parse(await page.getByTestId('canvas-nodes').textContent() ?? '[]')
    .find((node: WorkflowCanvasNode) => node.id === id)?.data.config.task.params.durationSeconds

test('switching the selected video node reseeds every dock field from the new node', async ({ page }) => {
  await open(page)
  const duration = page.getByRole('spinbutton', { name: /时长|Duration/ })
  for (const [id, expected] of [['node-a', '10'], ['node-b', '12'], ['node-a', '10'], ['node-b', '12']] as const) {
    await page.locator(`.react-flow__node[data-id="${id}"]`).click()
    await expect(duration).toHaveValue(expected)
  }
  // Editing the field after a switch must land on the selected node, never the previous one.
  await duration.fill('7')
  await expect.poll(() => nodeDuration(page, 'node-b')).toBe(7)
  expect(await nodeDuration(page, 'node-a')).toBe(10)
})
