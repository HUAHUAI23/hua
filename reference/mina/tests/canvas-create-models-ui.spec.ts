import { modelPreferences } from './model-preferences.fixture'
import { expect, test, type Page } from '@playwright/test'

const now = '2026-10-04T01:00:00.000Z'
const user = { id: 'u', username: 'mina', displayName: 'Mina', email: 'a@example.test', createdAt: now, updatedAt: now, role: 'user' }

const imageFrame = {
  ratios: ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'].map((value) => ({ label: value, value })),
  resolutionKey: 'size',
  resolutions: [{ label: '1K', value: '1K' }, { label: '1.5K', value: '1.5K' }, { label: '2K', value: '2K' }],
  sizes: {
    '1K': { '1:1': '1024x1024', '16:9': '1280x720' },
    '1.5K': { '1:1': '1536x1536', '16:9': '2048x1152' },
    '2K': { '1:1': '2048x2048', '4:3': '2304x1728', '3:4': '1728x2304', '16:9': '2560x1440', '9:16': '1440x2560', '3:2': '2496x1664', '2:3': '1664x2496', '21:9': '3024x1296' },
  },
}
const videoFrame = {
  ratioKey: 'aspectRatio',
  ratios: [{ label: '16:9', value: '16:9' }, { label: '9:16', value: '9:16' }],
  resolutionKey: 'resolution',
  resolutions: [{ label: '720p', value: '720p' }, { label: '1080p', value: '1080p' }],
}
const catalog = { items: [
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { size: '2048x2048' }, displayName: 'Seedream 5.0', fields: [], frame: imageFrame, kind: 'image_generation', model: 'seedream', provider: 'volcengine' },
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { size: '2K', count: 1 }, displayName: 'Seedream 5.5',
    fields: [{ key: 'size', label: 'Size', kind: 'select', section: 'basic', defaultValue: '2K' }],
    frame: { ...imageFrame, sizes: { ...imageFrame.sizes, '1.5K': { ...imageFrame.sizes['1.5K'], '3:2': '1872x1248' } } },
    kind: 'image_generation', model: 'doubao-seedream-5-5-261028', provider: 'volcengine' },
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { ratio: '16:9', resolution: '720p', durationSeconds: 5 }, displayName: 'Volcengine Doubao Seedance 2 0 260128', fields: [], kind: 'video_generation', model: 'seedance', provider: 'volcengine' },
  { available: true, billingMode: 'byok', capabilities: {}, defaults: { aspectRatio: '9:16', resolution: '1080p', durationSeconds: 8 }, displayName: 'Veo 3.1', frame: videoFrame,
    fields: [{ key: 'durationSeconds', label: 'Duration', kind: 'integer', section: 'basic', options: [{ label: '4', value: '4' }, { label: '8', value: '8' }] }], kind: 'video_generation', model: 'veo', provider: 'google' },
  // Not runnable for this account: it must never be offered.
  { available: false, billingMode: 'platform_credit', capabilities: {}, defaults: {}, displayName: 'Kling 2.5', fields: [], kind: 'video_generation', model: 'kling', provider: 'kling' },
] }

const accountProfile = { item: {
  id: 'generation_profile_1', accountId: 'account_1',
  imageDefaults: { providerName: 'volcengine', model: 'seedream', size: '2048x2048', params: { size: '2048x2048' } },
  videoDefaults: { providerName: 'volcengine', model: 'seedance', aspectRatio: '16:9', resolution: '720p', defaultDurationSeconds: 5, characterImageFallback: true, params: { durationSeconds: 5, ratio: '16:9', resolution: '720p' } },
} }

async function setup(page: Page) {
  const auth = { session: { id: 's', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  const layerRequests: unknown[] = []
  const created: string[] = []
  const createdInputs: Record<string, unknown>[] = []
  await page.addInitScript((auth) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, auth)
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/language-models/preferences*', route => route.fulfill({ json: modelPreferences() }))
  await page.route('**/api/projects/overview', route => route.fulfill({ json: { projects: [], ungroupedWorkflows: [] } }))
  await page.route(url => url.pathname === '/api/tasks/models', route => route.fulfill({ json: catalog }))
  await page.route(url => url.pathname === '/api/agent/generation-profile', route => route.fulfill({ json: accountProfile }))
  await page.route(url => url.pathname === '/api/agent/generation-profile/layer', route => {
    layerRequests.push(route.request().postDataJSON())
    return route.fulfill({ json: { item: { scope: { type: 'workflow', id: 'workflow_new' }, imageDefaults: null, videoDefaults: null }, inherited: { ...accountProfile.item, imageSource: 'account', videoSource: 'account' } } })
  })
  await page.route('**/api/workflows', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { items: [] } })
    created.push(route.request().postDataJSON().name)
    createdInputs.push(route.request().postDataJSON())
    return route.fulfill({ status: 201, json: { item: { id: 'workflow_new', accountId: 'account_1', name: 'Opening scene', version: 1, nodes: [], edges: [], createdAt: now, updatedAt: now } } })
  })
  await page.setViewportSize({ width: 1280, height: 760 })
  return { created, createdInputs, layerRequests }
}

test('a new canvas starts on the account models and can set its own model and frame before it exists', async ({ page }) => {
  const state = await setup(page)
  await page.goto('/projects')
  await page.getByRole('button', { name: '新建画布', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '新建画布' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('textbox').fill('Opening scene')

  const image = dialog.getByRole('button', { name: /^图片模型：/ })
  const video = dialog.getByRole('button', { name: /^视频模型：/ })
  await expect(image).toContainText('Seedream 5.0')
  await expect(image).toContainText('1:1 · 2K')
  await expect(image).toContainText('默认')
  await expect(video).toContainText('Volcengine Doubao Seedance 2 0 260128')
  await page.screenshot({ path: 'temp/canvas-create-models.png' })

  // Settings open in place, under the row, and the name field stays in view.
  await image.click()
  await expect(image).toHaveAttribute('aria-expanded', 'true')
  await expect(dialog.getByRole('textbox')).toBeInViewport()
  await page.screenshot({ path: 'temp/canvas-create-models-image-open.png' })
  // Changing the frame of a followed model pins that model with the new frame.
  await dialog.getByRole('button', { name: '16:9', exact: true }).click()
  await expect(image).toContainText('16:9 · 2K')
  await expect(image).not.toContainText('默认')

  // Opening the other row closes this one.
  await video.click()
  await expect(image).toHaveAttribute('aria-expanded', 'false')
  const model = dialog.getByRole('combobox', { name: '视频模型', exact: true })
  await model.click()
  await expect(page.getByRole('option', { name: 'Kling 2.5' })).toHaveCount(0)
  await page.getByRole('option', { name: /Veo 3.1/ }).click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '4 秒', exact: true }).click()
  await expect(video).toContainText('Veo 3.1')
  await expect(video).toContainText('4 秒')
  await page.screenshot({ path: 'temp/canvas-create-models-pinned.png' })

  await dialog.getByRole('button', { name: '创建', exact: true }).click()
  await expect.poll(() => state.layerRequests).toHaveLength(1)
  expect(state.created).toEqual(['Opening scene'])
  expect(state.layerRequests[0]).toMatchObject({
    scope: { id: 'workflow_new', type: 'workflow' },
    imageDefaults: { model: 'seedream', size: '2560x1440', params: { size: '2560x1440' } },
    // Seeded from the model's own defaults, carrying the account's other choices along.
    videoDefaults: { providerName: 'google', model: 'veo', aspectRatio: '9:16', defaultDurationSeconds: 4, characterImageFallback: true },
  })
})

test('a new canvas saves Seedream 5.5 frame presets from its model grid', async ({ page }) => {
  const state = await setup(page)
  await page.goto('/projects')
  await page.getByRole('button', { name: '新建画布', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '新建画布' })
  await dialog.getByRole('textbox').fill('Seedream 5.5 canvas')
  const image = dialog.getByRole('button', { name: /^图片模型：/ })
  await image.click()
  const model = dialog.getByRole('combobox', { name: '图片模型', exact: true })
  await model.click()
  await page.getByRole('option', { name: /Seedream 5\.5/ }).click()
  await dialog.getByRole('button', { name: '1.5K', exact: true }).click()
  await dialog.getByRole('button', { name: '3:2', exact: true }).click()
  await expect(image).toContainText('3:2 · 1.5K')
  await dialog.getByRole('button', { name: '创建', exact: true }).click()
  await expect.poll(() => state.layerRequests[0]).toMatchObject({
    imageDefaults: {
      providerName: 'volcengine',
      model: 'doubao-seedream-5-5-261028',
      size: '1872x1248',
      params: { size: '1872x1248' },
    },
  })
})

test('leaving both models on follow creates the canvas without writing a layer', async ({ page }) => {
  const state = await setup(page)
  await page.goto('/projects')
  await page.getByRole('button', { name: '新建画布', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '新建画布' })
  await dialog.getByRole('textbox').fill('Opening scene')
  await dialog.getByRole('button', { name: '创建', exact: true }).click()
  await expect.poll(() => state.created).toEqual(['Opening scene'])
  expect(state.layerRequests).toEqual([])
})


test('creating a canvas may override the inherited assistant without writing account defaults', async ({ page }) => {
  const state = await setup(page)
  const accountWrites: unknown[] = []
  await page.route('**/api/language-models/preferences*', route => {
    if (route.request().method() !== 'GET') accountWrites.push(route.request().postDataJSON())
    return route.fulfill({ json: modelPreferences() })
  })
  await page.goto('/projects')
  await page.getByRole('button', { name: '新建画布', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '新建画布' })
  const model = dialog.getByRole('combobox', { name: 'AI 助理模型' })
  await expect(model).toHaveText(/账户默认 · Gemini 3.7 Flash/)
  await model.click()
  await page.getByRole('option', { name: /Claude Sonnet/ }).click()
  await dialog.getByRole('textbox').fill('Opening scene')
  await dialog.getByRole('button', { name: '创建', exact: true }).click()
  await expect.poll(() => state.createdInputs[0]).toMatchObject({ assistantModel: 'claude-sonnet-5-5' })
  expect(accountWrites).toEqual([])
})
