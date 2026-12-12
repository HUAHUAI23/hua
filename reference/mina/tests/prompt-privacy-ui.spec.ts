import { expect, test } from '@playwright/test'
const now = '2026-09-08T12:00:00.000Z'
const trace = { id: 'call', runId: 'run', threadId: 'thread', messageId: 'message', stepId: 'chain.generate', purpose: 'generate', attempt: 1,
  credentialSource: 'system', providerName: 'test', requestSystem: 'REQUEST SECRET', requestMessages: [], responseText: 'RESPONSE SECRET', durationMs: 1, startedAt: now, finishedAt: now }
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { (window as unknown as { copied: string }).copied = text } } })
  })
})
for (const full of [false, true]) test(`work process display and copying: full=${full}`, async ({ page }) => {
  let traceReads = 0
  await page.route('**/api/chat/threads/thread/messages/message/trace', route => { traceReads++; return route.fulfill({ json: { items: [trace] } }) })
  await page.route('**/api/scripts/script/steps/script_step/trace', route => { traceReads++; return route.fulfill({ json: { items: [{ ...trace, stepRunId: 'script_step', purpose: 'step', modelTier: 'main' }] } }) })
  await page.goto(`/src/test-harnesses/prompt-privacy/index.html?details=${full ? 'full' : 'titles'}`)
  const canvas = page.getByTestId('canvas-process')
  await canvas.hover()
  await canvas.getByRole('button', { name: '复制工作过程', exact: true }).click()
  const copied = () => page.evaluate(() => (window as unknown as { copied: string }).copied)
  await expect.poll(copied).toBeTruthy()
  if (full) {
    expect(await copied()).toContain('REQUEST SECRET')
    expect(await copied()).toContain('RESPONSE SECRET')
  } else {
    expect(await copied()).not.toContain('SECRET')
    expect(await copied()).not.toContain('runId')
    expect((await copied()).split('\n')).toHaveLength(1)
  }
  const script = page.getByTestId('script-process')
  await script.hover()
  await script.getByRole('button', { name: '复制工作过程', exact: true }).click()
  await expect.poll(copied).toContain(full ? 'mina.script_workbench.work_log' : '创作梗概 · 开始')
  if (full) expect(await copied()).toContain('REQUEST SECRET')
  else {
    expect(await copied()).toBe('创作梗概 · 开始')
    expect(traceReads).toBe(0)
    await canvas.getByRole('button').first().click()
    await expect(canvas.locator('ol button')).toBeDisabled()
    await expect(page.getByText('REQUEST SECRET')).toHaveCount(0)
  }
})

test('an older turn reads its routing verdicts only when expanded', async ({ page }) => {
  let reads = 0
  await page.route('**/api/scripts/script/steps/script_step_older/routing', route => {
    reads++
    return route.fulfill({ json: { item: { status: 'completed', decisions: [{ key: 'M07', name: '主角塑造', activate: true, reason: '作者要求深化主角' }] } } })
  })
  await page.goto('/src/test-harnesses/prompt-privacy/index.html?details=full&routing=omitted')
  const older = page.getByTestId('older-process')
  await expect(older.getByRole('button').first()).toBeVisible()
  expect(reads).toBe(0)
  await older.getByRole('button').first().click()
  const methods = older.locator('[data-script-run-methods]')
  await expect(methods).toContainText('梗概结构 · 固定')
  await expect(methods).toContainText('加载「主角塑造」（作者要求深化主角） · 按需')
  // The on-demand module is not shown as fixed.
  await expect(methods).not.toContainText('主角塑造 · 固定')
  await older.getByRole('button').first().click()
  await older.getByRole('button').first().click()
  await expect(methods).toBeVisible()
  expect(reads).toBe(1)
})

test('system package contents are readable and have no working mutation controls', async ({ page }) => {
  let writes = 0
  const pack = { id: 'package', accountId: 'account', name: 'System', description: '', isActive: true, isSystem: true, moduleCount: 1, createdAt: now, updatedAt: now }
  await page.route('**/api/agent/chains', route => route.fulfill({ json: { items: [{ key: 'conversation.general', defaultHistoryEnabled: true, family: 'conversation', resultKind: 'text', titleMessageKey: 'prompt_package_view', descriptionMessageKey: 'prompt_package_view' }] } }))
  await page.route('**/api/agent/prompt-packages/package/chains/conversation.general/prompt-modules', route => {
    if (route.request().method() !== 'GET') writes++
    return route.fulfill({ json: { package: pack, items: [{ id: 'module', accountId: 'account', packageId: 'package', chainKey: 'conversation.general', locale: 'zh-Hans', name: '系统模块', content: 'READONLY SECRET', isEnabled: true, sortOrder: 0, createdAt: now, updatedAt: now }] } })
  })
  await page.route('**/api/agent/prompt-packages/package/chains/conversation.general/prompt-preview', route => route.fulfill({ json: { chainKey: 'conversation.general', packageId: 'package', prompt: 'READONLY SECRET' } }))
  await page.goto('/src/test-harnesses/prompt-privacy/index.html?editor=1')
  await expect(page.getByText('系统默认 · 只读', { exact: true })).toBeVisible()
  // Read-only content is shown as text, with no field or switch that looks editable.
  await expect(page.getByTestId('prompt-module')).toContainText('READONLY SECRET')
  await expect(page.locator('textarea')).toHaveCount(0)
  await expect(page.getByRole('switch')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '添加模块' })).toHaveCount(0)
  expect(writes).toBe(0)
})
for (const role of ['user', 'admin']) test(`new package initialization is clear for ${role}`, async ({ page }) => {
  const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2030-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'test@example.com', role, createdAt: now, updatedAt: now } }
  await page.addInitScript(value => localStorage.setItem('mina.auth.session', JSON.stringify(value)), auth)
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.goto('/src/test-harnesses/prompt-privacy/index.html')
  await page.getByRole('button', { name: '打开新建' }).click()
  await expect(page.getByRole('dialog')).toContainText(role === 'admin' ? '新建包会复制系统默认内容' : '新建包的提示词为空')
  await page.getByRole('dialog').getByRole('textbox').first().fill('新包')
  await page.getByRole('button', { name: '新建提示词包', exact: true }).click()
  await expect(page.getByTestId('created')).toContainText(role === 'admin' ? 'system_default' : 'blank')
})

test('the real script method editor lets administrators browse system content without editing it', async ({ page }) => {
  const { defaultMethodStages: freeCreationStages } = await import('../apps/api/src/modules/screenwriting/method-pack/free-creation')
  const { freeCreationModules } = await import('../apps/api/src/modules/screenwriting/method-pack/free-creation-modules')
  const stages = freeCreationStages('zh-Hans'), modules = freeCreationModules('zh-Hans')
  const auth = { session: { id: 'session', userId: 'user', token: 'x'.repeat(40), expiresAt: '2030-01-01T00:00:00.000Z' }, user: { id: 'user', email: 'admin@example.com', role: 'admin', createdAt: now, updatedAt: now } }
  await page.addInitScript(value => localStorage.setItem('mina.auth.session', JSON.stringify(value)), auth)
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  const pack = { id: 'system_method', accountId: 'account', name: 'Mina Method', description: '', isDefault: true, isSystem: true, locale: 'zh-Hans', revision: 1, createdAt: now, updatedAt: now }
  let writes = 0
  await page.route('**/api/script-playbooks**', route => {
    if (route.request().method() !== 'GET') writes++
    const path = new URL(route.request().url()).pathname
    const summaries = modules.map(({ body, params: _params, version: _version, fingerprint: _fingerprint, ...rest }) => ({ ...rest, bodyLength: body.length }))
    if (path.endsWith('/workflow')) return route.fulfill({ json: { revision: 1, fingerprint: 'fixture', locale: 'zh-Hans', stages, modules: summaries } })
    if (path.includes('/stages/')) return route.fulfill({ json: { item: stages.find(stage => stage.stage === Number(path.split('/').at(-1))) } })
    if (path.endsWith('/modules')) return route.fulfill({ json: { items: summaries } })
    if (path.includes('/modules/')) return route.fulfill({ json: { item: modules.find(module => module.key === path.split('/').at(-1)), overridden: false } })
    return route.fulfill({ json: { items: [pack] } })
  })
  await page.goto('/script/methods/system_method?stage=1')
  await expect(page.getByText('系统默认 · 只读', { exact: true })).toBeVisible()
  await expect(page.locator('main')).toContainText(stages[0]!.steps[0]!.instruction!)
  await expect(page.locator('main').getByRole('textbox')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
  const module = modules.find(item => stages[0]!.steps[0]!.modules.includes(item.key))!
  // The step names its modules; the read-only library opens one to read its instructions.
  await expect(page.locator('main')).toContainText(module.name)
  await page.locator('aside').getByRole('button', { name: /模块库/ }).click()
  await page.locator('main').getByRole('button', { name: new RegExp(module.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click()
  await expect(page.locator('main')).toContainText(module.body.slice(0, 60))
  expect(writes).toBe(0)
})
