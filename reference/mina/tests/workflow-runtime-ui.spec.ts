import { expect, test, type Page } from '@playwright/test'
import type { WorkflowCanvasNode } from '../packages/contracts/src/modules/canvas/canvas.schemas'
import type { Task, TaskKind } from '../packages/contracts/src/modules/tasks/task.schemas'
import type { Workflow, WorkflowRun } from '../packages/contracts/src/modules/workflows/workflow.schemas'
import { asset } from '../apps/web/src/test-harnesses/episode-production/fixtures'

const at = (seconds: number) => new Date(Date.UTC(2026, 8, 9, 10, 0, seconds)).toISOString()
const outputUrl = (id: string) => `https://fixtures.example/${id}.png`
const task = (index: number, kind: TaskKind, phase: number, bindAsset = false): Task => ({
  id: `task-${index}`, accountId: 'account', kind, mode: 'async', provider: 'dev', model: `dev-${kind}`,
  config: { kind, provider: 'dev', model: `dev-${kind}`, prompt: 'A quiet courtyard', params: {}, media: {} },
  cost: { estimatedCost: 1, usage: { metric: 'image', amount: 1 } },
  status: index <= phase ? 'succeeded' : 'running', createdAt: at(index), updatedAt: at(index <= phase ? index + 5 : index),
  ...(index <= phase ? { output: { resources: [{
    id: `output-${index}`, index: 0, kind: kind === 'image_generation' ? 'image' : 'video',
    role: kind === 'image_generation' ? 'generated_image' : 'generated_video', url: outputUrl(`output-${index}`),
    ...(bindAsset && index === 3 ? { mediaObjectId: 'media' } : {}),
  }] } } : {}),
})
const workflow = (kind: TaskKind, bindAsset = false): Workflow => ({
  id: 'runtime-workflow', accountId: 'account', name: 'Runtime', version: 1, createdAt: at(0), updatedAt: at(0), edges: [],
  nodes: [{ id: 'flow', type: 'flow_group', position: { x: 100, y: 140 }, width: 1060, height: 440,
    data: { nodeType: 'flow_group', title: '本组', config: {} } },
  ...[1, 2, 3].map((index): WorkflowCanvasNode => ({
    id: `node-${index}`, type: kind, parentId: 'flow', extent: 'parent', position: { x: 30 + (index - 1) * 345, y: 70 },
    data: { nodeType: kind, title: `第 ${index} 步`, config: {
      task: task(index, kind, 0).config,
      ...(bindAsset && index === 3 ? { assetBinding: { storyAssetId: 'asset', refKey: 'char_linfeng', variantId: 'variant' } } : {}),
    }, mediaSlots: {} },
  }))],
})
const run = (kind: TaskKind, phase: number): WorkflowRun => ({
  id: 'run', workflowId: 'runtime-workflow', accountId: 'account', workflowVersion: 1,
  selectedNodeId: 'flow', scopeGroupNodeId: 'flow', runMode: 'flow_group',
  snapshotNodes: workflow(kind).nodes, snapshotEdges: [], createdAt: at(0), updatedAt: at(phase + 5),
  status: phase === 3 ? 'succeeded' : 'running',
  nodeStates: Object.fromEntries([1, 2, 3].map(index => [
    `node-${index}`, index > phase + 1 ? { status: 'pending' } : {
      taskId: `task-${index}`, status: index <= phase ? 'succeeded' : 'running', startedAt: at(index),
      ...(index <= phase ? { completedAt: at(index + 5), output: task(index, kind, phase).output } : {}),
    },
  ])),
})

const facts = async (page: Page) => JSON.parse(await page.getByTestId('runtime-facts').textContent() ?? '{}')
const open = async (page: Page, kind: TaskKind, bindAsset = false) => {
  const errors: string[] = []
  let phase = 0
  const taskReads: string[] = []
  let bindingCount = 0
  let storedAssetImages = 0
  let emitAssetChange = () => {}
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  page.on('pageerror', error => errors.push(error.message))
  // Keep both sockets connected but deliver no task events: HTTP polling must recover on its own.
  await page.routeWebSocket(/\/api\//, socket => {
    if (socket.url().includes('/events')) emitAssetChange = () => socket.send(JSON.stringify({
      id: `asset-change-${phase}`, workflowId: 'runtime-workflow', accountId: 'account', createdAt: at(phase + 10),
      type: 'workflow.story-assets.changed', payload: { assetId: 'asset', scope: { type: 'project', id: 'project' } },
    }))
  })
  await page.route('https://fixtures.example/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#a7c8b0"/></svg>' }))
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/workflows/runtime-workflow') return route.fulfill({ json: { item: workflow(kind, bindAsset), viewerRole: 'owner', nodeRuntime: [{
      nodeId: 'node-1', latestTaskId: 'task-1', latestTaskCreatedAt: at(1), status: 'running', statusUpdatedAt: at(1),
    }] } })
    if (path.endsWith('/runs')) return route.fulfill({ json: { items: [run(kind, phase)] } })
    if (path.startsWith('/api/tasks/task-')) {
      const id = path.split('/').at(-1)!
      taskReads.push(id)
      return route.fulfill({ json: { item: task(Number(id.split('-')[1]), kind, phase, bindAsset) } })
    }
    if (path === '/api/story-assets/asset/images' && route.request().method() === 'POST') {
      bindingCount += 1
      return route.fulfill({ json: { item: asset.asset } })
    }
    if (path === '/api/episodes/episode/assets') return route.fulfill({ json: { items: bindAsset ? [{ ...asset, asset: { ...asset.asset, images: storedAssetImages ? asset.asset.images : [] } }] : [] } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/src/test-harnesses/canvas-runtime/index.html')
  return { errors, taskReads, bindingCount: () => bindingCount, advance: (next: number) => { phase = next }, syncAsset: () => { storedAssetImages = 1; emitAssetChange() } }
}

for (const kind of ['image_generation', 'video_generation'] as const) {
  test(`${kind}: polling discovers downstream tasks and their outputs when realtime events are missing`, async ({ page }) => {
    const { advance, errors, taskReads } = await open(page, kind)
    await expect(page.locator('.react-flow__attribution')).toHaveCount(0)
    await expect.poll(() => facts(page).then(value => value['node-1']?.status)).toBe('running')
    advance(1)
    await expect.poll(() => facts(page).then(value => value['node-2']?.latestTaskId)).toBe('task-2')
    await expect.poll(() => taskReads.includes('task-2')).toBe(true)
    advance(3)
    await expect.poll(() => facts(page).then(value => [1, 2, 3].map(index => value[`node-${index}`]?.status))).toEqual(['succeeded', 'succeeded', 'succeeded'])
    for (const index of [1, 2, 3]) {
      const node = page.locator(`.react-flow__node[data-id="node-${index}"]`)
      await expect(node.getByText('生成中…', { exact: true })).toHaveCount(0)
      if (kind === 'image_generation') await expect(node.locator('img.mina-wc-node-media')).toHaveAttribute('src', outputUrl(`output-${index}`))
      else await expect(node.getByRole('button', { name: '播放视频', exact: true })).toBeVisible()
    }
    await page.screenshot({ path: `test-results/runtime-${kind}.png` })
    expect(errors).toEqual([])
  })
}

test('off-screen completed assets refresh silently from server synchronization events', async ({ page }) => {
  const { advance, syncAsset, bindingCount, errors } = await open(page, 'image_generation', true)
  await expect.poll(() => facts(page).then(value => value['node-1']?.status)).toBe('running')
  await expect(page.getByTestId('asset-images')).toHaveText('0')
  await page.mouse.move(80, 400)
  await page.mouse.wheel(0, 6000)
  await expect(page.locator('.react-flow__node[data-id="node-3"]')).not.toBeInViewport()
  advance(3)
  await expect.poll(() => facts(page).then(value => value['node-3']?.status)).toBe('succeeded')
  syncAsset()
  await expect(page.getByTestId('asset-images')).toHaveText('1')
  expect(bindingCount()).toBe(0)
  const nodes = JSON.parse(await page.getByTestId('canvas-nodes').textContent() ?? '[]')
  expect(nodes.find((node: WorkflowCanvasNode) => node.id === 'node-3').data.config.assetBinding.storyAssetId).toBe('asset')
  expect(errors).toEqual([])
})

test('the group menu explains both execution modes and switching does not start generation', async ({ page }) => {
  const { advance, errors } = await open(page, 'image_generation')
  const writes: string[] = []
  page.on('request', request => { if (request.method() === 'POST') writes.push(request.url()) })
  await page.locator('.react-flow__node[data-id="flow"] .workflow-group-drag-handle').click()
  await page.getByRole('button', { name: '运行方式：按连线运行', exact: true }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByText('运行本组：只运行当前框内的节点，按连线从起点执行到终点。运行到某个节点时，会先完成本组内它依赖的步骤。')).toBeVisible()
  await expect(menu.getByRole('menuitemradio', { name: /^单独运行/ })).toBeDisabled()
  await expect(menu.getByText('本组正在运行，完成后可以切换运行方式。')).toBeVisible()
  await page.keyboard.press('Escape')
  advance(3)
  await expect.poll(() => facts(page).then(value => value['node-3']?.status)).toBe('succeeded')
  await page.getByRole('button', { name: '运行方式：按连线运行', exact: true }).click()
  await expect(menu.getByRole('menuitemradio', { name: /^按连线运行/ })).toBeChecked()
  await page.screenshot({ path: 'test-results/group-run-mode.png' })
  await menu.getByRole('menuitemradio', { name: /^单独运行/ }).click()
  await expect(page.getByRole('button', { name: '运行方式：单独运行', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '运行方式：单独运行', exact: true }).click()
  await expect(menu.getByRole('menuitemradio', { name: /^单独运行/ })).toBeChecked()
  await menu.getByRole('menuitemradio', { name: /^按连线运行/ }).click()
  await expect(page.getByRole('button', { name: '运行本组', exact: true })).toBeVisible()
  expect(writes).toEqual([])
  expect(errors).toEqual([])
})

const openAssetGeneration = async (page: Page, initial: 'empty' | 'upstream-running' | 'partial-failure' = 'empty') => {
  const errors: string[] = []
  const submissions: string[] = []
  let phase = initial === 'empty' ? -1 : initial === 'partial-failure' ? 1 : 0
  let attempt = initial === 'empty' ? 0 : 1
  let upstreamOnly = initial === 'upstream-running'
  let partialFailure = initial === 'partial-failure'
  let rejectNext = false
  let releaseSubmission: (() => void) | undefined
  let submissionGate: Promise<void> | undefined
  const snapshot = workflow('image_generation')
  snapshot.nodes = [{ id: 'section', type: 'node_group', position: { x: 0, y: 0 },
    data: { nodeType: 'node_group', title: '本集资产', config: { section: { kind: 'episode_assets', episodeId: 'episode' } } } },
  ...snapshot.nodes.map((node): WorkflowCanvasNode => {
    if (node.id === 'flow') return { ...node, parentId: 'section', extent: 'parent' }
    const index = Number(node.id.split('-')[1])
    if (node.data.nodeType !== 'image_generation' || index === 1) return node
    return { ...node, data: { ...node.data, mediaSlots: { inputImages: [{
      id: `slot-${index}`, slot: 'inputImages', order: 0, required: true,
      source: { type: 'node_output', nodeId: `node-${index - 1}`, resolve: 'current_media' },
    }] } } }
  })]
  const currentRun = (): WorkflowRun => {
    const base = run('image_generation', phase)
    return { ...base, id: `run-${attempt}`, selectedNodeId: upstreamOnly ? 'node-1' : 'node-3',
      status: partialFailure ? 'failed' : base.status, createdAt: at(attempt * 100), updatedAt: at(attempt * 100 + phase + 5),
      nodeStates: Object.fromEntries(Object.entries(base.nodeStates)
        .filter(([id]) => !upstreamOnly || id === 'node-1')
        .map(([id, state]) => [id, { ...state,
          ...(state.taskId ? { taskId: `${state.taskId}-attempt-${attempt}`, startedAt: at(attempt * 100 + Number(id.split('-')[1])) } : {}),
          ...(state.completedAt ? { completedAt: at(attempt * 100 + phase + 5) } : {}),
          ...(partialFailure && id === 'node-2' ? { status: 'failed' as const, completedAt: at(attempt * 100 + 6) } : {}),
        }])) }
  }
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route('https://fixtures.example/**', route => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"/>' }))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/workflows/runtime-workflow') return route.fulfill({ json: { item: snapshot, viewerRole: 'owner',
      nodeRuntime: phase < 0 ? [] : Object.entries(currentRun().nodeStates).flatMap(([nodeId, state]) => state.taskId ? [{
        nodeId, latestTaskId: state.taskId, latestTaskCreatedAt: state.startedAt,
        status: state.status, statusUpdatedAt: state.completedAt ?? state.startedAt,
      }] : []),
    } })
    if (path.endsWith('/runs')) {
      if (route.request().method() === 'POST') {
        submissions.push(route.request().postDataJSON().selectedNodeId)
        await submissionGate
        if (rejectNext) {
          rejectNext = false
          return route.fulfill({ status: 500, json: { error: { message: 'Submission failed' } } })
        }
        attempt += 1
        phase = 0
        upstreamOnly = false
        partialFailure = false
        return route.fulfill({ json: { item: currentRun() } })
      }
      return route.fulfill({ json: { items: phase < 0 ? [] : [currentRun()] } })
    }
    if (path.startsWith('/api/tasks/task-')) {
      const id = path.split('/').at(-1)!
      const index = Number(id.split('-')[1])
      return route.fulfill({ json: { item: { ...task(index, 'image_generation', phase), id,
        createdAt: at(attempt * 100 + index), updatedAt: at(attempt * 100 + index + 5),
        ...(partialFailure && index === 2 ? { status: 'failed' } : {}),
      } } })
    }
    // This fixture exercises generation controls before server-side asset synchronization.
    if (path.endsWith('/assets')) return route.fulfill({ json: { items: [{ ...asset, asset: { ...asset.asset, images: [] } }] } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/src/test-harnesses/canvas-runtime/index.html?assets=1')
  return { errors, submissions,
    advance: (next: number) => { phase = next },
    reject: () => { rejectNext = true },
    hold: () => { submissionGate = new Promise<void>(resolve => { releaseSubmission = resolve }) },
    release: () => { releaseSubmission?.(); submissionGate = undefined },
  }
}

test('asset reference generation locks submission and the whole chain, then resumes reference generation after reload', async ({ page }) => {
  const control = await openAssetGeneration(page)
  const first = page.getByRole('button', { name: '生成参考图（3）', exact: true })
  const generating = page.getByRole('button', { name: '正在生成参考图…', exact: true })
  const regenerate = page.getByRole('button', { name: '检查并补齐参考图', exact: true })
  await expect(first).toBeEnabled()
  control.hold()
  // Two immediate clicks must still submit just one run, even before HTTP responds.
  await first.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
  await expect(generating).toBeDisabled()
  await expect.poll(() => control.submissions).toEqual(['section'])
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  control.release()
  await expect.poll(() => facts(page).then(value => value['node-1']?.status)).toBe('running')
  control.advance(1)
  await expect.poll(() => facts(page).then(value => value['node-2']?.status)).toBe('running')
  await expect(generating).toBeDisabled()
  control.advance(3)
  await expect(regenerate).toBeEnabled()
  await page.reload()
  await expect(regenerate).toBeEnabled()
  await regenerate.click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect.poll(() => control.submissions).toEqual(['section', 'section'])
  await expect(generating).toBeDisabled()
  expect(control.errors).toEqual([])
})

test('a running upstream asset locks only the whole-section action; canvas nodes can still run individually', async ({ page }) => {
  const { submissions, errors } = await openAssetGeneration(page, 'upstream-running')
  await expect(page.getByRole('button', { name: '正在生成参考图…', exact: true })).toBeDisabled()
  const idleNode = page.locator('.react-flow__node[data-id="node-3"]')
  // Opening an idle node's form must still leave its own generation action available.
  await page.getByRole('button', { name: '收起指引' }).click()
  await idleNode.click()
  await expect(page.getByRole('button', { name: '运行到此节点', exact: true })).toBeEnabled()
  expect(submissions).toEqual([])
  expect(errors).toEqual([])
})

test('partial results resume directly, and submission failure permits retry', async ({ page }) => {
  const control = await openAssetGeneration(page, 'partial-failure')
  const regenerate = page.getByRole('button', { name: '检查并补齐参考图', exact: true })
  await expect(regenerate).toBeEnabled()
  control.reject()
  await regenerate.click()
  await expect.poll(() => control.submissions.length).toBe(1)
  await expect(regenerate).toBeEnabled()
  await regenerate.click()
  await expect(page.getByRole('alertdialog')).toHaveCount(0)
  await expect.poll(() => control.submissions.length).toBe(2)
  await expect(page.getByRole('button', { name: '正在生成参考图…', exact: true })).toBeDisabled()
  expect(control.errors).toEqual([])
})

test('closing a second browser tab removes its cursor; a restored page can announce presence again', async ({ page, context }) => {
  const first = await open(page, 'image_generation')
  const other = await context.newPage()
  const second = await open(other, 'image_generation')
  const peerCount = async () => Object.keys(JSON.parse(await page.getByTestId('presence-peers').textContent() ?? '{}')).length
  await other.mouse.move(800, 400)
  await expect.poll(peerCount).toBe(1)
  await other.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  await expect.poll(peerCount).toBe(0)
  await other.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await other.mouse.move(820, 420)
  await expect.poll(peerCount).toBe(1)
  await other.close({ runBeforeUnload: true })
  await expect.poll(peerCount).toBe(0)
  expect(first.errors).toEqual([])
  expect(second.errors).toEqual([])
})

test('multi-output completion stays silent and never writes asset images from the browser', async ({ page }) => {
  const state = await open(page, 'image_generation', true)
  const bound: Array<{ mediaObjectId: string; variantId: string }> = []
  await page.route('**/api/tasks/task-3', route => {
    const completed = task(3, 'image_generation', 3, true)
    const first = completed.output!.resources[0]!
    completed.output!.resources.push({ ...first, id: 'output-3-alt', mediaObjectId: 'media-alt', index: 1 }, { ...first, id: 'output-3-duplicate', index: 2 })
    return route.fulfill({ json: { item: completed } })
  })
  await page.route('**/api/story-assets/asset/images', route => {
    bound.push(route.request().postDataJSON())
    return route.fulfill({ json: { item: asset.asset } })
  })
  state.advance(3)
  await expect.poll(() => facts(page).then(value => value['node-3']?.status)).toBe('succeeded')
  await page.locator('.react-flow__node[data-id="node-3"]').click()
  await expect(page.getByRole('button', { name: '运行到此节点', exact: true })).toBeEnabled()
  expect(bound).toEqual([])
  const nodes = JSON.parse(await page.getByTestId('canvas-nodes').textContent() ?? '[]')
  expect(nodes.find((node: WorkflowCanvasNode) => node.id === 'node-3').data.config.assetBinding.storyAssetId).toBe('asset')
  await expect(page.getByRole('button', { name: '关联资产', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '重试保存', exact: true })).toHaveCount(0)
  expect(state.errors).toEqual([])
})
