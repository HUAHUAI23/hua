import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const harness = '/src/test-harnesses/admin-console/index.html'
const now = '2026-09-07T00:00:00.000Z'
// A 1x1 PNG, so the media path renders a real image rather than its fallback.
const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

const session = {
  session: { expiresAt: '2099-01-01T00:00:00.000Z', id: 'session', token: 'a'.repeat(40), userId: 'user_admin' },
  user: {
    createdAt: now, displayName: '平台运营', email: 'ops@example.com', id: 'user_admin',
    preferredLocale: 'zh-Hans', role: 'admin', updatedAt: now, username: 'ops',
  },
}

test('the administration rail is grouped and a task shows what it produced', async ({ page }) => {
  const errors: string[] = []
  const mediaRequests: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript((value) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', value)
  }, JSON.stringify(session))
  // Registered before the media handler: Playwright matches the most recently
  // added route first, and this one must not swallow the image requests.
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => route.fulfill({ json: {} }))
  await page.route((url) => /\/api\/admin\/tasks\/[^/]+\/resources\/[^/]+\/content/.test(url.pathname), async (route) => {
    mediaRequests.push(new URL(route.request().url()).pathname)
    if (route.request().url().includes('/resource_video/')) return route.fulfill({ body: await readFile('tests/fixtures/media-preview.webm'), contentType: 'video/webm' })
    return route.fulfill({ body: pixel, contentType: 'image/png' })
  })
  await page.setViewportSize({ height: 900, width: 1440 })
  await page.goto(harness)

  // The rail folds into groups; the one holding the current page is open.
  const rail = page.getByRole('navigation', { name: '管理后台' })
  await expect(rail.getByRole('button', { name: '用户与账户' })).toHaveAttribute('aria-expanded', 'true')
  await expect(rail.getByRole('button', { name: '平台与安全' })).toHaveAttribute('aria-expanded', 'false')
  await expect(rail.getByRole('link', { name: '平台任务' })).toBeVisible()
  await expect(rail.getByRole('link', { name: '平台任务' })).toHaveCSS('height', '32px')

  // A produced image is visible in the row itself, read through the
  // task-scoped administration media route.
  const thumbnail = page.locator('table img').first()
  await expect(thumbnail).toBeVisible()
  expect(await thumbnail.getAttribute('src')).toContain('/api/admin/tasks/task_1/resources/resource_image/content')

  await page.getByText('海边清晨，逆光的少女侧影。').first().click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByRole('heading', { name: '媒体' })).toBeVisible()
  await expect(sheet.locator('img')).toHaveCount(2)
  await expect(sheet.locator('video')).toHaveCount(1)

  expect(mediaRequests.some((path) => path.includes('resource_video'))).toBe(true)
  expect(errors).toEqual([])
})

const accessEndpoint = '/api/admin/system-settings/browser-access'
async function prepareBrowserAccess(page: Page, role = 'admin') {
  await page.addInitScript(value => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', value)
  }, JSON.stringify({ ...session, user: { ...session.user, role } }))
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
}

for (const mobile of [false, true]) {
  test(`access domains validate, save, persist after reload and restore defaults; mobile=${mobile}`, async ({ page }) => {
    await prepareBrowserAccess(page)
    await page.setViewportSize({ width: mobile ? 390 : 1440, height: 900 })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    const defaults = { allowedOrigins: ['https://initial.example'] }
    let state = { revision: 0, source: 'env', config: defaults, defaults, updatedAt: now }
    const writes: unknown[] = []
    await page.route(url => url.pathname === accessEndpoint, async route => {
      if (route.request().method() !== 'GET') {
        const input = route.request().postDataJSON()
        writes.push(input)
        expect(input.expectedRevision).toBe(state.revision)
        const reset = route.request().method() === 'DELETE'
        state = { ...state, revision: state.revision + 1, source: reset ? 'env' : 'database', config: reset ? defaults : input.config }
      }
      await route.fulfill({ json: state })
    })
    await page.goto(`${harness}?browser-access`)
    await expect(page.getByRole('heading', { name: '访问域名', exact: true })).toBeVisible()
    await expect(page.getByRole('textbox', { name: '访问地址 1', exact: true })).toHaveValue('https://initial.example')
    await page.getByRole('button', { name: '添加当前访问地址' }).click()
    await page.getByRole('button', { name: '添加地址', exact: true }).click()
    await page.getByRole('textbox', { name: '访问地址 3', exact: true }).fill('https://example.com/page')
    await page.getByRole('button', { name: '保存更改', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('请保留至少一个有效的')
    expect(writes).toHaveLength(0)
    await page.getByRole('textbox', { name: '访问地址 3', exact: true }).fill(' https://new.example:443/ ')
    await page.getByRole('button', { name: '保存更改', exact: true }).click()
    await expect(page.getByRole('textbox', { name: '访问地址 3', exact: true })).toHaveValue('https://new.example')
    expect(writes).toEqual([{ expectedRevision: 0, config: { allowedOrigins: ['https://initial.example', new URL(page.url()).origin, 'https://new.example'] } }])
    await page.reload()
    await expect(page.getByRole('textbox', { name: '访问地址 3', exact: true })).toHaveValue('https://new.example')
    await page.getByRole('button', { name: '移除访问地址 1', exact: true }).click()
    await page.getByRole('button', { name: '保存更改', exact: true }).click()
    await expect(page.getByRole('button', { name: '保存更改', exact: true })).toBeDisabled()
    expect(state.config.allowedOrigins).toEqual([new URL(page.url()).origin, 'https://new.example'])
    await page.getByRole('button', { name: '恢复环境变量默认值', exact: true }).click()
    await expect(page.getByRole('textbox', { name: '访问地址 1', exact: true })).toHaveValue('https://initial.example')
    await expect(page.getByRole('textbox', { name: /^访问地址/ })).toHaveCount(1)
    await expect(page.getByRole('button', { name: '恢复环境变量默认值', exact: true })).toBeDisabled()
    expect(state.revision).toBe(3)
    expect(errors).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
}

test('an access-domain conflict preserves the draft until the administrator reloads the current version', async ({ page }) => {
  await prepareBrowserAccess(page)
  let conflicted = false
  await page.route(url => url.pathname === accessEndpoint, async route => {
    if (route.request().method() === 'PUT') {
      conflicted = true
      return route.fulfill({ status: 409, json: { error: { code: 'SYSTEM_SETTINGS_CONFLICT', locale: 'zh-Hans', message: '配置已变化' } } })
    }
    return route.fulfill({ json: { revision: conflicted ? 1 : 0, source: conflicted ? 'database' : 'env',
      config: { allowedOrigins: [conflicted ? 'https://other-admin.example' : 'https://initial.example'] }, defaults: { allowedOrigins: ['https://initial.example'] } } })
  })
  await page.goto(`${harness}?browser-access`)
  const input = page.getByRole('textbox', { name: '访问地址 1', exact: true })
  await input.fill('https://my-draft.example')
  await page.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('重新')
  await expect(input).toHaveValue('https://my-draft.example')
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await expect(input).toHaveValue('https://other-admin.example')
})

test('a regular user cannot open access-domain controls or load the configuration', async ({ page }) => {
  await prepareBrowserAccess(page, 'user')
  let requests = 0
  await page.route(url => url.pathname === accessEndpoint, route => { requests++; return route.fulfill({ status: 403, json: {} }) })
  await page.goto(`${harness}?browser-access`)
  await expect(page.getByRole('textbox', { name: /^访问地址/ })).toHaveCount(0)
  await expect(page.getByText('需要管理员权限', { exact: false })).toBeVisible()
  expect(requests).toBe(0)
})

const tuningDefaults = {
  chat: { maxConcurrentRuns: 48 },
  platformModel: { concurrency: 16, maxWaiting: 256 },
  userModel: { concurrency: 4, maxWaiting: 64 },
  tasks: { startOnCreate: true, startConcurrency: 16, pollConcurrency: 32, claimBatchSize: 32, pollIntervalSeconds: 10, pollMaxIntervalSeconds: 120, providerErrorMaxRetries: 8, maxRunningSeconds: 21600 },
}

test('concurrency settings explain each limit, guard invalid input, save and restore defaults', async ({ page }) => {
  const errors: string[] = []
  const writes: Array<{ method: string; body: unknown }> = []
  let view: Record<string, unknown> = { source: 'env', revision: 0, config: tuningDefaults, defaults: tuningDefaults, propagationSeconds: 15 }
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript((value) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', value)
  }, JSON.stringify(session))
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => route.fulfill({ json: {} }))
  await page.route((url) => url.pathname === '/api/admin/system-settings/runtime-tuning', async (route) => {
    const method = route.request().method()
    if (method === 'PUT') {
      const body = route.request().postDataJSON() as { config: unknown; expectedRevision: number }
      writes.push({ method, body })
      view = { ...view, source: 'database', revision: body.expectedRevision + 1, config: body.config, updatedAt: now }
    } else if (method === 'DELETE') {
      writes.push({ method, body: route.request().postDataJSON() })
      view = { ...view, source: 'env', revision: (view.revision as number) + 1, config: tuningDefaults }
    }
    return route.fulfill({ json: view })
  })
  await page.setViewportSize({ height: 1000, width: 1440 })
  await page.goto(`${harness}?runtime-tuning`)

  const rail = page.getByRole('navigation', { name: '管理后台' })
  await expect(rail.getByRole('link', { name: '并发与调度' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: 'AI 对话' })).toBeVisible()
  await expect(page.getByRole('heading', { name: '图片与视频生成' })).toBeVisible()
  await expect(page.getByText('使用环境变量默认值')).toBeVisible()
  // Rarely tuned limits start folded away.
  await expect(page.getByLabel('单次认领上限')).toHaveCount(0)
  const save = page.getByRole('button', { name: '保存', exact: true })
  await expect(page.getByText('所有更改已保存')).toBeVisible()
  await expect(save).toBeDisabled()
  await page.screenshot({ path: 'test-results/runtime-tuning-initial.png', fullPage: true })

  // A change is counted, marked on its row, and can be put back to the default.
  const chatRow = page.locator('div', { has: page.getByLabel('同时生成的对话数', { exact: true }) }).filter({ hasText: '同时生成的对话数' }).last()
  await chatRow.getByRole('button', { name: '增加' }).click()
  await expect(page.getByLabel('同时生成的对话数', { exact: true })).toHaveValue('49')
  await expect(page.getByText('1 项更改未保存')).toBeVisible()
  await expect(chatRow.getByText('未保存')).toBeVisible()
  await expect(chatRow.getByRole('button', { name: '恢复默认值 48', exact: true })).toBeVisible()

  // Presets set the interval and the estimate makes it concrete.
  await page.getByRole('radio', { name: '30秒' }).click()
  await expect(page.getByText('同时有 100 个任务在生成时，约每秒查询 3.3 次。')).toBeVisible()

  // A retry ceiling below the interval is explained and blocks saving.
  const ceiling = page.getByLabel('失败后最长等待', { exact: true })
  await ceiling.fill('20'); await ceiling.press('Tab')
  await expect(page.getByText('不能短于进度查询间隔。')).toBeVisible()
  await expect(save).toBeDisabled()
  await page.screenshot({ path: 'test-results/runtime-tuning-invalid.png', fullPage: true })
  await ceiling.fill('180'); await ceiling.press('Tab')
  await expect(page.getByText('3 项更改未保存')).toBeVisible()

  // ⌘S / Ctrl+S saves the whole configuration against the revision it was read at.
  await page.keyboard.press('ControlOrMeta+s')
  await expect(page.getByText('所有更改已保存')).toBeVisible()
  await expect(page.getByText('使用后台配置')).toBeVisible()
  expect(writes[0]).toMatchObject({ method: 'PUT', body: { expectedRevision: 0, config: {
    chat: { maxConcurrentRuns: 49 }, tasks: { pollIntervalSeconds: 30, pollMaxIntervalSeconds: 180 },
  } } })

  // Restoring all defaults asks first, then drops the saved configuration.
  await page.getByRole('button', { name: '全部恢复默认值' }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog.getByText('恢复为环境变量默认值？')).toBeVisible()
  await dialog.getByRole('button', { name: '恢复默认值' }).click()
  await expect(page.getByText('使用环境变量默认值')).toBeVisible()
  await expect(page.getByLabel('同时生成的对话数', { exact: true })).toHaveValue('48')
  expect(writes[1]).toMatchObject({ method: 'DELETE', body: { expectedRevision: 1 } })

  await page.getByRole('button', { name: /高级/ }).click()
  await expect(page.getByLabel('单次认领上限', { exact: true })).toBeVisible()
  await page.screenshot({ path: 'test-results/runtime-tuning-advanced.png', fullPage: true })
  expect(errors).toEqual([])
})

test('the pricing form keeps a readable identity, the unit inside the price and product date pickers', async ({ page }) => {
  await page.addInitScript((value) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', value)
  }, JSON.stringify(session))
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', (route) => route.fulfill({ json: session }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`${harness}?pricing=edit`)
  const dialog = page.getByRole('dialog', { name: '编辑价格' })
  await expect(dialog).toBeVisible()
  // Wide enough that the identity labels never wrap a character per line.
  expect((await dialog.boundingBox())!.width).toBeGreaterThan(480)
  const modelLabel = dialog.getByText('模型', { exact: true })
  expect((await modelLabel.boundingBox())!.height).toBeLessThan(24)
  await expect(dialog.locator('input[type="datetime-local"]')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /^定时生效：/ })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '指定结束：长期有效' })).toBeVisible()
  await page.screenshot({ path: 'temp/admin-pricing-edit.png' })

  await dialog.getByRole('button', { name: '指定结束：长期有效' }).click()
  await page.getByRole('gridcell').filter({ hasText: /^28$/ }).first().click()
  await page.getByRole('textbox', { name: '时间', exact: true }).fill('18:30')
  await page.getByRole('textbox', { name: '时间', exact: true }).press('Enter')
  await expect(dialog.getByRole('button', { name: /^指定结束：.*18:30/ })).toBeVisible()
  await page.screenshot({ path: 'temp/admin-pricing-date-open.png' })
  await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: '保存价格', exact: true }).click()
  await expect(page.getByTestId('pricing-saved')).toContainText('"activeTo"')

  await page.goto(`${harness}?pricing=create`)
  await expect(page.getByRole('dialog', { name: '新建价格' })).toBeVisible()
  await page.screenshot({ path: 'temp/admin-pricing-create.png' })
})

test('a language model is priced once for input and output alike, or apart, by picking its tier', async ({ page }) => {
  await page.addInitScript((value) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', value)
  }, JSON.stringify(session))
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', (route) => route.fulfill({ json: session }))
  await page.setViewportSize({ width: 1440, height: 900 })

  // An image model's tiers are its own, picked from a list; nothing is typed.
  await page.goto(`${harness}?pricing=create`)
  const media = page.getByRole('dialog', { name: '新建价格' })
  await media.getByRole('combobox', { name: '档位' }).click()
  await expect(page.getByRole('option', { name: '自定义档位标识' })).toHaveCount(0)
  await expect(page.getByRole('option')).toHaveText(['该模型的全部档位', '1K', '2K', '4K'])
  await page.keyboard.press('Escape')

  await page.goto(`${harness}?pricing=create&model=deepseek-v4.1-flash`)
  const dialog = page.getByRole('dialog', { name: '新建价格' })
  const tier = dialog.getByRole('combobox', { name: '档位' })
  // A new chat price starts as one price for both sides.
  await expect(tier).toHaveText('输入输出同价')
  await expect(dialog.getByText(/想分开计费/)).toBeVisible()
  await tier.click()
  await expect(page.getByRole('option')).toHaveText(['输入输出同价', '输入 Token', '输出 Token'])
  await page.screenshot({ path: 'temp/admin-pricing-token-tiers.png' })
  await page.getByRole('option', { name: '输出 Token' }).click()
  await dialog.getByRole('textbox', { name: '单价' }).fill('0.002')
  await dialog.getByRole('button', { name: '创建价格', exact: true }).click()
  const saved = JSON.parse(await page.getByTestId('pricing-saved').textContent() ?? '{}')
  expect(saved).toMatchObject({ taskKind: 'ai_chat', model: 'deepseek-v4.1-flash', pricingKey: 'output', unitPrice: 0.002, billingMetric: 'token' })
})
