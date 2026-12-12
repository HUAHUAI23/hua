import { test, expect, type Page } from '@playwright/test'

/**
 * The administration console over mocked HTTP: every page opens straight on its work (no repeated
 * title), filters sit on one line, and ordinary values stay quiet so exceptions stand out.
 */
const shots = 'temp/admin-redesign'
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString()
const DAY = 86_400_000
const admin = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: iso(-30 * DAY), updatedAt: iso(-DAY), role: 'admin' }
const platform = { byokEnabled: true, systemCredentialsEnabled: false, creditBillingEnabled: false, revision: 0, source: 'env', growthEnabled: true }

const user = (index: number, patch: Record<string, unknown> = {}) => ({
  id: `user_${index}`, accountId: `acct_${index}`, accountCreditBalance: index === 2 ? 1280 : 0, accountRiskStatus: 'normal', accountStatus: 'active',
  aiProcessVisible: false, createdAt: iso(-index * DAY), updatedAt: iso(-index * DAY), displayName: ['永夜', '最好的自己', '赤脚', '明先生', '安然'][index % 5],
  username: `u_${'9325213cc51d4b46bc5e0c34c3dd935e'.slice(index)}`, phone: `+86137816109${50 + index}`, lastLoginAt: iso(-index * 3_600_000),
  registeredIpAddress: `111.55.197.${70 + index}`, registeredCity: '杭州', registeredCountry: 'CN', riskStatus: 'normal', role: 'user', sessionCount: 1, status: 'active', ...patch,
})
const users = [
  user(0, { role: 'admin', email: 'admin@example.test', phone: undefined }),
  user(1), user(2, { membershipTierId: 'tier_pro', membershipTierName: '专业版', membershipExpiresAt: iso(40 * DAY) }),
  user(3, { status: 'blocked', blockedAt: iso(-DAY), blockedReason: '违规' }), user(4, { riskStatus: 'suspicious' }), user(5),
]

const task = (index: number, patch: Record<string, unknown> = {}) => ({
  id: `task_${index}`, createdAt: iso(-index * 3_600_000), updatedAt: iso(-index * 3_600_000), credentialSource: 'user', estimatedCost: 0, kind: index % 3 ? 'image_generation' : 'video_generation',
  mode: 'async', model: index % 3 ? 'doubao-seedream-5-0-pro-260628' : 'doubao-seedance-2-0-260128', outputCount: 1, owner: { accountId: 'acct_1', displayName: '永夜', email: 'a@example.test' },
  prompt: '雨夜的港口，灯塔亮起，女主站在码头尽头回望', provider: 'volcengine', retryCount: 0, status: index === 1 ? 'failed' : 'succeeded', usageAmount: 1, usageMetric: 'image', durationMs: 42_000 + index * 1000, ...patch,
})
const bucket = (key: string, taskCount: number, label?: string) => ({ key, taskCount, actualCost: 0, ...(label ? { label } : {}) })
const aggregate = {
  totals: { taskCount: 720, succeededCount: 544, failedCount: 176, runningCount: 0, actualCost: 775, estimatedCost: 775, accountCount: 7, averageDurationMs: 280_000 },
  byStatus: [bucket('succeeded', 544), bucket('failed', 176)], byKind: [bucket('image_generation', 532), bucket('video_generation', 188)],
  byProvider: [bucket('volcengine', 642), bucket('openai', 78)], byModel: [bucket('doubao-seedream-5-0-pro-260628', 253), bucket('gpt-image-2.6-flare', 72)],
  byAccount: [bucket('acct_1', 575, 'huahua@example.com'), bucket('acct_2', 44, '沐沐')],
}

async function setup(page: Page) {
  const auth = { session: { id: 'session', userId: admin.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: admin }
  await page.addInitScript((auth) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, auth)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: admin } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: platform } }))
  await page.route(url => url.pathname === '/api/admin/users', route => route.fulfill({ json: { items: users, limit: 20, offset: 0, totalCount: 364 } }))
  await page.route(url => url.pathname === '/api/admin/tasks', route => route.fulfill({ json: { items: [0, 1, 2, 3, 4].map(index => task(index)), limit: 20, offset: 0, totalCount: 720 } }))
  await page.route(url => url.pathname === '/api/admin/tasks/aggregate', route => route.fulfill({ json: { item: aggregate } }))
  await page.route('**/api/admin/payments/methods', route => route.fulfill({ json: { secretsAvailable: true, items: [{
    id: 'pm_alipay', provider: 'alipay', name: '支付宝', enabled: true, environment: 'sandbox', config: { appId: '9021000000009400', qrExpiresMinutes: 15 },
    secrets: { privateKey: true, alipayPublicKey: true }, keyPreview: 'a7187ee7', status: 'failing', lastErrorCode: 'ALIPAY_HTTP_ERROR', checkedAt: iso(-3_600_000),
    notifyPath: '/api/payments/notify/alipay', position: 0, revision: 2, createdAt: iso(-DAY), updatedAt: iso(-DAY) }] } }))
  await page.route(url => url.pathname === '/api/admin/growth/orders', route => route.fulfill({ json: { items: [0, 1, 2, 3].map(index => ({
    id: `mord_${index}`, orderNo: `M2026101502035${index}049085`, planId: 'plan_pro_m', tierName: '专业版', durationDays: 30, amountMinor: 3000, currency: 'CNY',
    status: index === 0 ? 'paid' : 'cancelled', createdAt: iso(-index * 60_000), expiresAt: iso(-index * 60_000),
    account: { id: 'acct_1', userId: 'user_1', name: 'HUA HUA' }, payment: { id: `pay_${index}`, tradeNo: `P${index}`, status: 'closed', provider: 'alipay', methodName: '支付宝' } })) } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('administration pages open on their work, with one-line filters and quiet ordinary values', async ({ page }) => {
  test.setTimeout(240_000)
  await setup(page)

  await page.goto('/admin/users')
  const workspace = page.getByRole('region', { name: '创作工作区' })
  await expect(workspace.getByRole('heading', { name: '用户管理' })).toHaveClass(/sr-only/)
  // An ordinary account reads as one quiet word; only exceptions get a badge.
  await expect(page.getByRole('row', { name: /赤脚|明先生/ }).first()).toBeVisible()
  await expect(workspace.getByRole('button', { name: '创建用户' })).toBeVisible()
  await expect(page.locator('aside').getByRole('navigation', { name: '用量' })).toHaveCount(0)
  await page.screenshot({ path: `${shots}/users.png`, fullPage: true })
  // The detail sheet leads with the person and three figures; history and raw ids stay folded.
  await page.getByRole('button', { name: /最好的自己/ }).first().click()
  const userSheet = page.getByRole('dialog')
  await expect(userSheet.getByRole('heading', { name: '最好的自己' })).toBeVisible()
  await expect(userSheet.getByRole('button', { name: /技术标识/ })).toBeVisible()
  await page.screenshot({ path: `${shots}/user-sheet.png` })
  await page.keyboard.press('Escape')

  await page.goto('/admin/tasks')
  await expect(workspace.getByText('720', { exact: true })).toBeVisible()
  await expect(workspace.getByRole('button', { name: /更多筛选/ })).toBeVisible()
  await page.screenshot({ path: `${shots}/tasks.png`, fullPage: true })
  await page.getByRole('row').nth(1).click()
  const taskSheet = page.getByRole('dialog')
  await expect(taskSheet.getByRole('button', { name: /技术标识/ })).toBeVisible()
  await page.screenshot({ path: `${shots}/task-sheet.png` })
  await page.keyboard.press('Escape')

  await page.goto('/admin/payments')
  await expect(workspace.getByRole('button', { name: '测试连接' })).toBeVisible()
  await page.screenshot({ path: `${shots}/payments.png`, fullPage: true })

  await page.goto('/admin/orders?view=orders')
  await expect(workspace.getByRole('textbox', { name: '搜索订单号或档位' })).toBeVisible()
  await page.screenshot({ path: `${shots}/orders.png`, fullPage: true })

  for (const path of ['membership', 'membership-access', 'invite-policy', 'growth', 'billing', 'storage', 'blacklist', 'pricing', 'ai-policy', 'ai-services', 'auth', 'browser-access', 'runtime-tuning', 'packs']) {
    await page.goto(`/admin/${path}`)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${shots}/${path}.png`, fullPage: true })
  }
})
