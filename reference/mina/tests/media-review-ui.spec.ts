import { expect, test, type Page } from '@playwright/test'

import { languageModelCatalog } from './language-model-catalog.fixture'
import { modelPreferences } from './model-preferences.fixture'

/**
 * 真人素材备案: a Volcengine video connection carries its own registration settings, saving checks
 * them at once, and real-person mode can only be turned on while some connection's registration works.
 */
const now = '2026-10-11T08:00:00.000Z'
const shots = 'temp/media-review'
const healthy = { state: 'healthy', failures: 0 }
const platform = { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env' }
const config = { mainModel: 'gpt-5.5', chatModel: 'gpt-5.5', fastModel: '', judgeModel: '', providerName: 'platform', structuredOutputMode: 'schema', timeoutMs: 120000, imageModels: [], videoModels: [] }

async function signIn(page: Page, role: 'admin' | 'user') {
  const user = { id: 'u', username: 'mina', displayName: 'Mina Studio', email: 'a@example.test', createdAt: now, updatedAt: now, role }
  const auth = { session: { id: 's', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript((value) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(value))
  }, auth)
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/auth/methods', route => route.fulfill({ json: { hasPassword: true } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: platform } }))
  await page.route('**/api/admin/system-settings/models', route => route.fulfill({ json: { items: [] } }))
  // The new-canvas dialog and the canvas header also pick the assistant's model.
  await page.route('**/api/language-models/preferences*', route => route.fulfill({ json: modelPreferences() }))
  await page.route(url => url.pathname === '/api/language-models', route => route.fulfill({ json: { items: languageModelCatalog() } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

const channel = (id: string, name: string, upstream: string, overrides: Record<string, unknown> = {}) => ({
  id, provider: 'volcengine', upstream, name, baseUrl: '', siteUrls: {}, keyPreview: `••••${id.slice(-4)}`, models: [], modelAliases: {}, endpoints: {},
  weight: 100, enabled: true, position: 0, origin: 'database', revision: 1, health: healthy, traffic: { success: 0, failure: 0 }, updatedAt: now, ...overrides,
})

test('admin: a Volcengine connection is set up for real-person registration and says whether it works', async ({ page }) => {
  await signIn(page, 'admin')
  const saves: Record<string, unknown>[] = []
  let binding: Record<string, unknown> | undefined
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: {
    encryptionAvailable: true, traffic: { scope: 'cluster', windowMinutes: 60 },
    items: (['google', 'volcengine', 'openai', 'llm'] as const).map(provider => ({ provider, revision: 0, source: 'env', config, routes: [],
      channels: provider === 'volcengine' ? [
        channel('official', 'Volcengine · 官方', 'volcengine', { lastSuccessAt: now, traffic: { success: 42, failure: 0 } }),
        channel('mogu-video', '蘑菇云视频', 'mogu', { models: ['doubao-seedance-2-0-260128'] }),
        channel('own-relay', '自建中转', 'custom', { baseUrl: 'https://relay.example.test/api/v3', models: ['doubao-seedance-2-0-260128'] }),
      ] : [] })),
  } }))
  await page.route('**/api/admin/media-review/bindings', route => route.fulfill({ json: { items: binding ? [binding] : [] } }))
  await page.route('**/api/admin/media-review/bindings/official', route => {
    const input = route.request().postDataJSON() as Record<string, unknown>
    saves.push(input)
    // The first try has the wrong secret; the second works.
    binding = saves.length === 1
      ? { connection: { type: 'platform_channel', id: 'official' }, upstream: 'volcengine', config: input.config, keyPreview: 'AKLT…0001', status: 'unavailable', errorCode: 'auth_failed', checkedAt: now }
      : { connection: { type: 'platform_channel', id: 'official' }, upstream: 'volcengine', config: input.config, keyPreview: 'AKLT…0001', status: 'ready', spaceLabel: 'mina-assets · default', checkedAt: now }
    return route.fulfill({ json: { item: binding } })
  })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /Volcengine/ }).click()
  const list = page.getByRole('region', { name: /^连接/ })
  const official = list.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Volcengine · 官方' }) })
  const mogu = list.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '蘑菇云视频' }) })
  const relay = list.getByRole('listitem').filter({ has: page.getByRole('heading', { name: '自建中转' }) })
  await expect(official.getByText('未设置')).toBeVisible()
  // 蘑菇云 registers with the connection's own key: nothing to fill in, only turned on.
  await expect(mogu.getByRole('button', { name: '开启', exact: true })).toBeVisible()
  await expect(mogu.getByRole('button', { name: '设置' })).toHaveCount(0)
  await expect(relay.getByText('该渠道暂不支持真人素材备案', { exact: false })).toBeVisible()
  await page.screenshot({ path: `${shots}/admin-list.png`, fullPage: true })

  await official.getByRole('button', { name: '设置' }).click()
  const dialog = page.getByRole('dialog', { name: '真人素材备案' })
  await expect(dialog.getByLabel('项目')).toHaveValue('default')
  await expect(dialog.getByRole('link', { name: '获取 Access Key' })).toHaveAttribute('href', 'https://console.volcengine.com/iam/keymanage')
  await dialog.getByLabel('Access Key ID').fill('AKLTexample0001')
  await page.screenshot({ path: `${shots}/admin-dialog.png`, fullPage: true })
  await dialog.getByRole('button', { name: '保存并检查' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('请同时填写 Access Key ID 和 Secret Access Key。')
  await dialog.getByLabel('Secret Access Key').fill('wrong-secret-0001')
  await dialog.getByRole('button', { name: '保存并检查' }).click()
  // Saving checks at once: the reason it cannot work is shown in the dialog.
  await expect(dialog.getByText('Access Key 未通过验证', { exact: false })).toBeVisible()
  await expect(dialog.getByText('不可用')).toBeVisible()
  await page.screenshot({ path: `${shots}/admin-dialog-failed.png`, fullPage: true })
  await dialog.getByLabel('Access Key ID').fill('AKLTexample0001')
  await dialog.getByLabel('Secret Access Key').fill('right-secret-0001')
  await dialog.getByRole('button', { name: '保存并检查' }).click()
  await expect(dialog).toHaveCount(0)
  expect(saves.at(-1)).toEqual({ upstream: 'volcengine', config: { region: 'cn-beijing', projectName: 'default' }, secret: { accessKeyId: 'AKLTexample0001', secretAccessKey: 'right-secret-0001' } })
  await expect(official.getByText('可用', { exact: true })).toBeVisible()
  await page.screenshot({ path: `${shots}/admin-list-ready.png`, fullPage: true })

  // Managing it again keeps the saved secret unless a new one is typed.
  await official.getByRole('button', { name: '管理' }).click()
  await expect(page.getByRole('dialog').getByText('素材库：mina-assets · default')).toBeVisible()
  await expect(page.getByRole('dialog').getByLabel('Secret Access Key')).toHaveAttribute('placeholder', '留空沿用已保存的密钥')
  await page.getByRole('dialog').getByRole('button', { name: '保存并检查' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(saves.at(-1)).toEqual({ upstream: 'volcengine', config: { region: 'cn-beijing', projectName: 'default' } })
})

const catalog = { items: [
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { size: '2K' }, displayName: 'Seedream 5.0 Pro', fields: [], kind: 'image_generation', model: 'doubao-seedream-5-0-pro-260628', provider: 'volcengine' },
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { ratio: '16:9', resolution: '720p', durationSeconds: 5 }, displayName: 'Seedance 2.0', fields: [], kind: 'video_generation', model: 'doubao-seedance-2-0-260128', provider: 'volcengine' },
  { available: true, billingMode: 'platform_credit', capabilities: {}, defaults: { aspectRatio: '16:9', resolution: '720p', durationSeconds: 8 }, displayName: 'Veo 3.1', fields: [], kind: 'video_generation', model: 'veo-3.1-generate-preview', provider: 'google' },
] }
const profile = {
  imageDefaults: { providerName: 'volcengine', model: 'doubao-seedream-5-0-pro-260628', size: '2K', params: { size: '2K' } },
  videoDefaults: { providerName: 'google', model: 'veo-3.1-generate-preview', aspectRatio: '16:9', resolution: '720p', defaultDurationSeconds: 8, characterImageFallback: false, params: { durationSeconds: 8 } },
}

async function newCanvas(page: Page, available: boolean, { layerFails = false } = {}) {
  await signIn(page, 'user')
  const layers: Record<string, unknown>[] = []
  await page.route('**/api/projects/overview', route => route.fulfill({ json: { projects: [], ungroupedWorkflows: [] } }))
  await page.route(url => url.pathname === '/api/tasks/models', route => route.fulfill({ json: catalog }))
  await page.route(url => url.pathname === '/api/agent/generation-profile', route => route.fulfill({ json: { item: { id: 'p', accountId: 'a', ...profile } } }))
  await page.route('**/api/media-review/availability', route => route.fulfill({ json: available
    ? { available: true, source: 'platform', models: [{ provider: 'volcengine', model: 'doubao-seedance-2-0-260128' }] }
    : { available: false, source: 'account', models: [], reason: 'not_configured' } }))
  await page.route(url => url.pathname === '/api/agent/generation-profile/layer', route => {
    layers.push(route.request().postDataJSON())
    if (layerFails) return route.fulfill({ status: 409, json: { error: { code: 'REAL_PERSON_UNAVAILABLE', message: '真人模式当前不可用' } } })
    return route.fulfill({ json: { item: { scope: { type: 'workflow', id: 'w' }, imageDefaults: null, videoDefaults: null, realPersonMode: null }, inherited: { ...profile, imageSource: 'account', videoSource: 'account' } } })
  })
  await page.route('**/api/workflows', route => route.request().method() === 'POST'
    ? route.fulfill({ status: 201, json: { item: { id: 'w', accountId: 'a', name: '街头采访', version: 1, nodes: [], edges: [], createdAt: now, updatedAt: now } } })
    : route.fulfill({ json: { items: [] } }))
  await page.setViewportSize({ width: 1280, height: 860 })
  await page.goto('/projects')
  await page.getByRole('button', { name: '新建画布', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: '新建画布' })
  await dialog.getByRole('textbox').fill('街头采访')
  return { dialog, layers }
}

test('a new canvas can start in real-person mode only while registration works', async ({ page }) => {
  const { dialog, layers } = await newCanvas(page, true)
  const mode = dialog.getByRole('combobox', { name: '真人模式' })
  await expect(mode).toHaveText('默认关闭')
  await expect(dialog.getByText('平台视频服务已就绪')).toBeVisible()
  await mode.click()
  await page.getByRole('option', { name: '开', exact: true }).click()
  // The account's video default cannot run in real-person mode: the dialog says so before creating.
  await expect(dialog.getByRole('alert')).toHaveText('Veo 3.1 不支持真人模式，请选择 Seedance 2.0 或 2.5。')
  await dialog.getByRole('button', { name: /^视频模型：/ }).click()
  await dialog.getByRole('combobox', { name: '视频模型' }).click()
  await expect(page.getByRole('option', { name: 'Veo 3.1', exact: true })).toHaveCount(0)
  await page.getByRole('option', { name: /Seedance 2.0/ }).click()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await page.screenshot({ path: `${shots}/new-canvas-on.png` })
  await dialog.getByRole('button', { name: '创建', exact: true }).click()
  await expect.poll(() => layers.length).toBe(1)
  expect(layers[0]).toMatchObject({ scope: { type: 'workflow', id: 'w' }, realPersonMode: true })
})

test('without working registration, turning it on is not offered and the line says where to fix it', async ({ page }) => {
  const { dialog } = await newCanvas(page, false)
  await expect(dialog.getByText('当前视频服务还没有设置真人素材备案。', { exact: false })).toBeVisible()
  await expect(dialog.getByRole('link', { name: '去设置' })).toHaveAttribute('href', '/account/ai-credentials')
  await dialog.getByRole('combobox', { name: '真人模式' }).click()
  await expect(page.getByRole('option', { name: '开', exact: true })).toHaveAttribute('data-disabled', '')
  await page.screenshot({ path: `${shots}/new-canvas-unavailable.png` })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: `${shots}/new-canvas-mobile.png`, fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('when the new canvas\'s choices cannot be saved, the person is told instead of finding out from a failed video', async ({ page }) => {
  const { dialog } = await newCanvas(page, true, { layerFails: true })
  await dialog.getByRole('combobox', { name: '真人模式' }).click()
  await page.getByRole('option', { name: '开', exact: true }).click()
  await dialog.getByRole('button', { name: '创建', exact: true }).click()
  await expect(page.getByText('画布已创建，但模型偏好没有保存', { exact: false })).toBeVisible()
  await expect(page).toHaveURL(/\/canvas\/w$/)
})

test('a canvas changes its models and real-person mode any time from its header', async ({ page }) => {
  await signIn(page, 'user')
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 })) } }))
  let layer: Record<string, unknown> = { scope: { type: 'workflow', id: 'w' }, imageDefaults: null, videoDefaults: null, realPersonMode: true }
  const saves: Record<string, unknown>[] = []
  await page.route(url => url.pathname === '/api/tasks/models', route => route.fulfill({ json: catalog }))
  await page.route('**/api/media-review/availability', route => route.fulfill({ json: { available: true, source: 'account', models: [{ provider: 'volcengine', model: 'doubao-seedance-2-0-260128' }] } }))
  await page.route(url => url.pathname === '/api/agent/generation-profile/layer', route => {
    if (route.request().method() === 'PUT') {
      const input = route.request().postDataJSON() as Record<string, unknown>
      saves.push(input)
      layer = { ...layer, ...input }
    }
    return route.fulfill({ json: { item: layer, inherited: { ...profile, imageSource: 'account', videoSource: 'account', realPersonMode: false, realPersonSource: 'platform' } } })
  })
  await page.route(url => url.pathname === '/api/workflows/w', route => route.fulfill({ json: { item: { id: 'w', accountId: 'a', name: '街头采访', version: 1, nodes: [], edges: [], createdAt: now, updatedAt: now } } }))
  await page.goto('/canvas/w')
  const open = page.getByRole('button', { name: '打开本画布的生成设置' })
  await expect(open).toContainText('真人模式')
  await page.screenshot({ path: `${shots}/canvas-header.png` })
  await open.click()
  const sheet = page.getByRole('dialog', { name: '本画布的模型偏好' })
  await expect(sheet.getByRole('combobox', { name: '真人模式' })).toHaveText('开')
  // The assistant's own model is chosen right here, starting from the account default.
  await expect(sheet.getByRole('combobox', { name: 'AI 助理模型' })).toContainText('账户默认')
  await page.screenshot({ path: `${shots}/canvas-settings.png` })
  await sheet.getByRole('combobox', { name: '真人模式' }).click()
  await page.getByRole('option', { name: '关', exact: true }).click()
  await expect.poll(() => saves.at(-1)?.realPersonMode).toBe(false)
  await page.keyboard.press('Escape')
  await expect(open).not.toContainText('真人模式')
  await page.setViewportSize({ width: 390, height: 844 })
  await open.click()
  await page.screenshot({ path: `${shots}/canvas-settings-mobile.png` })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('a video that failed on a real face offers real-person mode right on the node', async ({ page }) => {
  await signIn(page, 'user')
  let layer: Record<string, unknown> = { scope: { type: 'workflow', id: 'w' }, imageDefaults: null, videoDefaults: null, realPersonMode: null }
  const saves: Record<string, unknown>[] = []
  const video = { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128', prompt: '她回头看向镜头', params: { ratio: '16:9', durationSeconds: 5, resolution: '720p' } }
  await page.route(url => url.pathname === '/api/tasks/models', route => route.fulfill({ json: catalog }))
  await page.route('**/api/media-review/availability', route => route.fulfill({ json: { available: true, source: 'account', models: [{ provider: 'volcengine', model: 'doubao-seedance-2-0-260128' }] } }))
  await page.route(url => url.pathname === '/api/agent/generation-profile/layer', route => {
    if (route.request().method() === 'PUT') {
      const input = route.request().postDataJSON() as Record<string, unknown>
      saves.push(input)
      layer = { ...layer, ...input }
    }
    return route.fulfill({ json: { item: layer, inherited: { ...profile, imageSource: 'account', videoSource: 'account', realPersonMode: false, realPersonSource: 'platform' } } })
  })
  await page.route(url => url.pathname === '/api/workflows/w', route => route.fulfill({ json: { viewerRole: 'owner', nodeRuntime: [], item: {
    id: 'w', accountId: 'a', name: '街头采访', version: 1, createdAt: now, updatedAt: now, edges: [],
    nodes: [{ id: 'shot', type: 'video_generation', position: { x: 240, y: 160 },
      data: { nodeType: 'video_generation', title: '回头镜头', config: { task: video }, mediaSlots: {}, mediaView: { taskId: 'face-task' } } }],
  } } }))
  await page.route(url => url.pathname === '/api/tasks/face-task', route => route.fulfill({ json: { item: {
    id: 'face-task', accountId: 'a', kind: 'video_generation', mode: 'async', provider: 'volcengine', model: video.model,
    config: { ...video, media: {} }, cost: { estimatedCost: 1, usage: { metric: 'token', amount: 1 } }, status: 'failed', createdAt: now, updatedAt: now,
    error: { code: 'PROVIDER_REAL_PERSON_REJECTED', messageKey: 'api_error_provider_real_person_rejected',
      message: '参考素材里有真人人脸，Volcengine 不允许直接使用。在「生成设置」中开启真人模式后重试，参考图会先完成真人素材备案再生成。' },
  } } }))
  await page.goto('/canvas/w')
  const node = page.locator('.mina-wc-media-node')
  await expect(node.getByText('参考图含真人人脸')).toBeVisible()
  // Close enough to read the node as a person would.
  await page.getByRole('button', { name: '缩放比例' }).click()
  await page.getByRole('button', { name: '缩放至100%' }).click()
  await page.keyboard.press('Escape')
  await node.screenshot({ path: `${shots}/node-real-person-rejected.png` })
  await node.getByRole('button', { name: /开启真人模式/ }).click()
  const sheet = page.getByRole('dialog', { name: '本画布的模型偏好' })
  await expect(sheet).toBeVisible()
  await sheet.getByRole('combobox', { name: '真人模式' }).click()
  await page.getByRole('option', { name: '开', exact: true }).click()
  await expect.poll(() => saves.at(-1)?.realPersonMode).toBe(true)
  await page.screenshot({ path: `${shots}/node-real-person-settings.png` })
})
