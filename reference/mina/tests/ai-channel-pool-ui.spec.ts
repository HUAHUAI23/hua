import { test, expect, type Page } from '@playwright/test'

const now = '2026-10-08T01:00:00.000Z'
const inTwoMinutes = () => new Date(Date.now() + 2 * 60_000).toISOString()
const platform = { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env' }
const user = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: now, updatedAt: now, role: 'admin' }
const mediaConfig = { mainModel: '', chatModel: '', fastModel: '', judgeModel: '', providerName: 'volcengine', structuredOutputMode: 'schema', timeoutMs: 180000, imageModels: [], videoModels: [] }
const healthy = { state: 'healthy', failures: 0 }

async function setup(page: Page, role = 'admin', locale = 'zh-Hans') {
  const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: { ...user, role } }
  await page.addInitScript(({ auth, locale }) => {
    localStorage.setItem('mina.locale', locale)
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, { auth, locale })
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: auth.user } }))
  await page.route('**/api/auth/methods', route => route.fulfill({ json: { hasPassword: true } }))
  await page.route('**/api/auth/config', route => route.fulfill({ json: { registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: true, smsLoginEnabled: true, smsRegistrationEnabled: true } }))
  await page.route('**/api/admin/system-settings/models', route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: platform } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

const channel = (id: string, name: string, overrides: Record<string, unknown> = {}) => ({
  id, provider: 'volcengine', name, baseUrl: `https://${id}.relay.example/api/v3`, keyPreview: `••••${id.slice(-4)}`, models: [], modelAliases: {},
  weight: 100, enabled: true, position: 0, origin: 'database', revision: 1, health: healthy, traffic: { success: 0, failure: 0 }, updatedAt: now, ...overrides,
})

function adminOverview() {
  const channels = [
    channel('relay-a', '中转 A', { weight: 60, traffic: { success: 412, failure: 3 }, lastSuccessAt: now }),
    channel('relay-b', '中转 B', { weight: 20, traffic: { success: 131, failure: 9 }, health: { state: 'cooling', failures: 2, fault: 'rate_limited', until: inTwoMinutes() }, lastErrorAt: now, lastErrorCode: 'PROVIDER_RATE_LIMITED' }),
    channel('official', '官方直连', { baseUrl: '', weight: 20, traffic: { success: 128, failure: 0 }, lastSuccessAt: now }),
    channel('seedance-key', 'Seedance 专用', { weight: 0, models: ['doubao-seedance-2-0-260128', 'doubao-seedance-2-0-fast-260128'] }),
  ]
  const route = (model: string, capability: string, weights: Record<string, number>, custom = false) => ({ model, capability, custom, weights })
  const defaults = { 'relay-a': 60, 'relay-b': 20, official: 20 }
  return {
    encryptionAvailable: true,
    traffic: { scope: 'cluster', windowMinutes: 60 },
    items: [
      { provider: 'google', source: 'env', revision: 0, config: { ...mediaConfig, providerName: 'google' }, channels: [], routes: [] },
      { provider: 'volcengine', source: 'database', revision: 2, updatedAt: now, config: mediaConfig, channels, routes: [
        route('doubao-seedream-5-0-pro-260628', 'image', { 'relay-a': 50, 'relay-b': 0, official: 50 }, true),
        route('doubao-seedream-5-5-261028', 'image', defaults),
        route('doubao-seedance-2-0-260128', 'video', { ...defaults, 'seedance-key': 0 }),
        route('doubao-seedance-2-0-fast-260128', 'video', { ...defaults, 'seedance-key': 0 }),
      ] },
      { provider: 'openai', source: 'env', revision: 0, config: { ...mediaConfig, providerName: 'openai' }, channels: [
        { ...channel('env:openai', 'OpenAI', { origin: 'env', baseUrl: 'https://api.openai.com/v1', revision: 0, provider: 'openai' }) },
      ], routes: [] },
      { provider: 'llm', source: 'database', revision: 1, config: { ...mediaConfig, providerName: 'platform', mainModel: 'deepseek-chat', chatModel: 'deepseek-chat' }, channels: [], routes: [] },
    ],
  }
}

test('admin channels: shares, health and a per-model split read at a glance', async ({ page }) => {
  await setup(page)
  let overview = adminOverview()
  let savedRoute: unknown
  let created: unknown
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: overview }))
  await page.route('**/api/admin/system-settings/volcengine/routes', route => {
    savedRoute = route.request().postDataJSON()
    const body = savedRoute as { model: string; weights: Record<string, number> }
    overview = { ...overview, items: overview.items.map(item => item.provider !== 'volcengine' ? item : { ...item, routes: item.routes.map(entry => entry.model === body.model ? { ...entry, custom: true, weights: { ...entry.weights, ...body.weights } } : entry) }) }
    return route.fulfill({ json: overview })
  })
  await page.route('**/api/admin/system-settings/google/channels', route => { created = route.request().postDataJSON(); return route.fulfill({ status: 201, json: overview }) })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /Volcengine/ }).click()
  const channels = page.getByRole('region', { name: /^连接/ })
  await expect(channels.getByRole('heading', { name: '中转 A' })).toBeVisible()
  await expect(channels.getByText('暂时跳过 · 2 分钟后重试')).toBeVisible()
  await expect(channels.getByText('60%', { exact: true })).toBeVisible()
  await expect(channels.getByText('备用', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'temp/ai-channel-pool/admin-volcengine-desktop.png', fullPage: true })

  const routes = page.getByRole('region', { name: '模型分流' })
  await expect(routes.getByText('单独设置')).toBeVisible()
  await routes.getByRole('listitem').filter({ hasText: 'Seedream 5.5' }).getByRole('button', { name: '调整' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '调整「Seedream 5.5」的分流' })).toBeVisible()
  await dialog.getByLabel('中转 B 的比例').fill('0')
  await dialog.getByLabel('中转 B 的比例').blur()
  await expect(dialog.getByText('75%', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'temp/ai-channel-pool/admin-split-dialog.png' })
  await dialog.getByRole('button', { name: '保存更改' }).click()
  await expect(dialog).toHaveCount(0)
  expect(savedRoute).toEqual({ model: 'doubao-seedream-5-5-261028', weights: { 'relay-a': 60, 'relay-b': 0, official: 20 } })

  await page.getByRole('tab', { name: /Google/ }).click()
  await expect(page.getByText('还没有连接。添加一条连接后，平台就能使用 Google 的模型。')).toBeVisible()
  await page.getByRole('button', { name: '添加连接' }).click()
  const add = page.getByRole('dialog')
  // The channel starts at the provider's own API, whose address is fixed and only named.
  await expect(add.getByRole('radio', { name: /^官方/ })).toHaveAttribute('aria-checked', 'true')
  await expect(add.getByText('请求发往官方地址 generativelanguage.googleapis.com')).toBeVisible()
  await expect(add.getByLabel('接口地址')).toHaveCount(0)
  await add.getByLabel('名称').fill('官方直连')
  await add.getByLabel('API 密钥', { exact: true }).fill('google-test-key-1234')
  await page.screenshot({ path: 'temp/ai-channel-pool/admin-add-channel.png' })
  await add.getByRole('button', { name: '保存更改' }).click()
  expect(created).toMatchObject({ upstream: 'google', name: '官方直连', apiKey: 'google-test-key-1234', baseUrl: '', weight: 100, models: [] })

  await page.getByRole('tab', { name: /OpenAI/ }).click()
  await expect(page.getByRole('region', { name: /^连接/ }).getByText('环境变量', { exact: true })).toBeVisible()
  // The saved toast belongs to the desktop layout; measure the page once it has gone.
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 10_000 })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('tab', { name: /Volcengine/ }).click()
  await page.screenshot({ path: 'temp/ai-channel-pool/admin-volcengine-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

const connection = (id: string, label: string, provider: string, capability: string, overrides: Record<string, unknown> = {}) => ({
  id, label, provider, capability, state: 'active', verificationStatus: 'verified', keyPreview: `…${id.slice(-4)}`, weight: 100, health: healthy,
  providerConfig: provider === 'openai_compatible'
    ? { provider, capability, baseUrl: 'https://llm.example/v1', mainModel: 'deepseek-chat', supportsStructuredOutputs: true }
    : { provider, capability, allowedModels: [], ...(provider === 'volcengine' ? { modelAliases: {} } : {}) },
  createdAt: now, updatedAt: now, ...overrides,
})

test('account connections: one switch per purpose, a pool split and live status per connection', async ({ page }) => {
  await setup(page, 'user')
  let items = [
    connection('google-main', 'Google 主账号', 'google', 'image', { weight: 100 }),
    connection('volc-relay', '火山中转', 'volcengine', 'image', { weight: 300, health: { state: 'cooling', failures: 1, fault: 'unavailable', until: inTwoMinutes() } }),
    connection('volc-video', '火山视频', 'volcengine', 'video'),
    connection('deepseek', 'DeepSeek', 'openai_compatible', 'llm'),
  ]
  const settings = [
    { capability: 'image', source: 'user', revision: 3 },
    { capability: 'video', source: 'system', revision: 0 },
    { capability: 'llm', source: 'user', revision: 1 },
  ]
  let saved: Record<string, unknown> | undefined
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items, settings } }))
  await page.route('**/api/account/ai-credentials/settings/image', route => {
    saved = route.request().postDataJSON()
    const weights = (saved?.weights ?? {}) as Record<string, number>
    items = items.map(item => item.id in weights ? { ...item, weight: weights[item.id]! } : item)
    settings[0] = { capability: 'image', source: String(saved?.source), revision: 4 }
    return route.fulfill({ json: { item: settings[0] } })
  })
  await page.goto('/account/ai-credentials')
  await expect(page.getByRole('radio', { name: '我的连接' }).first()).toHaveAttribute('data-state', 'on')
  await expect(page.getByText('占 75%')).toBeVisible()
  await expect(page.getByText('暂时跳过，2 分钟后重试')).toBeVisible()
  await page.screenshot({ path: 'temp/ai-channel-pool/account-desktop.png', fullPage: true })
  await page.getByRole('button', { name: '调整分流' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '均分' }).click()
  await expect(dialog.getByText('50%', { exact: true })).toHaveCount(2)
  await page.screenshot({ path: 'temp/ai-channel-pool/account-split-dialog.png' })
  await dialog.getByRole('button', { name: '保存更改' }).click()
  await expect(dialog).toHaveCount(0)
  expect(saved).toEqual({ source: 'user', weights: { 'google-main': 100, 'volc-relay': 100 }, expectedRevision: 3 })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: 'temp/ai-channel-pool/account-mobile.png', fullPage: true })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('retiring connections recomputes shares and counts a relay bundle once', async ({ page }) => {
  await setup(page, 'user')
  let items = [
    connection('relay-volc', '蘑菇云', 'volcengine', 'image', { bundleId: 'bundle', providerConfig: { provider: 'volcengine', capability: 'image', upstream: 'mogu', allowedModels: [], modelAliases: {} } }),
    connection('relay-openai', '蘑菇云', 'openai', 'image', { bundleId: 'bundle', providerConfig: { provider: 'openai', capability: 'image', upstream: 'mogu', allowedModels: [], modelAliases: {} } }),
    connection('official', '官方连接', 'google', 'image', { weight: 300 }),
    connection('other', '备用连接', 'volcengine', 'image'),
  ]
  const settings = [
    { capability: 'image', source: 'user', revision: 1 },
    { capability: 'video', source: 'system', revision: 0 },
    { capability: 'llm', source: 'system', revision: 0 },
  ]
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items, settings } }))
  await page.route('**/api/account/ai-credentials/*/retire', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2)
    items = items.map(item => item.id === id ? { ...item, state: 'retired' } : item)
    return route.fulfill({ json: { item: items.find(item => item.id === id) } })
  })
  await page.goto('/account/ai-credentials')
  const connections = page.locator('section[aria-labelledby="saved-connections"]')
  await expect(connections.getByRole('heading', { level: 2 })).toHaveText(/3$/)
  await expect(page.getByText('3 个连接 · 按比例分流', { exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: /蘑菇云 20%.*官方连接 60%.*备用连接 20%/ })).toBeVisible()
  await page.getByRole('button', { name: '管理连接「官方连接」的更多操作' }).click()
  await page.getByRole('menuitem', { name: '停用连接', exact: true }).click()
  await expect(connections.getByRole('heading', { level: 2 })).toHaveText(/2$/)
  await expect(page.getByText('2 个连接 · 按比例分流', { exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: /蘑菇云 50%.*备用连接 50%/ })).toBeVisible()
  await expect(page.getByText('占 50%', { exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: '管理连接「蘑菇云」的更多操作' }).click()
  await page.getByRole('menuitem', { name: '停用连接', exact: true }).click()
  await expect(connections.getByRole('heading', { level: 2 })).toHaveText(/1$/)
  await expect(page.getByRole('button', { name: '调整分流', exact: true })).toHaveCount(0)
  await expect(page.getByText('使用「备用连接」', { exact: true })).toBeVisible()
  await expect(page.getByText('占 100%', { exact: true })).toBeVisible()
})
