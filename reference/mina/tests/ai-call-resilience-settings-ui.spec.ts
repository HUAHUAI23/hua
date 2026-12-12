import { test, expect, type Page } from '@playwright/test'

const now = '2026-10-08T01:00:00.000Z'
const platform = { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env' }
const user = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: now, updatedAt: now, role: 'admin' }
const healthy = { state: 'healthy', failures: 0 }
const llmConfig = { mainModel: 'deepseek-chat', chatModel: 'deepseek-chat', fastModel: '', judgeModel: '', providerName: 'platform', structuredOutputMode: 'schema', timeoutMs: 120000, imageModels: [], videoModels: [] }
const mediaConfig = { ...llmConfig, mainModel: '', chatModel: '', providerName: 'google', timeoutMs: 180000 }
const shots = 'temp/ai-call-resilience'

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
  await page.route('**/api/admin/system-settings/models', route => route.fulfill({ json: { items: [] } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: platform } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

const llmChannel = {
  id: 'relay', provider: 'llm', name: 'DeepSeek 中转', baseUrl: 'https://relay.example/v1', keyPreview: '••••a1b2', models: [], modelAliases: {},
  weight: 100, enabled: true, position: 0, origin: 'database', revision: 3, health: healthy, traffic: { success: 120, failure: 2 }, updatedAt: now,
  limits: {}, detected: [{ model: 'deepseek-chat', maxOutputTokens: 8192, detectedAt: now }, { model: 'o4-mini', tokenParameter: 'max_completion_tokens', detectedAt: now }],
}
const overview = (config = llmConfig) => ({
  encryptionAvailable: true, traffic: { scope: 'cluster', windowMinutes: 60 },
  items: [
    { provider: 'google', source: 'env', revision: 0, config: mediaConfig, channels: [], routes: [] },
    { provider: 'llm', source: 'database', revision: 4, updatedAt: now, config, channels: [llmChannel], routes: [] },
  ],
})

test('language service: time limits and capacity read as decisions, with working defaults', async ({ page }) => {
  await setup(page)
  let saved: Record<string, any> | undefined
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: overview() }))
  await page.route('**/api/admin/system-settings/llm', route => {
    saved = route.request().postDataJSON()
    return route.fulfill({ json: overview(saved!.config) })
  })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /语言/ }).click()
  await page.getByRole('button', { name: '高级设置' }).first().click()
  const timeouts = page.getByRole('heading', { name: '等待与时限' })
  await expect(timeouts).toBeVisible()
  // Defaults are selected, not typed, and generous: ten minutes to start, an hour as the safety net.
  await expect(page.getByRole('group', { name: '首次输出等待' }).getByRole('radio', { name: '10 分钟' })).toHaveAttribute('data-state', 'on')
  await expect(page.getByRole('group', { name: '最长输出时间' }).getByRole('radio', { name: '1 小时' })).toHaveAttribute('data-state', 'on')
  await expect(page.getByRole('group', { name: '一次性请求时限' }).getByRole('radio', { name: '10 分钟' })).toHaveAttribute('data-state', 'on')
  await expect(page.getByRole('button', { name: '恢复默认' })).toHaveCount(0)
  await expect(page.getByRole('group', { name: '输出上限' }).getByRole('radio', { name: '自动' })).toHaveAttribute('data-state', 'on')
  await expect(page.getByRole('group', { name: '上下文容量' }).getByRole('radio', { name: '不限制' })).toHaveAttribute('data-state', 'on')
  await timeouts.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${shots}/admin-language-advanced.png`, fullPage: true })

  await page.getByRole('group', { name: '首次输出等待' }).getByRole('radio', { name: '2 分钟' }).click()
  // A changed field offers the way back; restoring it reselects every default.
  await page.getByRole('button', { name: '恢复默认' }).click()
  await expect(page.getByRole('group', { name: '首次输出等待' }).getByRole('radio', { name: '10 分钟' })).toHaveAttribute('data-state', 'on')
  await page.getByRole('group', { name: '首次输出等待' }).getByRole('radio', { name: '20 分钟' }).click()
  await page.getByRole('group', { name: '上下文容量' }).getByRole('radio', { name: '128K' }).click()
  await page.getByRole('group', { name: '输出上限' }).getByRole('radio', { name: '自定义' }).click()
  await expect(page.getByRole('spinbutton', { name: '输出上限' })).toHaveValue('65536')
  await page.getByRole('heading', { name: '模型容量' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${shots}/admin-language-custom.png` })
  await page.getByRole('button', { name: '保存更改' }).click()
  await expect.poll(() => saved).toBeTruthy()
  expect(saved!.config.llmExecutionLimits).toEqual({ firstChunkTimeoutMs: 1_200_000, idleTimeoutMs: 300_000, streamTimeoutMs: 3_600_000, oneShotTimeoutMs: 600_000 })
  expect(saved!.config.llmRequestLimits).toEqual({ maxOutputTokens: 65_536, contextWindowTokens: 128_000 })
})

test('language service: the AI text review is a switch with output-based waits and working defaults', async ({ page }) => {
  await setup(page)
  let saved: Record<string, any> | undefined
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: overview() }))
  await page.route('**/api/admin/system-settings/llm', route => {
    saved = route.request().postDataJSON()
    return route.fulfill({ json: overview(saved!.config) })
  })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /语言/ }).click()
  await page.getByRole('button', { name: '高级设置' }).first().click()
  const review = page.getByRole('heading', { name: 'AI 质检' })
  await expect(review).toBeVisible()
  // On by default, with room for a reasoning model to think before it writes.
  await expect(page.getByRole('switch', { name: /任务内自动质检/ })).toBeChecked()
  await expect(page.getByRole('group', { name: '单次质检上限' }).getByRole('radio', { name: '10 分钟' })).toHaveAttribute('data-state', 'on')
  await review.scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${shots}/admin-language-review.png` })
  await page.getByRole('group', { name: '开始输出前等待' }).getByRole('radio', { name: '5 分钟' }).click()
  await page.getByRole('switch', { name: /任务内自动质检/ }).click()
  // Off hides the waits instead of leaving dead fields.
  await expect(page.getByRole('group', { name: '单次质检上限' })).toHaveCount(0)
  await page.getByRole('button', { name: '保存更改' }).click()
  await expect.poll(() => saved).toBeTruthy()
  expect(saved!.config.qualityReview).toEqual({ enabled: false, firstOutputTimeoutMs: 300_000, idleTimeoutMs: 180_000, totalTimeoutMs: 600_000 })
  expect(saved!.config).not.toHaveProperty('llmExecutionLimits')
})

test('a language channel shows what its upstream proved and can forget it', async ({ page }) => {
  await setup(page)
  let patched: Record<string, unknown> | undefined
  await page.route('**/api/admin/system-settings', route => route.fulfill({ json: overview() }))
  await page.route('**/api/admin/system-settings/channels/relay', route => { patched = route.request().postDataJSON(); return route.fulfill({ json: overview() }) })
  await page.goto('/admin/ai-services')
  await page.getByRole('tab', { name: /语言/ }).click()
  await page.getByRole('button', { name: '「DeepSeek 中转」的更多操作' }).click()
  await page.getByRole('menuitem', { name: '编辑连接' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '高级设置' }).click()
  await expect(dialog.getByText('已自动识别')).toBeVisible()
  await expect(dialog.getByText('输出上限 8K')).toBeVisible()
  await expect(dialog.getByText('使用 max_completion_tokens')).toBeVisible()
  await page.screenshot({ path: `${shots}/admin-channel-capability.png` })
  await dialog.getByRole('button', { name: '重新识别' }).click()
  await expect.poll(() => patched).toEqual({ expectedRevision: 3, resetDetected: true })
  await expect(dialog.getByText('已自动识别')).toHaveCount(0)
})

test('an own connection takes optional model capacity without asking for the key again', async ({ page }) => {
  await setup(page, 'user')
  const connection = { id: 'deepseek', label: 'DeepSeek', provider: 'openai_compatible', capability: 'llm', state: 'active', verificationStatus: 'verified', keyPreview: '…ab12',
    weight: 100, health: healthy, providerConfig: { provider: 'openai_compatible', capability: 'llm', baseUrl: 'https://llm.example/v1', mainModel: 'deepseek-chat', supportsStructuredOutputs: true },
    limits: {}, detected: [{ model: 'deepseek-chat', maxOutputTokens: 8192, detectedAt: now }], createdAt: now, updatedAt: now }
  let patched: Record<string, unknown> | undefined
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: { platform, items: [connection], settings: [{ capability: 'image', source: 'system', revision: 0 }, { capability: 'video', source: 'system', revision: 0 }, { capability: 'llm', source: 'user', revision: 1 }] } }))
  await page.route('**/api/account/ai-credentials/deepseek', route => { patched = route.request().postDataJSON(); return route.fulfill({ json: { item: connection } }) })
  await page.goto('/account/ai-credentials')
  await page.getByRole('button', { name: '管理连接' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '高级设置' }).click()
  await expect(dialog.getByRole('heading', { name: '模型能力' })).toBeVisible()
  await expect(dialog.getByText('输出上限 8K')).toBeVisible()
  await dialog.getByRole('group', { name: '首次输出等待' }).getByRole('radio', { name: '10 分钟' }).click()
  await dialog.getByRole('group', { name: '上下文容量' }).getByRole('radio', { name: '128K' }).click()
  await dialog.getByRole('heading', { name: '模型能力' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${shots}/account-connection-capability.png` })
  await dialog.getByRole('button', { name: /保存/ }).click()
  await expect.poll(() => patched).toMatchObject({ limits: { contextWindowTokens: 128_000, firstChunkTimeoutMs: 600_000 } })
  expect(patched).not.toHaveProperty('newVersion')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

for (const locale of ['zh-Hans', 'en']) {
  test(`legacy Agent quotas are ignored while model capacity remains editable (${locale})`, async ({ page }) => {
    await setup(page, 'admin', locale)
    const zh = locale === 'zh-Hans'
    let saved: Record<string, any> | undefined
    const initial = { ...llmConfig, llmRequestLimits: { maxOutputTokens: 8192, agentRunCallLimit: 1, agentRunTokenLimit: 1000 } }
    await page.route('**/api/admin/system-settings', route => route.fulfill({ json: overview(saved?.config ?? initial) }))
    await page.route('**/api/admin/system-settings/llm', route => {
      saved = route.request().postDataJSON()
      return route.fulfill({ json: overview(saved!.config) })
    })
    await page.goto('/admin/ai-services')
    await page.getByRole('tab', { name: zh ? /语言/ : /Language/ }).click()
    await page.getByRole('button', { name: zh ? '高级设置' : 'Advanced settings' }).first().click()
    await expect(page.getByRole('heading', { name: zh ? 'Agent 预算' : 'Agent budget', exact: true })).toHaveCount(0)
    await expect(page.getByRole('group', { name: zh ? '每个任务的调用上限' : 'Calls per task' })).toHaveCount(0)
    const outputLabel = zh ? '输出上限' : 'Output limit'
    await page.getByRole('group', { name: outputLabel }).getByRole('radio', { name: zh ? '自定义' : 'Custom' }).click()
    const output = page.getByRole('spinbutton', { name: outputLabel })
    await output.fill('4096')
    await output.press('Tab')
    await page.getByRole('button', { name: zh ? '保存更改' : 'Save changes', exact: true }).click()
    await expect.poll(() => saved?.config.llmRequestLimits).toEqual({ maxOutputTokens: 4096 })
    await page.reload()
    await page.getByRole('tab', { name: zh ? /语言/ : /Language/ }).click()
    await page.getByRole('button', { name: zh ? '高级设置' : 'Advanced settings' }).first().click()
    await expect(output).toHaveValue('4096')
    await expect(page.getByRole('button', { name: zh ? '保存更改' : 'Save changes', exact: true })).toBeDisabled()
    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}
