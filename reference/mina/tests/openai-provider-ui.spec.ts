import { expect, test, type Page } from '@playwright/test'
import type { WorkflowCanvasNode } from '../packages/contracts/src/modules/canvas/canvas.schemas'
import type { Workflow } from '../packages/contracts/src/modules/workflows/workflow.schemas'

const now = '2026-10-06T01:00:00.000Z'
const platform = { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env' }
const user = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: now, updatedAt: now, role: 'admin' }
const config = { mainModel: '', chatModel: '', fastModel: '', judgeModel: '', providerName: 'platform', structuredOutputMode: 'schema', timeoutMs: 120000, imageModels: [], videoModels: [] }
const pool = { weight: 100, health: { state: 'healthy', failures: 0 } }
const shots = 'temp/openai-provider'

async function signIn(page: Page) {
  const auth = { session: { id: 'session', userId: user.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user }
  await page.addInitScript((value) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(value))
  }, auth)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user } }))
  await page.route('**/api/auth/methods', route => route.fulfill({ json: { hasPassword: true } }))
  await page.route('**/api/auth/config', route => route.fulfill({ json: { registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: true, smsLoginEnabled: true, smsRegistrationEnabled: true } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: platform } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('a user connects an OpenAI image key through a relay with model mappings', async ({ page }) => {
  await signIn(page)
  let input: Record<string, unknown> | undefined
  await page.route('**/api/account/ai-credentials', async route => {
    if (route.request().method() === 'POST') {
      input = route.request().postDataJSON()
      return route.fulfill({ status: 201, json: { item: { ...pool, id: 'openai', capability: 'image', provider: 'openai', label: input!.label, state: 'active', verificationStatus: 'unverified', keyPreview: '••••7890', createdAt: now, updatedAt: now, providerConfig: { provider: 'openai', capability: 'image', allowedModels: [], modelAliases: input!.modelAliases, baseUrl: input!.baseUrl } } } })
    }
    return route.fulfill({ json: { platform, items: input ? [{ ...pool, id: 'openai', capability: 'image', provider: 'openai', label: input.label, state: 'active', verificationStatus: 'unverified', keyPreview: '••••7890', createdAt: now, updatedAt: now, providerConfig: { provider: 'openai', capability: 'image', upstream: input.upstream, baseUrl: input.baseUrl, allowedModels: [], modelAliases: {} } }] : [], settings: ['image', 'video', 'llm'].map(capability => ({ capability, source: 'system', revision: 0 })) } })
  })
  await page.goto('/account/ai-credentials')
  await page.getByRole('button', { name: '连接服务商', exact: true }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('radio', { name: /^视频生成/ }).click()
  await dialog.getByRole('button', { name: '继续' }).click()
  // GPT Image is an image model; OpenAI is never offered for video.
  await expect(dialog.getByRole('radio', { name: /^OpenAI/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: '上一步' }).click()
  await dialog.getByRole('radio', { name: /^图片生成/ }).click()
  await dialog.getByRole('button', { name: '继续' }).click()
  await dialog.getByRole('radio', { name: /^OpenAI GPT Image/ }).click()
  await page.screenshot({ path: `${shots}/byok-provider.png` })
  await dialog.getByRole('button', { name: '继续' }).click()
  // The provider's own API is the default channel, with its key page one click away.
  await expect(dialog.getByRole('radio', { name: /^官方/ })).toHaveAttribute('aria-checked', 'true')
  await expect(dialog.getByRole('link', { name: '前往获取 API 密钥' })).toHaveAttribute('href', 'https://platform.openai.com/api-keys')
  await dialog.getByRole('radio', { name: /^其他中转/ }).click()
  await dialog.getByLabel('API 密钥', { exact: true }).fill('sk-test-key-1234567890')
  const relay = dialog.getByLabel(/^接口地址/)
  await relay.fill('https://relay.example.test/v1')
  await expect(dialog.getByText('仅在中转站的模型名与官方不同时填写', { exact: false })).toBeVisible()
  await dialog.getByRole('button', { name: '添加映射' }).click()
  // Platform models are picked by the canvas's names; nobody has to know the ids.
  await dialog.getByRole('combobox', { name: '平台模型 1' }).click()
  await expect(page.getByRole('option', { name: /Gemini|Seedream/ })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/byok-alias-picker.png` })
  await page.getByRole('option', { name: /GPT Image 2\.5 Flare/ }).click()
  await expect(dialog.getByRole('combobox', { name: '平台模型 1' })).toHaveText('GPT Image 2.5 Flare')
  await dialog.getByLabel('中转站的模型名 1', { exact: true }).fill('relay-gpt-image-flare')
  await dialog.getByText('高级设置', { exact: true }).click()
  await dialog.getByRole('combobox', { name: '限制此连接可调用的模型' }).click()
  await page.getByRole('option', { name: /GPT Image 2\.5 Sunburst/ }).click()
  await page.getByRole('option', { name: /GPT Image 2\.5 Flare/ }).click()
  await page.keyboard.press('Escape')
  await expect(dialog.getByRole('combobox', { name: '限制此连接可调用的模型' })).toHaveText('已选择 2 个模型')
  await page.screenshot({ path: `${shots}/byok-connect.png`, fullPage: true })
  await dialog.getByRole('button', { name: '保存连接' }).click()
  await expect(dialog).toHaveCount(0)
  expect(input).toMatchObject({
    provider: 'openai', upstream: 'custom', capability: 'image', apiKey: 'sk-test-key-1234567890', baseUrl: 'https://relay.example.test/v1',
    modelAliases: { 'gpt-image-2.5-flare': 'relay-gpt-image-flare' },
    allowedModels: ['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare'],
  })
  await expect(page.getByText('OpenAI · 中转 · relay.example.test · 图片生成 · ••••7890')).toBeVisible()
})

test('the admin console adds an OpenAI relay channel with model mappings, and offers OpenAI for images only', async ({ page }) => {
  await signIn(page)
  let created: Record<string, unknown> | undefined
  let saved: Record<string, unknown> | undefined
  const items = () => (['google', 'volcengine', 'openai', 'llm'] as const).map(provider => ({
    provider, revision: 0, source: 'env', config, routes: [], channels: provider === 'openai' && !created ? [] : provider === 'openai' ? [{
      id: 'relay', provider, upstream: created!.upstream, name: String(created!.name), baseUrl: String(created!.baseUrl), keyPreview: '••••7890', models: [], modelAliases: created!.modelAliases,
      weight: 100, enabled: true, position: 0, origin: 'database', revision: 1, health: { state: 'healthy', failures: 0 }, traffic: { success: 0, failure: 0 },
    }] : [],
  }))
  const overview = () => ({ encryptionAvailable: true, traffic: { scope: 'replica', windowMinutes: 60 }, items: items() })
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: overview() }))
  await page.route('**/api/admin/system-settings/models', route => route.fulfill({ json: { items: [
    { provider: 'openai', capability: 'image', modelId: 'gpt-image-2.5-sunburst', label: 'GPT Image 2.5 Sunburst', origin: 'builtin' },
    { provider: 'openai', capability: 'image', modelId: 'gpt-image-2.5-flare', label: 'GPT Image 2.5 Flare', origin: 'builtin' },
  ] } }))
  await page.route('**/api/admin/system-settings/openai/channels', route => { created = route.request().postDataJSON(); return route.fulfill({ status: 201, json: overview() }) })
  await page.route('**/api/admin/system-settings/openai', route => { saved = route.request().postDataJSON(); return route.fulfill({ json: overview() }) })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /OpenAI/ }).click()
  await expect(page.getByText('GPT Image 生图与改图')).toBeVisible()
  await expect(page.getByText('视频生成', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '添加连接' }).click()
  const dialog = page.getByRole('dialog')
  // OpenAI can be reached directly or through any compatible relay; 蘑菇云 has an entry of its own.
  await expect(dialog.getByRole('radio')).toHaveText([/^官方/, /^其他中转/])
  await dialog.getByRole('radio', { name: /^其他中转/ }).click()
  await dialog.getByLabel('名称').fill('OpenAI 中转')
  await dialog.getByLabel('API 密钥', { exact: true }).fill('sk-admin-key-1234567890')
  await dialog.getByLabel('接口地址').fill('https://relay.example.test/v1')
  // A relay's model names sit in the open: it is the usual reason to add one.
  await dialog.getByRole('button', { name: '添加映射' }).click()
  await dialog.getByRole('combobox', { name: '平台模型 1' }).click()
  // Only OpenAI's own models can be mapped on an OpenAI channel.
  await expect(page.getByRole('option', { name: /Gemini|Seedream/ })).toHaveCount(0)
  await page.getByRole('option', { name: /GPT Image 2\.5 Sunburst/ }).click()
  await dialog.getByLabel('中转站的模型名 1', { exact: true }).fill('relay-sunburst')
  await page.screenshot({ path: `${shots}/admin-openai-channel.png` })
  await dialog.getByRole('button', { name: '保存更改' }).click()
  await expect(dialog).toHaveCount(0)
  expect(created).toMatchObject({ upstream: 'custom', name: 'OpenAI 中转', apiKey: 'sk-admin-key-1234567890', baseUrl: 'https://relay.example.test/v1', weight: 100,
    modelAliases: { 'gpt-image-2.5-sunburst': 'relay-sunburst' } })
  await expect(page.getByRole('heading', { name: 'OpenAI 中转' })).toBeVisible()
  await expect(page.getByText('relay.example.test', { exact: false })).toBeVisible()

  // The timeout belongs to the service, not to a channel: minute presets, seconds for any other value.
  const timeout = page.getByRole('spinbutton', { name: '请求超时' })
  const presets = page.getByRole('group', { name: '常用超时时长' })
  await expect(timeout).toHaveValue('120')
  await expect(page.getByText('平台密钥和用户自有密钥的请求都按这个值执行', { exact: false })).toBeVisible()
  await presets.getByRole('radio', { name: '5 分钟' }).click()
  await expect(timeout).toHaveValue('300')
  await timeout.fill('420')
  await timeout.blur()
  // An exact value that is no preset leaves none of them selected.
  await expect(presets.getByRole('radio', { checked: true })).toHaveCount(0)
  await presets.getByRole('radio', { name: '5 分钟' }).click()
  await page.screenshot({ path: `${shots}/admin-openai.png`, fullPage: true })
  await page.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect.poll(() => saved).toBeDefined()
  expect(saved).toMatchObject({ expectedRevision: 0, config: { timeoutMs: 300_000 } })
  expect(saved).not.toHaveProperty('apiKey')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 10_000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('a canvas image node runs GPT Image with its own frame, quality and output controls', async ({ page }) => {
  const flare = { kind: 'image_generation', provider: 'openai', model: 'gpt-image-2.5-flare' } as const
  const node: WorkflowCanvasNode = {
    id: 'image-a', type: 'image_generation', position: { x: 120, y: 120 },
    data: { nodeType: 'image_generation', title: 'Poster', mediaSlots: {}, config: { task: {
      ...flare, prompt: 'A ceramic mug on a wooden desk', media: {},
      params: { background: 'auto', count: 1, moderation: 'auto', outputFormat: 'png', quality: 'medium', size: '1024x1024' },
    } } },
  }
  const workflow: Workflow = { id: 'runtime-workflow', accountId: 'account', name: 'OpenAI', version: 1, createdAt: now, updatedAt: now, edges: [], nodes: [node] }
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.routeWebSocket(/\/api\//, () => {})
  await page.route(url => url.pathname.startsWith('/api/'), route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/workflows/runtime-workflow') return route.fulfill({ json: { item: workflow, viewerRole: 'owner', nodeRuntime: [] } })
    if (path === '/api/tasks/models') return route.fulfill({ json: { items: ['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare'].map(model => ({
      kind: 'image_generation', provider: 'openai', model, billingMode: 'platform_credit', displayName: model, capabilities: {}, available: true,
    })) } })
    return route.fulfill({ json: { items: [] } })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/src/test-harnesses/canvas-runtime/index.html')
  await page.locator('.react-flow__node[data-id="image-a"]').click()
  await expect(page.getByText('GPT Image 2.5 Flare').first()).toBeVisible()
  await page.getByRole('button', { name: '图像尺寸' }).click()
  await page.getByRole('button', { name: '2K', exact: true }).click()
  await page.getByRole('button', { name: /16:9/ }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '质量' }).click()
  await expect(page.getByRole('menuitem', { name: '最高', exact: true })).toBeVisible()
  await page.getByRole('menuitem', { name: '高', exact: true }).click()
  const params = async () => JSON.parse(await page.getByTestId('canvas-nodes').textContent() ?? '[]')
    .find((item: WorkflowCanvasNode) => item.id === 'image-a')?.data.config.task.params
  await expect.poll(params).toMatchObject({ size: '2560x1440', quality: 'high' })
  await page.screenshot({ path: `${shots}/canvas-toolbar.png` })
  await page.getByRole('button', { name: '高级设置' }).click()
  // The format select must show and write `outputFormat`, never a neighbouring field.
  const format = page.getByRole('combobox', { name: '输出格式' })
  await expect(format).toHaveText('PNG')
  await format.click()
  await page.getByRole('option', { name: 'WebP', exact: true }).click()
  await page.getByRole('spinbutton', { name: /压缩质量/ }).fill('80')
  await expect.poll(params).toMatchObject({ outputFormat: 'webp', outputCompression: 80 })
  await page.screenshot({ path: `${shots}/canvas-advanced-webp.png` })
  await format.click()
  await page.getByRole('option', { name: 'PNG', exact: true }).click()
  await expect(page.getByRole('spinbutton', { name: /压缩质量/ })).toHaveCount(0)
  await page.getByRole('switch').first().click()
  await expect(page.getByText('透明图会以 PNG 或 WebP 格式保存。')).toBeVisible()
  await expect.poll(params).toMatchObject({ background: 'transparent', outputFormat: 'png' })
  await page.screenshot({ path: `${shots}/canvas-advanced.png` })
})
