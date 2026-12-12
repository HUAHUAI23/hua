import { expect, test, type Locator, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { AssetLibraryItemWithRelations, AssetTag } from '../packages/contracts/src/modules/assets/asset-library.schemas'
import type { MediaObject } from '../packages/contracts/src/modules/media/media-object.schemas'
import type { Workflow } from '../packages/contracts/src/modules/workflows/workflow.schemas'
import type { Task } from '../packages/contracts/src/modules/tasks/task.schemas'
import { asset } from '../apps/web/src/test-harnesses/episode-production/fixtures'

const now = '2026-09-16T00:00:00.000Z'
const taskConfig = { kind: 'image_generation' as const, provider: 'google', model: 'gemini-3.1-flash-image-preview', prompt: '林枫站在庭院里', params: { aspectRatio: '1:1', count: 1, imageSize: '1K' } }
const videoTaskConfig = { kind: 'video_generation' as const, provider: 'volcengine', model: 'doubao-seedance-2-0-260128', prompt: '镜头缓缓推进庭院', params: { ratio: '16:9', durationSeconds: 5, resolution: '720p' } }
const media = (id: string): MediaObject => ({
  id, accountId: 'account', kind: 'image', status: 'ready', bucket: 'media', storageKey: id, url: `mina://media/${id}`,
  byteSize: 2048, origin: 'task_output', purpose: 'task_output', retention: 'library', createdAt: now, updatedAt: now,
})
const item = (id: string, displayName: string): AssetLibraryItemWithRelations => ({
  id, displayName, accountId: 'account', mediaObjectId: id, status: 'active', sourceType: 'local_upload', sourceRef: {},
  usageCount: 0, createdAt: now, updatedAt: now, mediaObject: media(id), tags: [], description: '冷色月光下的庭院，适合夜景镜头。',
})
const library = [item('garden', '庭院 · 月夜'), item('red', '人物 · 红衣'), item('room', '旧屋 · 清晨')]
const categoryTags: AssetTag[] = ['其他', '人物', '场景', '物品', '风格', '音效', '月夜', '雨天', '黑白'].map((name, index) => ({
  id: `tag-${index}`, accountId: 'account', name, slug: `category-${index}`, source: index < 6 ? 'system' : 'custom',
  sortOrder: index, usageCount: 0, createdAt: now, updatedAt: now,
}))
const workflow: Workflow = {
  id: 'runtime-workflow', accountId: 'account', name: '资产交互验证', version: 1, createdAt: now, updatedAt: now, edges: [],
  nodes: [{ id: 'node', type: 'image_generation', position: { x: 200, y: 140 },
    data: { nodeType: 'image_generation', title: '庭院镜头', config: { task: taskConfig }, mediaSlots: {},
      mediaView: { taskId: 'task', outputResourceId: 'result-2', outputIndex: 1 } } },
    { id: 'empty-node', type: 'image_generation', position: { x: 650, y: 140 },
      data: { nodeType: 'image_generation', title: '待生成镜头', config: { task: taskConfig }, mediaSlots: {} } }],
}
const result: Task = {
  id: 'task', accountId: 'account', kind: 'image_generation', mode: 'async', provider: taskConfig.provider, model: taskConfig.model,
  config: { ...taskConfig, media: {} }, cost: { estimatedCost: 1, usage: { metric: 'image', amount: 1 } },
  status: 'succeeded', createdAt: now, updatedAt: now,
  output: { resources: [1, 2].map((index) => ({ id: `result-${index}`, mediaObjectId: `result-media-${index}`, index: index - 1, kind: 'image', role: 'generated_image', url: `mina://media/result-media-${index}` })) },
}

async function openCanvas(page: Page, options: { viewerRole?: 'owner' | 'viewer'; scope?: 'project' | 'workflow'; failList?: boolean; failSave?: boolean; failTags?: boolean; snapshot?: Workflow; storyAssets?: (typeof asset.asset)[]; storyAssetsReady?: Promise<void> } = {}) {
  const errors: string[] = []
  const queries: URLSearchParams[] = []
  const storyPaths: string[] = []
  const saves: Record<string, unknown>[] = []
  let failList = options.failList ?? false
  let failSave = options.failSave ?? false
  let failTags = options.failTags ?? false
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  page.on('pageerror', (error) => errors.push(error.message))
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/api/workflows/runtime-workflow') return route.fulfill({ json: { item: options.snapshot ?? workflow, viewerRole: options.viewerRole ?? 'owner', nodeRuntime: [] } })
    if (path === '/api/media-upload-policy') return route.fulfill({ json: { maxBytes: 100 * 1024 * 1024 } })
    if (path.endsWith('/asset-scope')) return route.fulfill({ json: { scope: { type: options.scope ?? 'project', id: options.scope === 'workflow' ? 'runtime-workflow' : 'project' } } })
    if (path.endsWith('/story-assets')) {
      storyPaths.push(path)
      await options.storyAssetsReady
      return route.fulfill({ json: { items: options.storyAssets ?? [{ ...asset.asset, aliases: ['小林'], variants: [{ ...asset.asset.variants[0], title: '红衣' }] }] } })
    }
    if (path === '/api/tasks/task') return route.fulfill({ json: { item: result } })
    if (path === '/api/tasks/models') return route.fulfill({ json: { items: [taskConfig, videoTaskConfig].map((config) => ({ ...config, available: true, billingMode: 'platform_credit', displayName: config.model, capabilities: {} })) } })
    if (path === '/api/assets') {
      queries.push(url.searchParams)
      if (failList) return route.fulfill({ status: 503, json: { error: { message: '暂时无法加载' } } })
      const q = url.searchParams.get('q') ?? ''
      const items = q === '没有这个资产' ? [] : q ? library.filter((entry) => `${entry.displayName} ${entry.description}`.includes(q)) : library
      return route.fulfill({ json: { folders: [], items: url.searchParams.has('cursor') ? [item('next', '下一页 · 远山')] : items, ...(!q && !url.searchParams.has('cursor') ? { nextCursor: 'next' } : {}) } })
    }
    if (path === '/api/assets/folders') return route.fulfill({ json: { items: [{ id: 'folder', accountId: 'account', name: '场景参考', slug: 'scenes', sortOrder: 0, assetCount: 3, createdAt: now, updatedAt: now }] } })
    if (path === '/api/assets/tags') return failTags
      ? route.fulfill({ status: 503, json: { error: { message: '暂时无法加载标签' } } })
      : route.fulfill({ json: { items: categoryTags } })
    if (path === '/api/assets/from-media-object') {
      saves.push(route.request().postDataJSON())
      if (failSave) return route.fulfill({ status: 503, json: { error: { message: '暂时无法保存' } } })
      return route.fulfill({ json: { item: item('saved', '庭院镜头') } })
    }
    if (path.endsWith('/use')) return route.fulfill({ json: { item: library[0] } })
    if (path.startsWith('/api/media-objects/')) {
      if (path.endsWith('/content')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#a7ada6"/><path d="M0 210L150 80 290 230 400 100V300H0Z" fill="#545e58"/><circle cx="320" cy="65" r="24" fill="#e6e4db"/></svg>' })
      return route.fulfill({ json: { item: media(path.split('/').at(-1)!) } })
    }
    return route.fulfill({ json: { items: [] } })
  })
  await page.goto('/src/test-harnesses/canvas-runtime/index.html')
  await expect(page.locator('.react-flow__node[data-id="node"] img').first()).toBeVisible()
  return { errors, queries, storyPaths, saves, recoverList: () => { failList = false }, recoverSave: () => { failSave = false }, recoverTags: () => { failTags = false } }
}
async function openPicker(page: Page) {
  await page.locator('.react-flow__node[data-id="node"]').click()
  await page.getByRole('button', { name: '从资产库选择', exact: true }).click()
  return page.getByRole('dialog', { name: '从资产库选择' })
}

test('two clear entry cards, searchable global/story assets, and references persist to the node', async ({ page }) => {
  const { errors, queries, storyPaths } = await openCanvas(page)
  await page.locator('.react-flow__node[data-id="node"]').click()
  const fileChooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '上传文件', exact: true }).click()
  expect((await fileChooser).isMultiple()).toBe(false)
  await page.getByRole('button', { name: '从资产库选择', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '从资产库选择' })
  const search = dialog.getByRole('textbox', { name: '搜索资产' })
  await expect(search).toBeFocused()
  await expect(dialog.getByRole('group', { name: '资产来源' }).getByRole('button')).toHaveText(['故事资产', '全局资产库'])
  await expect(dialog.getByRole('button', { name: '故事资产', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('button', { name: '林枫 · 红衣', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '全局资产库', exact: true }).click()
  await dialog.getByRole('button', { name: '加载更多', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '下一页 · 远山', exact: true })).toBeVisible()
  await search.fill('月夜')
  await expect(dialog.getByRole('button', { name: '庭院 · 月夜', exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '庭院 · 月夜', exact: true }).click()
  await dialog.getByRole('button', { name: '故事资产', exact: true }).click()
  await search.fill('小林 红衣')
  await dialog.getByRole('button', { name: '林枫 · 红衣', exact: true }).click()
  await expect(dialog.getByText('已选 2 个', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/canvas-assets-picker-desktop.png' })
  await dialog.getByRole('button', { name: '添加 2 个资产', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  const nodes = () => page.getByTestId('canvas-nodes').textContent().then((value) => JSON.parse(value ?? '[]') as Workflow['nodes'])
  await expect.poll(async () => (await nodes()).find((node) => node.id === 'node')?.data.mediaSlots?.inputImages?.map((entry) => entry.source)).toEqual([
    { type: 'media_object', mediaObjectId: 'garden' }, { type: 'media_object', mediaObjectId: 'media' },
  ])
  expect(storyPaths).toContain('/api/projects/project/story-assets')
  expect(queries.some((query) => query.get('q') === '月夜' && query.get('sort') === 'relevance' && query.get('kind') === 'image')).toBe(true)
  await page.getByRole('button', { name: '从资产库选择', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '全局资产库', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('button', { name: '庭院 · 月夜 · 已添加', exact: true })).toBeDisabled()
  expect(errors).toEqual([])
})

test('scope follows a free canvas; failed loading, empty searches, Escape, and small screens recover', async ({ page }) => {
  const { recoverList, storyPaths, errors } = await openCanvas(page, { scope: 'workflow', failList: true })
  const dialog = await openPicker(page)
  await dialog.getByRole('button', { name: '全局资产库', exact: true }).click()
  await expect(dialog.getByText('资产加载失败，请重试', { exact: true })).toBeVisible()
  recoverList()
  await dialog.getByRole('button', { name: '重试', exact: true }).click()
  await dialog.getByRole('button', { name: '庭院 · 月夜', exact: true }).click()
  await dialog.getByRole('textbox', { name: '搜索资产' }).fill('没有这个资产')
  await expect(dialog.getByText('没有找到匹配的资产', { exact: true })).toBeVisible()
  await expect(dialog.getByText('已选 1 个', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '故事资产', exact: true }).click()
  await dialog.getByRole('button', { name: '清除筛选', exact: true }).first().click()
  await expect(dialog.getByRole('button', { name: '林枫 · 红衣', exact: true })).toBeVisible()
  expect(storyPaths).toContain('/api/workflows/runtime-workflow/story-assets')
  await page.setViewportSize({ width: 390, height: 700 })
  const rect = (await dialog.boundingBox())!
  expect(rect.y).toBeGreaterThanOrEqual(0)
  expect(rect.y + rect.height).toBeLessThanOrEqual(700)
  expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await expect(dialog.getByRole('button', { name: '添加 1 个资产', exact: true })).toBeInViewport()
  await page.screenshot({ path: 'test-results/canvas-assets-picker-mobile.png' })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('button', { name: '从资产库选择', exact: true })).toBeFocused()
  expect(errors).toEqual([])
})

test('the picker defaults to the global library when the story inventory is empty', async ({ page }) => {
  const { errors } = await openCanvas(page, { storyAssets: [] })
  const dialog = await openPicker(page)
  await expect(dialog.getByRole('button', { name: '全局资产库', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('button', { name: '庭院 · 月夜', exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test('late story inventory cannot override an explicit switch to the global library', async ({ page }) => {
  let finishLoading!: () => void
  const storyAssetsReady = new Promise<void>(resolve => { finishLoading = resolve })
  const { errors } = await openCanvas(page, { storyAssetsReady })
  const dialog = await openPicker(page)
  try {
    await expect(dialog.getByRole('button', { name: '故事资产', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await dialog.getByRole('button', { name: '全局资产库', exact: true }).click()
  } finally {
    finishLoading()
  }
  await expect(dialog.getByRole('button', { name: '庭院 · 月夜', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '全局资产库', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: '故事资产', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '林枫 · 红衣', exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test('right-click saves the displayed result with selected category tags, preserving input on failure', async ({ page }) => {
  const { saves, recoverSave, recoverTags, errors } = await openCanvas(page, { failSave: true, failTags: true })
  const node = page.locator('.react-flow__node[data-id="node"]')
  await node.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '保存到全局资产库', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '保存到全局资产库' })
  await expect(dialog.getByRole('textbox', { name: '资产名称', exact: true })).toBeFocused()
  await expect(dialog.locator('img')).toHaveAttribute('src', /result-media-2/)
  await dialog.getByRole('textbox', { name: '资产名称', exact: true }).fill('月夜庭院 · 全景')
  await dialog.getByRole('combobox', { name: '文件夹', exact: true }).click()
  await page.getByRole('option', { name: '场景参考', exact: true }).click()
  const tags = dialog.getByRole('group', { name: '分类标签（选填，可多选）', exact: true })
  await expect(tags.getByRole('button', { name: '分类标签加载失败，点击重试' })).toBeVisible()
  recoverTags()
  await tags.getByRole('button', { name: '分类标签加载失败，点击重试' }).click()
  await tags.getByRole('button', { name: '场景', exact: true }).click()
  await tags.getByRole('button', { name: '人物', exact: true }).click()
  await tags.getByRole('button', { name: '人物', exact: true }).click()
  await expect(tags.getByRole('button', { name: '人物', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await tags.getByRole('textbox', { name: '搜索分类标签…' }).fill('月夜')
  await tags.getByRole('button', { name: '月夜', exact: true }).click()
  await expect(tags.getByRole('button', { name: '场景', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('textbox', { name: '描述（选填）', exact: true }).fill('月光、青石门、冷色调')
  await dialog.getByRole('button', { name: '保存资产', exact: true }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: '资产名称', exact: true })).toHaveValue('月夜庭院 · 全景')
  await expect(tags.getByRole('button', { name: '场景', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(tags.getByRole('button', { name: '月夜', exact: true })).toHaveAttribute('aria-pressed', 'true')
  recoverSave()
  await page.screenshot({ path: 'test-results/canvas-assets-save.png' })
  await dialog.getByRole('button', { name: '保存资产', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(saves).toHaveLength(2)
  expect(saves[1]).toMatchObject({ mediaObjectId: 'result-media-2', displayName: '月夜庭院 · 全景', folderId: 'folder', description: '月光、青石门、冷色调', sourceProjectId: 'project', sourceType: 'workflow_output', tagIds: ['tag-2', 'tag-6'] })
  await node.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: '已保存到全局资产库', exact: true })).toHaveAttribute('aria-disabled', 'true')
  await page.keyboard.press('Escape')
  await page.locator('.react-flow__node[data-id="empty-node"]').click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: '保存到全局资产库', exact: true })).toHaveAttribute('aria-disabled', 'true')
  expect(errors).toEqual([])
})

test('unavailable media never partially attaches; keyboard users can open and leave the save dialog', async ({ page }) => {
  const { errors } = await openCanvas(page)
  const dialog = await openPicker(page)
  await dialog.getByRole('button', { name: '全局资产库', exact: true }).click()
  await dialog.getByRole('button', { name: '庭院 · 月夜', exact: true }).click()
  await dialog.getByRole('button', { name: '人物 · 红衣', exact: true }).click()
  await page.route('**/api/media-objects/red', (route) => route.fulfill({ status: 404, json: { error: { code: 'MEDIA_NOT_FOUND', message: 'Media not found' } } }))
  await dialog.getByRole('button', { name: '添加 2 个资产', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('人物 · 红衣')
  const nodes: Workflow['nodes'] = JSON.parse(await page.getByTestId('canvas-nodes').textContent() ?? '[]')
  expect(nodes.find((node) => node.id === 'node')?.data.mediaSlots).toEqual({})
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  const article = page.getByRole('article', { name: '庭院镜头', exact: true })
  await article.focus()
  await page.keyboard.press('Shift+F10')
  await expect(page.getByRole('menuitem', { name: '保存到全局资产库', exact: true })).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog', { name: '保存到全局资产库' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(errors).toEqual([])
})

// Move the real pointer and pause beyond the collapse delay: locator.click() alone
// can hide regressions where controls disappear on the way from the thumbnails.
async function hoverAndHold(page: Page, target: Locator) {
  const rect = (await target.boundingBox())!
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 12 })
  await page.waitForTimeout(250)
  await expect(target).toBeVisible()
}

async function expectUnobscuredTabs(tabs: Locator) {
  for (const tab of await tabs.getByRole('tab').all()) {
    await expect(tab).toBeInViewport()
    expect(await tab.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return [rect.left + 2, rect.right - 2].every((x) =>
        element.contains(document.elementFromPoint(x, rect.top + rect.height / 2)))
    })).toBe(true)
  }
}

const canvasNodes = async (page: Page): Promise<Workflow['nodes']> =>
  JSON.parse(await page.getByTestId('canvas-nodes').textContent() ?? '[]')

const slotItem = (slot: 'inputImages' | 'firstFrame', index = 0) => ({
  id: `input-${index}`, slot, order: index, required: true,
  source: { type: 'media_object' as const, mediaObjectId: index ? 'red' : 'garden' },
})

const dispatchPaste = (target: Locator, options: { text?: string } = {}) => target.evaluate((element, text) => {
  const clipboardData = new DataTransfer()
  const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l7sR9wAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))
  clipboardData.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
  if (text) clipboardData.setData('text/plain', text)
  element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
}, options.text)

test('a selected node takes a pasted image without first opening and cancelling the file picker', async ({ page }) => {
  const { errors } = await openCanvas(page)
  const uploads: string[] = []
  await page.route('**/api/media-objects', route => {
    const id = `pasted-${uploads.length + 1}`
    uploads.push(id)
    return route.fulfill({ json: { item: media(id) } })
  })
  const slots = async () => (await canvasNodes(page)).find(node => node.id === 'empty-node')?.data.mediaSlots?.inputImages?.map(entry => entry.source) ?? []
  await page.locator('.react-flow__node[data-id="empty-node"]').click()
  await expect(page.getByRole('button', { name: '上传文件', exact: true })).toBeVisible()
  // Nothing inside the composer is focused: the paste reaches the page, not the slot list.
  await page.locator('.react-flow__node[data-id="empty-node"]').hover()
  await dispatchPaste(page.locator('body'))
  await expect.poll(slots).toEqual([{ type: 'media_object', mediaObjectId: 'pasted-1' }])
  // A screenshot pasted while typing the prompt is still an image…
  const prompt = page.locator('.mina-wc-composer-prompt textarea')
  await prompt.click()
  await dispatchPaste(prompt)
  await expect.poll(async () => (await slots()).length).toBe(2)
  // …but a clipboard that carries text stays a text paste.
  await dispatchPaste(prompt, { text: '月光' })
  await page.waitForTimeout(300)
  expect(uploads).toHaveLength(2)
  expect(errors).toEqual([])
})

test('image attachments stay expanded across both entry cards and the gap between them', async ({ page }) => {
  const snapshot = structuredClone(workflow)
  snapshot.nodes[0]!.data.mediaSlots = { inputImages: [slotItem('inputImages'), slotItem('inputImages', 1)] }
  const { errors } = await openCanvas(page, { snapshot })
  await page.locator('.react-flow__node[data-id="node"]').click()
  const tray = page.locator('.mina-wc-slot-list[data-variant="attachment"]')
  const stack = tray.locator('.mina-wc-slot-section')
  await hoverAndHold(page, tray.locator('.mina-wc-slot-thumb').first())
  const upload = tray.getByRole('button', { name: '上传文件', exact: true })
  const assets = tray.getByRole('button', { name: '从资产库选择', exact: true })
  await hoverAndHold(page, upload)
  await expect(stack).toHaveAttribute('data-expanded', 'true')
  const left = (await upload.boundingBox())!
  const right = (await assets.boundingBox())!
  await page.mouse.move((left.x + left.width + right.x) / 2, left.y + left.height / 2)
  await page.waitForTimeout(250)
  await expect(stack).toHaveAttribute('data-expanded', 'true')
  await hoverAndHold(page, assets)
  await expect(stack).toHaveAttribute('data-expanded', 'true')
  const promptRect = (await page.locator('.mina-wc-composer-prompt').boundingBox())!
  const trayRect = (await tray.boundingBox())!
  expect(Math.abs(promptRect.y - trayRect.y)).toBeLessThan(2)
  await page.screenshot({ path: 'test-results/canvas-attachments-image-hover.png' })
  await assets.click()
  await expect(page.getByRole('dialog', { name: '从资产库选择' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(assets).toBeFocused()
  await hoverAndHold(page, upload)
  const chooser = page.waitForEvent('filechooser')
  await upload.click()
  await chooser
  // Moving to the prompt releases the hover region, preserving the compact stack.
  await page.locator('.mina-wc-composer-prompt textarea').click()
  await expect(stack).not.toHaveAttribute('data-expanded', 'true')
  const compactRect = (await tray.boundingBox())!
  expect(compactRect.width).toBeLessThan(trayRect.width)
  expect(compactRect.x + compactRect.width).toBeLessThanOrEqual(promptRect.x)
  await page.screenshot({ path: 'test-results/canvas-attachments-image-compact.png' })
  expect(errors).toEqual([])
})

test('video input modes keep frames, references and their attachment actions in the existing media area', async ({ page }) => {
  const snapshot = structuredClone(workflow)
  snapshot.nodes[1] = { id: 'video', type: 'video_generation', position: { x: 650, y: 140 },
    data: { nodeType: 'video_generation', title: '视频镜头', config: { task: videoTaskConfig }, mediaSlots: { firstFrame: [slotItem('firstFrame')] } } }
  const { errors } = await openCanvas(page, { snapshot })
  await page.locator('.react-flow__node[data-id="video"]').click()
  const composer = page.locator('.mina-wc-composer-card')
  const frames = composer.getByRole('button', { name: '首尾帧', exact: true })
  const references = composer.getByRole('button', { name: '参考素材', exact: true })
  await expect(frames).toHaveAttribute('aria-pressed', 'true')
  await expect(references).toBeVisible()
  const first = composer.locator('[data-frame-slot="firstFrame"]')
  const last = composer.locator('[data-frame-slot="lastFrame"]')
  await expect(first.locator('.mina-wc-slot-thumb')).toHaveCount(1)
  const lastAssets = last.getByRole('button', { name: '从资产库选择', exact: true })
  await lastAssets.click()
  const dialog = page.getByRole('dialog', { name: '从资产库选择' })
  await dialog.getByRole('button', { name: '全局资产库', exact: true }).click()
  await dialog.getByRole('button', { name: '人物 · 红衣', exact: true }).click()
  await dialog.getByRole('button', { name: '添加 1 个资产', exact: true }).click()
  await expect(last.locator('.mina-wc-slot-thumb')).toHaveCount(1)
  await expect(last.locator('.mina-wc-slot-list')).toBeFocused()
  await expect.poll(async () => (await canvasNodes(page)).find(node => node.id === 'video')?.data.mediaSlots?.lastFrame?.[0]?.source)
    .toEqual({ type: 'media_object', mediaObjectId: 'red' })
  await references.click()
  const tabs = composer.getByRole('tablist')
  await expect(tabs.getByRole('tab', { name: /^参考图像/ })).toContainText('2')
  await expect(tabs.getByRole('tab', { name: /^参考视频/ })).toBeVisible()
  await expect(tabs.getByRole('tab', { name: /^参考音频/ })).toBeVisible()
  await expectUnobscuredTabs(tabs)
  const tray = composer.locator('.mina-wc-slot-list[data-variant="attachment"]')
  await hoverAndHold(page, tray.locator('.mina-wc-slot-thumb').first())
  await tray.getByRole('button', { name: '从资产库选择', exact: true }).click()
  await dialog.getByRole('button', { name: '全局资产库', exact: true }).click()
  await dialog.getByRole('button', { name: '旧屋 · 清晨', exact: true }).click()
  await dialog.getByRole('button', { name: '添加 1 个资产', exact: true }).click()
  await expect(tabs.getByRole('tab', { name: /^参考图像/ })).toContainText('3')
  await frames.click()
  await expect(first.locator('.mina-wc-slot-thumb')).toHaveCount(1)
  await expect(last.locator('.mina-wc-slot-thumb')).toHaveCount(1)
  await composer.locator('summary').click()
  await expect(composer.getByRole('button', { name: '设为首帧', exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/canvas-video-frame-mode.png' })
  await composer.getByRole('button', { name: '设为首帧', exact: true }).click()
  await expect.poll(async () => {
    const node = (await canvasNodes(page)).find(node => node.id === 'video')!
    return node.data.nodeType === 'video_generation' && node.data.config.videoInput?.firstFrameId === node.data.mediaSlots?.referenceImages?.[0]?.id
  }).toBe(true)
  expect((await canvasNodes(page)).find(node => node.id === 'video')?.data.mediaSlots?.firstFrame?.[0]?.source)
    .toEqual({ type: 'media_object', mediaObjectId: 'garden' })
  await references.click()
  await expect(tabs.getByRole('tab', { name: /^参考图像/ })).toContainText('3')
  await page.locator('.mina-wc-composer-prompt textarea').click()
  await expect(page.locator('.mina-wc-composer-prompt textarea')).toBeFocused()
  await page.screenshot({ path: 'test-results/canvas-video-reference-mode.png' })
  await page.setViewportSize({ width: 640, height: 800 })
  await expectUnobscuredTabs(tabs)
  expect(errors).toEqual([])
})

for (const kind of ['image', 'video'] as const) {
  test(`local ${kind} upload opens the connection menu and creates a connected node`, async ({ page }) => {
    const snapshot = structuredClone(workflow)
    snapshot.nodes[1] = { id: 'upload', type: 'local_upload', position: { x: 650, y: 140 },
      data: { nodeType: 'local_upload', title: '本地素材', config: { mediaObjectId: 'local-media', kind, name: '庭院素材', aspectRatio: '1' } } }
    const { errors } = await openCanvas(page, { snapshot })
    const source = page.locator('.react-flow__node[data-id="upload"] .mina-wc-handle-source')
    const start = (await source.boundingBox())!
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(start.x + 160, start.y + 180, { steps: 20 })
    await page.mouse.up()
    const menu = page.getByRole('dialog', { name: '在连接上插入节点' })
    await expect(menu).toBeVisible()
    if (kind === 'video') await expect(menu.getByRole('button', { name: /^图像节点/ })).toHaveCount(0)
    const nodeType = kind === 'image' ? 'image_generation' : 'video_generation'
    await menu.getByRole('button', { name: kind === 'image' ? /^图像节点/ : /^视频节点/ }).click()
    await expect(menu).toHaveCount(0)
    const slot = kind === 'image' ? 'inputImages' : 'referenceVideos'
    await expect.poll(async () => (await canvasNodes(page)).find((node) => node.id !== 'node' && node.id !== 'upload')?.data.mediaSlots?.[slot]?.[0]?.source)
      .toEqual({ type: 'media_object', mediaObjectId: 'local-media' })
    const added = (await canvasNodes(page)).find((node) => node.id !== 'node' && node.id !== 'upload')!
    expect(added.type).toBe(nodeType)
    await expect(page.locator('.react-flow__edge')).toHaveCount(1)
    expect(errors).toEqual([])
  })
}

const localUploadSnapshot = (config: Record<string, unknown> = {}): Workflow => {
  const snapshot = structuredClone(workflow)
  snapshot.nodes[1] = { id: 'upload', type: 'local_upload', position: { x: 650, y: 140 },
    data: { nodeType: 'local_upload', title: '本地媒体', config } } as Workflow['nodes'][number]
  return snapshot
}

async function localImage(page: Page, width = 600, height = 900) {
  const base64 = await page.evaluate(({ width, height }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    const context = canvas.getContext('2d')!
    context.fillStyle = '#766b5a'; context.fillRect(0, 0, width, height)
    return canvas.toDataURL('image/png').split(',')[1]!
  }, { width, height })
  return { name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') }
}

async function dropLocalImages(target: Locator, count: number) {
  await target.evaluate((element, count) => {
    const canvas = document.createElement('canvas')
    canvas.width = 90; canvas.height = 160
    const bytes = Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]!), char => char.charCodeAt(0))
    const dataTransfer = new DataTransfer()
    for (let index = 0; index < count; index++) dataTransfer.items.add(new File([bytes], `drop-${index}.png`, { type: 'image/png' }))
    const rect = element.getBoundingClientRect()
    const init = { dataTransfer, bubbles: true, cancelable: true, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 }
    element.dispatchEvent(new DragEvent('dragover', init))
    element.dispatchEvent(new DragEvent('drop', init))
  }, count)
}

test('local media exposes paste, preserves original aspect, and offers fullscreen and asset actions', async ({ page }) => {
  const { errors, saves } = await openCanvas(page, { snapshot: localUploadSnapshot() })
  let uploads = 0
  await page.route('**/api/media-objects', route => route.fulfill({ json: { item: { ...media(`local-${++uploads}`), width: 600, height: 900 } } }))
  const node = page.locator('.react-flow__node[data-id="upload"]')
  await expect(node.getByText(/Ctrl\+V/)).toBeVisible()
  await expect(node.getByText('单文件最大 100 MB')).toBeVisible()
  await node.click({ position: { x: 8, y: 8 } })
  await dispatchPaste(page.locator('body'))
  await expect.poll(async () => (await canvasNodes(page)).find(node => node.id === 'upload')?.data.config).toMatchObject({ kind: 'image', mediaObjectId: 'local-1', width: 600, height: 900 })
  const preview = node.locator('[data-local-media-preview]')
  const rect = (await preview.boundingBox())!
  expect(rect.width / rect.height).toBeCloseTo(600 / 900, 2)
  let choosers = 0
  page.on('filechooser', () => { choosers++ })
  await preview.click()
  await page.getByRole('button', { name: '全屏观看', exact: true }).hover()
  await expect(page.getByRole('tooltip', { name: '全屏观看', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '全屏观看', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await preview.dblclick()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  expect(choosers).toBe(0)
  await preview.click()
  await page.getByRole('button', { name: '保存到全局资产库', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '保存到全局资产库' })
  await dialog.getByRole('button', { name: '保存资产', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(saves[0]?.mediaObjectId).toBe('local-1')
  // Pasting into a populated source creates another node rather than silently replacing it.
  await preview.click()
  await dispatchPaste(page.locator('body'))
  await expect.poll(async () => (await canvasNodes(page)).filter(node => node.type === 'local_upload').length).toBe(2)
  await expect.poll(() => uploads).toBe(2)
  expect((await canvasNodes(page)).find(node => node.id === 'upload')?.data.config).toMatchObject({ mediaObjectId: 'local-1' })
  await page.screenshot({ path: 'test-results/local-media-upload-actions.png' })
  expect(errors).toEqual([])
})

test('pasting after the local file picker keeps the clicked empty node as the target', async ({ page }) => {
  const { errors } = await openCanvas(page, { snapshot: localUploadSnapshot() })
  await page.route('**/api/media-objects', route => route.fulfill({ json: { item: { ...media('picker-paste'), width: 600, height: 900 } } }))
  const node = page.locator('.react-flow__node[data-id="upload"]')
  const chooserPromise = page.waitForEvent('filechooser')
  await node.locator('[data-local-media-preview]').click()
  await expect(node).toHaveClass(/selected/)
  await (await chooserPromise).setFiles([])
  await page.keyboard.press('Escape')
  // The native picker can return focus outside the canvas. Paste directly
  // after cancellation; no canvas click should be needed to restore the target.
  await dispatchPaste(page.locator('body'))
  await expect.poll(async () => (await canvasNodes(page)).find(candidate => candidate.id === 'upload')?.data.config)
    .toMatchObject({ kind: 'image', mediaObjectId: 'picker-paste', width: 600, height: 900 })
  expect(errors).toEqual([])
})

test('a local upload node added from the add menu takes a paste straight away', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const snapshot = structuredClone(workflow)
  snapshot.nodes = snapshot.nodes.slice(0, 1)
  const { errors } = await openCanvas(page, { snapshot })
  await page.route('**/api/media-objects', route => route.fulfill({ json: { item: { ...media('added-paste'), width: 600, height: 900 } } }))
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 6; canvas.height = 9
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(png => resolve(png!), 'image/png'))
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
  })
  await page.locator('.react-flow__pane').dblclick({ position: { x: 1000, y: 600 } })
  await page.getByRole('dialog').getByRole('button', { name: /本地上传/ }).click()
  await expect(page.locator('.react-flow__node-local_upload')).toHaveCount(1)
  // The double-click left a text selection in the canvas chrome and the last
  // click was on the menu, which is gone. A real Ctrl+V is delivered to that
  // selection and must still fill the node the menu just created and selected.
  await page.keyboard.press('Control+V')
  await expect.poll(async () => (await canvasNodes(page)).filter(node => node.type === 'local_upload').map(node => node.data.config))
    .toMatchObject([{ kind: 'image', mediaObjectId: 'added-paste' }])
  expect(errors).toEqual([])
})

test('explicit replacement retains the old media on failure and retries the same file', async ({ page }) => {
  const { errors } = await openCanvas(page, { snapshot: localUploadSnapshot({ kind: 'image', mediaObjectId: 'original', name: '旧素材.png', width: 400, height: 300 }) })
  let attempts = 0
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  await page.route('**/api/media-objects', async route => {
    attempts++
    if (attempts === 1) {
      await gate
      return route.fulfill({ status: 503, json: { error: { message: '暂时无法上传' } } })
    }
    return route.fulfill({ json: { item: { ...media('replacement'), width: 600, height: 900 } } })
  })
  const node = page.locator('.react-flow__node[data-id="upload"]')
  await node.locator('[data-local-media-preview]').click()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '替换图片', exact: true }).click()
  await (await chooser).setFiles(await localImage(page))
  await expect(node.getByRole('status')).toBeVisible()
  await expect(node.locator('img')).toHaveAttribute('src', /original/)
  expect((await canvasNodes(page)).find(node => node.id === 'upload')?.data.config).toMatchObject({ mediaObjectId: 'original' })
  finish()
  await expect(node.getByRole('alert')).toBeVisible()
  await expect(node.locator('img')).toHaveAttribute('src', /original/)
  await node.getByRole('button', { name: '重试', exact: true }).click()
  await expect.poll(async () => (await canvasNodes(page)).find(node => node.id === 'upload')?.data.config).toMatchObject({ mediaObjectId: 'replacement', width: 600, height: 900 })
  expect(attempts).toBe(2)
  expect(errors).toEqual([])
})

test('pasting after cancelling the replace picker replaces the media', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const { errors } = await openCanvas(page, { snapshot: localUploadSnapshot({ kind: 'image', mediaObjectId: 'original', name: '旧素材.png', width: 400, height: 300 }) })
  await page.route('**/api/media-objects', route => route.fulfill({ json: { item: { ...media('pasted-replacement'), width: 600, height: 900 } } }))
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 6; canvas.height = 9
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(png => resolve(png!), 'image/png'))
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
  })
  const node = page.locator('.react-flow__node[data-id="upload"]')
  await node.locator('[data-local-media-preview]').hover()
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: '替换图片', exact: true }).click()
  await (await chooser).setFiles([])
  // Focus stays on the toolbar's replace button, outside the canvas.
  await page.keyboard.press('Control+V')
  await expect.poll(async () => (await canvasNodes(page)).filter(candidate => candidate.type === 'local_upload').map(candidate => candidate.data.config))
    .toMatchObject([{ kind: 'image', mediaObjectId: 'pasted-replacement', width: 600, height: 900 }])
  expect(errors).toEqual([])
})

test('batch drops fill one empty source, create the rest in order, and do not upload twice', async ({ page }) => {
  const { errors } = await openCanvas(page, { snapshot: localUploadSnapshot() })
  let uploads = 0
  await page.route('**/api/media-objects', route => route.fulfill({ json: { item: { ...media(`drop-${++uploads}`), width: 90, height: 160 } } }))
  await dropLocalImages(page.locator('.react-flow__node[data-id="upload"] [data-local-media-preview]'), 3)
  await expect.poll(() => uploads).toBe(3)
  await expect.poll(async () => (await canvasNodes(page)).filter(node => node.type === 'local_upload' && 'mediaObjectId' in node.data.config).length).toBe(3)
  const nodes = (await canvasNodes(page)).filter(node => node.type === 'local_upload')
  expect(nodes.map(node => node.data.config)).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'drop-0.png' }), expect.objectContaining({ name: 'drop-1.png' }), expect.objectContaining({ name: 'drop-2.png' }),
  ]))
  expect(new Set(nodes.map(node => `${node.position.x},${node.position.y}`)).size).toBe(3)
  expect(errors).toEqual([])
})

test('legacy uploads recover dimensions from the preview and remain draggable from the image', async ({ page }) => {
  const { errors } = await openCanvas(page, { snapshot: localUploadSnapshot({ kind: 'image', mediaObjectId: 'legacy', name: '长图.png' }) })
  const node = page.locator('.react-flow__node[data-id="upload"]')
  await expect.poll(async () => (await canvasNodes(page)).find(node => node.id === 'upload')?.data.config).toMatchObject({ width: 400, height: 300 })
  const preview = node.locator('[data-local-media-preview]')
  const before = (await canvasNodes(page)).find(node => node.id === 'upload')!.position
  const box = (await preview.boundingBox())!
  await page.mouse.move(box.x + 30, box.y + 30)
  await page.mouse.down()
  await page.mouse.move(box.x + 100, box.y + 90, { steps: 10 })
  await page.mouse.up()
  await expect.poll(async () => (await canvasNodes(page)).find(node => node.id === 'upload')!.position.x).toBeGreaterThan(before.x)
  expect(errors).toEqual([])
})

test('viewer can inspect local media but cannot replace or paste uploads', async ({ page }) => {
  const { errors } = await openCanvas(page, { viewerRole: 'viewer', snapshot: localUploadSnapshot({ kind: 'image', mediaObjectId: 'readonly', name: '只读素材.png', width: 400, height: 300 }) })
  let uploads = 0
  await page.route('**/api/media-objects', route => { uploads++; return route.abort() })
  const node = page.locator('.react-flow__node[data-id="upload"]')
  await node.locator('[data-local-media-preview]').click()
  await expect(page.getByRole('button', { name: '替换图片', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '全屏观看', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await dispatchPaste(page.locator('body'))
  await page.waitForTimeout(150)
  expect(uploads).toBe(0)
  expect(errors).toEqual([])
})

test('local video uploads persist video metadata and play in the fullscreen viewer', async ({ page }) => {
  const { errors } = await openCanvas(page, { snapshot: localUploadSnapshot() })
  const bytes = await readFile('tests/fixtures/media-preview.webm')
  let uploads = 0
  await page.route('**/api/media-objects', route => {
    uploads++
    return route.fulfill({ json: { item: { ...media('local-video'), kind: 'video', mimeType: 'video/webm', width: 160, height: 90, durationSeconds: 3 } } })
  })
  await page.route('**/api/media-objects/local-video/content*', route => route.fulfill({ contentType: 'video/webm', body: bytes }))
  const node = page.locator('.react-flow__node[data-id="upload"]')
  await node.locator('input[type="file"]').setInputFiles({ name: '参考视频.webm', mimeType: 'video/webm', buffer: bytes })
  await expect.poll(async () => (await canvasNodes(page)).find(node => node.id === 'upload')?.data.config)
    .toMatchObject({ kind: 'video', mediaObjectId: 'local-video', width: 160, height: 90, durationSeconds: 3 })
  await expect(node.getByText('160 × 90 · 0:03', { exact: true })).toBeVisible()
  await node.getByRole('button', { name: '播放视频', exact: true }).click()
  const viewer = page.getByRole('dialog')
  await expect(viewer).toBeVisible()
  await expect.poll(() => viewer.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0)
  await page.keyboard.press('Escape')
  // Video files on the clipboard are imported too; no replacement of the current video.
  await node.locator('[data-local-media-preview]').click({ position: { x: 4, y: 4 } })
  await page.locator('body').evaluate((element, base64) => {
    const data = new DataTransfer()
    const buffer = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
    data.items.add(new File([buffer], 'pasted-video.webm', { type: 'video/webm' }))
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, bytes.toString('base64'))
  await expect.poll(() => uploads).toBe(2)
  await expect.poll(async () => (await canvasNodes(page)).filter(node => node.type === 'local_upload').length).toBe(2)
  expect(errors).toEqual([])
})

test('canvas background paste creates one source and a configured size limit blocks oversized files', async ({ page }) => {
  const { errors } = await openCanvas(page, { snapshot: localUploadSnapshot() })
  let uploads = 0
  await page.route('**/api/media-objects', route => route.fulfill({ json: { item: { ...media(`background-${++uploads}`), width: 1, height: 1 } } }))
  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 40 } })
  await dispatchPaste(page.locator('body'))
  await expect.poll(() => uploads).toBe(1)
  await expect.poll(async () => (await canvasNodes(page)).filter(node => node.type === 'local_upload').length).toBe(2)
  // The previously unselected empty upload remains empty.
  expect((await canvasNodes(page)).find(node => node.id === 'upload')?.data.config).toEqual({})
  expect(errors).toEqual([])

  await page.route('**/api/media-upload-policy', route => route.fulfill({ json: { maxBytes: 10 } }))
  await page.reload()
  const node = page.locator('.react-flow__node[data-id="upload"]')
  await expect(node.getByText('单文件最大 10 B')).toBeVisible()
  await node.locator('input[type="file"]').setInputFiles(await localImage(page))
  expect((await canvasNodes(page)).find(node => node.id === 'upload')?.data.config).toEqual({})
  expect(uploads).toBe(1)
})

test('deleting a source while uploading cancels the job and never resurrects the node', async ({ page }) => {
  const { errors } = await openCanvas(page, { snapshot: localUploadSnapshot() })
  let began = false
  let finish!: () => void
  const gate = new Promise<void>(resolve => { finish = resolve })
  await page.route('**/api/media-objects', async route => {
    began = true
    await gate
    await route.fulfill({ json: { item: media('too-late') } }).catch(() => undefined)
  })
  const node = page.locator('.react-flow__node[data-id="upload"]')
  await node.locator('input[type="file"]').setInputFiles(await localImage(page))
  await expect.poll(() => began).toBe(true)
  await node.click({ position: { x: 3, y: 3 } })
  await node.focus()
  await page.keyboard.press('Delete')
  await expect(node).toHaveCount(0)
  finish()
  await expect.poll(async () => (await canvasNodes(page)).some(node => node.id === 'upload')).toBe(false)
  expect(errors).toEqual([])
})

for (const sourceKind of ['generated', 'local'] as const) {
  test(`video reference mode connects ${sourceKind} images alongside direct uploads and preserves mixed sorting`, async ({ page }) => {
    const snapshot = structuredClone(workflow)
    if (sourceKind === 'local') snapshot.nodes[0] = { id: 'node', type: 'local_upload', position: { x: 200, y: 140 },
      data: { nodeType: 'local_upload', title: '上传图片', config: { kind: 'image', mediaObjectId: 'local-picture', width: 400, height: 300 } } }
    snapshot.nodes[1] = { id: 'video', type: 'video_generation', position: { x: 650, y: 140 },
      data: { nodeType: 'video_generation', title: '视频镜头', config: { task: videoTaskConfig,
        videoInput: { mode: 'references', firstFrameId: 'input-0', imageOrder: ['input-0'] } },
        mediaSlots: { firstFrame: [slotItem('firstFrame')] } } }
    const { errors } = await openCanvas(page, { snapshot })
    await page.locator('.react-flow__node[data-id="video"]').click()
    const composer = page.locator('.mina-wc-composer-card')
    const references = composer.getByRole('button', { name: '参考素材', exact: true })
    await expect(references).toHaveAttribute('aria-pressed', 'true')
    await expect(composer.getByRole('tab', { name: /^参考图像/ })).toContainText('1')
    const source = (await page.locator('[data-id="node"] .mina-wc-handle-source').boundingBox())!
    const target = (await page.locator('[data-id="video"] .mina-wc-handle-target').boundingBox())!
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
    await page.mouse.down()
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 20 })
    await page.mouse.up()
    await expect(page.locator('.react-flow__edge')).toHaveCount(1)
    await page.locator('.react-flow__node[data-id="video"]').click()
    await expect(composer.getByRole('tab', { name: /^参考图像/ })).toContainText('2')
    await expect(references).toHaveAttribute('aria-pressed', 'true')
    const video = () => canvasNodes(page).then(nodes => nodes.find(node => node.id === 'video')!)
    const sourceBefore = (await video()).data.mediaSlots!.referenceImages![0]!.source
    const connectedId = (await video()).data.mediaSlots!.referenceImages![0]!.id
    const tray = composer.locator('.mina-wc-slot-list[data-variant="attachment"]')
    await hoverAndHold(page, tray.locator('.mina-wc-slot-thumb').first())
    const ordered = tray.locator('.mina-wc-slot-reorder-item')
    await ordered.first().focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => {
      const node = await video()
      return node.data.nodeType === 'video_generation' ? node.data.config.videoInput?.imageOrder : []
    }).toEqual([connectedId, 'input-0'])
    expect((await video()).data.mediaSlots!.referenceImages![0]!.source).toEqual(sourceBefore)
    await expect(page.locator('.react-flow__edge')).toHaveCount(1)
    await composer.getByRole('button', { name: '首尾帧', exact: true }).click()
    await expect(composer.locator('[data-frame-slot="firstFrame"] .mina-wc-slot-thumb')).toHaveCount(1)
    await expect(composer.locator('[data-frame-slot="lastFrame"] .mina-wc-slot-thumb')).toHaveCount(1)
    expect(errors).toEqual([])
  })
}

test('pasting an image while browsing reference videos routes it to reference images once', async ({ page }) => {
  const snapshot = structuredClone(workflow)
  snapshot.nodes[1] = { id: 'video', type: 'video_generation', position: { x: 650, y: 140 },
    data: { nodeType: 'video_generation', title: '视频镜头', config: { task: videoTaskConfig, videoInput: { mode: 'references' } }, mediaSlots: {} } }
  const { errors } = await openCanvas(page, { snapshot })
  const uploads: string[] = []
  await page.route('**/api/media-objects', route => {
    uploads.push('pasted-image')
    return route.fulfill({ json: { item: media('pasted-image') } })
  })
  await page.locator('.react-flow__node[data-id="video"]').click()
  const composer = page.locator('.mina-wc-composer-card')
  await composer.getByRole('tab', { name: /^参考视频/ }).click()
  await dispatchPaste(composer.locator('.mina-wc-slot-list'))
  await expect.poll(async () => (await canvasNodes(page)).find(node => node.id === 'video')?.data.mediaSlots?.referenceImages?.[0]?.source)
    .toEqual({ type: 'media_object', mediaObjectId: 'pasted-image' })
  expect((await canvasNodes(page)).find(node => node.id === 'video')?.data.mediaSlots?.referenceVideos?.length ?? 0).toBe(0)
  expect(uploads).toHaveLength(1)
  await expect(composer.getByRole('button', { name: '参考素材', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(errors).toEqual([])
})

test('prompt actions sit in the composer toolbar and the full editor is just the text', async ({ page }, testInfo) => {
  const { errors } = await openCanvas(page)
  await page.locator('.react-flow__node[data-id="node"]').click()
  const composer = page.locator('.mina-wc-composer-card')
  const prompt = composer.locator('.mina-wc-composer-prompt textarea')
  await expect(prompt).toHaveValue(taskConfig.prompt)
  // The actions live with the other toolbar buttons; the prompt keeps its whole width.
  const toolbar = composer.locator('.mina-wc-config-toolbar')
  await expect(toolbar.getByRole('button', { name: '展开编辑', exact: true })).toBeVisible()
  await expect(toolbar.getByRole('button', { name: '插入引用', exact: true })).toBeVisible()
  await expect(composer.locator('.mina-wc-prompt-field').getByRole('button')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('prompt-toolbar-actions.png') })

  await prompt.evaluate((element: HTMLTextAreaElement) => { element.focus(); element.setSelectionRange(2, 2) })
  await toolbar.getByRole('button', { name: '展开编辑', exact: true }).click()
  const editor = page.getByRole('dialog', { name: '提示词' })
  const editorText = editor.getByRole('textbox', { name: '提示词' })
  await expect(editorText).toBeFocused()
  // Nothing but the text, a reference shortcut and the close button.
  await expect(editor.getByRole('button')).toHaveCount(2)
  const box = (await editor.boundingBox())!
  expect(box.width).toBeGreaterThan(1000)
  // The editor opens where the caret was.
  await page.keyboard.type('，夜色')
  await expect(editorText).toHaveValue('林枫，夜色站在庭院里')
  await expect(prompt).toHaveValue('林枫，夜色站在庭院里')
  await page.screenshot({ path: testInfo.outputPath('prompt-full-editor.png') })
  await page.keyboard.press('Escape')
  await expect(editor).toBeHidden()
  await expect(prompt).toBeFocused()
  await expect.poll(async () => (await canvasNodes(page)).find(node => node.id === 'node')?.data.config?.task?.prompt).toBe('林枫，夜色站在庭院里')
  expect(errors).toEqual([])
})

test('canvas notifications appear at the top, clear of the composer', async ({ page }, testInfo) => {
  const { errors } = await openCanvas(page)
  const node = page.locator('.react-flow__node[data-id="empty-node"]')
  await node.click()
  await node.focus()
  await page.keyboard.press('Delete')
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: '已从画布移除 1 个节点' })
  await expect(toast).toBeVisible()
  await expect(page.locator('[data-sonner-toaster]')).toHaveAttribute('data-y-position', 'top')
  const toastBox = (await toast.boundingBox())!
  expect(toastBox.y).toBeLessThan(200)
  await page.screenshot({ path: testInfo.outputPath('canvas-toast-top.png') })
  expect(errors).toEqual([])
})

test('selecting a node mutes the edges it does not own', async ({ page }, testInfo) => {
  const snapshot = structuredClone(workflow)
  const upload = (id: string, y: number) => ({ id, type: 'local_upload', position: { x: -250, y },
    data: { nodeType: 'local_upload', title: id, config: { kind: 'image', mediaObjectId: `${id}-media`, width: 400, height: 300 } } }) as Workflow['nodes'][number]
  snapshot.nodes.push(upload('up-a', 0), upload('up-b', 420))
  snapshot.nodes[0]!.data.mediaSlots = { inputImages: [{ id: 'slot-a', slot: 'inputImages', order: 0, required: true, source: { type: 'media_object', mediaObjectId: 'up-a-media' } }] }
  snapshot.nodes[1]!.data.mediaSlots = { inputImages: [{ id: 'slot-b', slot: 'inputImages', order: 0, required: true, source: { type: 'media_object', mediaObjectId: 'up-b-media' } }] }
  snapshot.edges = [
    { id: 'edge-a', source: 'up-a', target: 'node', type: 'media', data: { connection: { kind: 'media_link', targetSlot: 'inputImages', targetSlotItemId: 'slot-a' } } },
    { id: 'edge-b', source: 'up-b', target: 'empty-node', type: 'media', data: { connection: { kind: 'media_link', targetSlot: 'inputImages', targetSlotItemId: 'slot-b' } } },
  ] as Workflow['edges']
  const { errors } = await openCanvas(page, { snapshot })
  const shell = page.locator('.mina-wc-flow-shell')
  const opacity = (id: string) => page.locator(`.react-flow__edge[data-id="${id}"] .mina-wc-media-edge-shell`).evaluate(element => Number(getComputedStyle(element).opacity))
  await expect(page.locator('.react-flow__edge')).toHaveCount(2)
  await expect(shell).not.toHaveAttribute('data-edge-focus')
  await page.locator('.react-flow__node[data-id="empty-node"]').click()
  await expect(shell).toHaveAttribute('data-edge-focus', 'true')
  await expect.poll(() => opacity('edge-a')).toBeLessThan(0.2)
  expect(await opacity('edge-b')).toBe(1)
  await page.screenshot({ path: testInfo.outputPath('edge-focus.png') })
  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 20 } })
  await expect(shell).not.toHaveAttribute('data-edge-focus')
  await expect.poll(() => opacity('edge-a')).toBe(1)
  expect(errors).toEqual([])
})
