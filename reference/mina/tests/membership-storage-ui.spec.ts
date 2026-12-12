import { test, expect, type Page } from '@playwright/test'

/**
 * Storage space per membership tier, over mocked HTTP: plan cards lead with their space, the pass
 * says what an ending membership will mean for the files, the storage page explains an overage
 * with its deadline and the ways out, and administrators set space per tier and the grace period.
 */
const shots = 'temp/membership-storage'
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString()
const DAY = 86_400_000
const GB = 1024 ** 3
const admin = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: iso(-30 * DAY), updatedAt: iso(-DAY), role: 'admin' }
const platform = { byokEnabled: true, systemCredentialsEnabled: false, creditBillingEnabled: false, revision: 0, source: 'env', growthEnabled: true }
const plan = (id: string, durationDays: number, priceMinor: number) => ({ id, durationDays, priceMinor, listPriceMinor: null, currency: 'CNY', enabled: true })
const limits = { windowHours: 5, imageLimit: 100, videoLimit: 50, tokenLimit: 500_000_000 }

const usage = (patch: Record<string, unknown>) => ({
  byKind: [], byPurpose: [], graceDays: 7, objectCount: 418, pendingPurgeBytes: 0, pendingPurgeObjectCount: 0, planName: '专业版', purgeAfterDays: 30,
  quotaBytes: 20 * GB, quotaSource: 'tier', baseQuotaBytes: GB, overageGraceDays: 30, overageRestoreDays: 7, trashBytes: 120 * 1024 ** 2, trashObjectCount: 6, usedBytes: Math.round(2.4 * GB), ...patch,
})
const tiers = [
  { id: 'tier_default', name: '基础会员', rank: 0, isDefault: true, highlights: [], storageQuotaBytes: null, ...limits, accountCount: 0, createdAt: iso(-9 * DAY), updatedAt: iso(-9 * DAY), plans: [] },
  { id: 'tier_pro', name: '专业版', description: '面向独立创作者的日常产能', rank: 1, isDefault: false, highlights: ['完整的 AI 创作流程'], storageQuotaBytes: 20 * GB, ...limits,
    accountCount: 128, createdAt: iso(-8 * DAY), updatedAt: iso(-2 * DAY), plans: [plan('plan_pro_m', 30, 3990)] },
]
const catalog = {
  tiers: [
    { id: 'tier_lite', name: '轻量版', current: false, highlights: ['完整的 AI 创作流程'], limits, storageQuotaBytes: 2 * GB,
      plans: [{ ...plan('plan_lite_m', 30, 1990), outcome: { kind: 'switch', startsAt: iso(0), endsAt: iso(40 * DAY), carriedDays: 10 } }] },
    { id: 'tier_pro', name: '专业版', current: true, highlights: ['完整的 AI 创作流程', '持续更新的创作课程'], limits, storageQuotaBytes: 20 * GB,
      plans: [{ ...plan('plan_pro_m', 30, 3990), outcome: { kind: 'extend', startsAt: iso(12 * DAY), endsAt: iso(42 * DAY), carriedDays: 0 } }] },
  ],
  methods: [{ id: 'pm_alipay', provider: 'alipay', name: '支付宝' }],
}

async function setup(page: Page, storage: Record<string, unknown>) {
  const auth = { session: { id: 'session', userId: admin.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: admin }
  await page.addInitScript((auth) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, auth)
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: admin } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: platform } }))
  await page.route('**/api/billing/overview', route => route.fulfill({ json: { item: {
    accountId: 'account', billingStatus: 'active', creditBalance: 0, currency: 'credit', planName: '专业版',
    storage: { planName: '专业版', quotaBytes: storage.quotaBytes, usedBytes: storage.usedBytes } } } }))
  await page.route('**/api/account/membership', route => route.fulfill({ json: { item: {
    access: 'member', requireMembership: false, tier: { id: 'tier_pro', name: '专业版', windowHours: 5, isDefault: false },
    expiresAt: iso(12 * DAY), enforced: true, meters: [
      { kind: 'image', used: 12, limit: 100, bonusRemaining: 0 }, { kind: 'video', used: 3, limit: 50, bonusRemaining: 0 }, { kind: 'token', used: 1_000_000, limit: 500_000_000, bonusRemaining: 0 },
    ] } } }))
  await page.route('**/api/account/membership/plans', route => route.fulfill({ json: { item: catalog } }))
  await page.route(url => url.pathname === '/api/account/membership/orders', route => route.fulfill({ json: { items: [] } }))
  await page.route(url => url.pathname === '/api/account/storage', route => route.fulfill({ json: { item: storage } }))
  await page.route(url => url.pathname === '/api/account/storage/objects', route => route.fulfill({ json: { items: [
    { id: 'media_1', byteSize: 380 * 1024 ** 2, createdAt: iso(-DAY), kind: 'video', lifecycleState: 'live', origin: 'task_output', purpose: 'task_output', status: 'ready', storageKey: 'k1', displayName: '雨夜港口.mp4' },
    { id: 'media_2', byteSize: 4 * 1024 ** 2, createdAt: iso(-2 * DAY), kind: 'image', lifecycleState: 'live', origin: 'user_upload', purpose: 'asset_library', status: 'ready', storageKey: 'k2', displayName: '女主定妆.png' },
  ], limit: 24, offset: 0, totalBytes: 384 * 1024 ** 2, totalCount: 2 } }))
  await page.route('**/api/admin/growth/tiers', route => route.fulfill({ json: { items: tiers, enforcement: { enabled: true, revision: 1, updatedAt: iso(-DAY) },
    defaultAccountCount: 2_406, platformStorageQuotaBytes: GB, storageOverageGraceDays: 30 } }))
  const policy = { autoPurgeEnabled: true, maxTrashRatio: 2, purgeAfterDays: 30, sweepBatchSize: 500, trashGraceDays: 7, overageCleanupEnabled: true, overageGraceDays: 30, overageRestoreDays: 7 }
  await page.route('**/api/admin/storage/policy', route => route.fulfill({ json: { item: { policy, revision: 1, source: 'database', updatedAt: iso(-DAY) } } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('the membership page shows each tier\'s space and what an ending membership means for the files', async ({ page }) => {
  await setup(page, usage({ fallback: { quotaBytes: GB, at: iso(12 * DAY) } }))
  await page.goto('/account/membership')
  const pass = page.getByRole('region', { name: '会员等级' })
  await expect(pass.getByText('存储空间', { exact: true })).toBeVisible()
  await expect(pass.getByText(/会员到期后空间回到 1 GB，超出的 1\.4 GB 需在到期后 30 天内清理/)).toBeVisible()
  await expect(page.getByText('20 GB 存储空间')).toBeVisible()
  // A tier smaller than what the account already holds says so before anyone pays.
  await expect(page.getByText(/该档位空间为 2 GB，少于你已用的 2\.4 GB/)).toBeVisible()
  await page.screenshot({ path: `${shots}/membership.png`, fullPage: true })
  await page.getByRole('button', { name: '会员到期后，我的文件会怎样？' }).click()
  await expect(page.getByText(/到期后空间回到 1 GB；如果已用超过它，你有 30 天时间.*移入的文件 7 天内仍可在回收站恢复/)).toBeVisible()
})

test('an account over its space sees the deadline, what is blocked, and the ways out', async ({ page }) => {
  await setup(page, usage({ planName: '基础会员', quotaBytes: GB, usedBytes: Math.round(2.4 * GB),
    overage: { since: iso(-18 * DAY), excessBytes: Math.round(1.4 * GB), cleanupAt: iso(12 * DAY) } }))
  await page.goto('/account/storage')
  const notice = page.getByRole('alert')
  await expect(notice.getByText('存储空间超出 1.4 GB')).toBeVisible()
  await expect(notice.getByText('还剩 12 天')).toBeVisible()
  await expect(notice.getByRole('link', { name: '升级会员' })).toHaveAttribute('href', '/account/membership')
  await page.screenshot({ path: `${shots}/storage-over.png`, fullPage: true })
  // "Largest first" turns the list to size order, the quickest way back under.
  const objects = page.waitForRequest(request => request.url().includes('/api/account/storage/objects') && request.url().includes('sort=size_desc'))
  await notice.getByRole('button', { name: '从最大的文件看起' }).click()
  await objects
  await expect(page.getByRole('radio', { name: '最大' })).toHaveAttribute('data-state', 'on')
  // The workspace sidebar carries the usage block (account settings list the same pages instead).
  await page.goto('/projects')
  await expect(page.locator('aside').getByText('超出', { exact: true })).toBeVisible()
})

test('administrators set space per tier, and the grace period an account has once over', async ({ page }) => {
  await setup(page, usage({}))
  await page.goto('/admin/membership')
  await page.getByRole('button', { name: /专业版/ }).first().click()
  const editor = page.locator('form')
  await expect(editor.getByRole('radio', { name: '20 GB' })).toHaveAttribute('data-state', 'on')
  await editor.getByRole('radio', { name: '5 GB' }).click()
  await expect(editor.getByText(/调低后，128 位成员中用量超过 5 GB 的会进入清理宽限期/)).toBeVisible()
  await page.screenshot({ path: `${shots}/admin-tier.png`, fullPage: true })
  await editor.getByRole('radio', { name: '平台默认' }).click()
  await expect(editor.locator('#tier-storage')).toHaveValue('')

  await page.goto('/admin/storage')
  await page.getByRole('tab', { name: '媒体清理' }).click()
  await expect(page.getByText('超出空间的账号')).toBeVisible()
  await expect(page.getByRole('combobox', { name: '宽限期的保存期限' })).toHaveText('30 天')
  await expect(page.getByRole('combobox', { name: '移入后可恢复的保存期限' })).toHaveText('7 天')
  await page.screenshot({ path: `${shots}/admin-storage-policy.png`, fullPage: true })
})

for (const existingYear of [false, true]) {
  test(`saving sale plans clears unsaved changes${existingYear ? ' after the server sorts them' : ''}`, async ({ page }) => {
    await setup(page, usage({}))
    let savedTier = { ...tiers[1]!, plans: existingYear ? [plan('plan_pro_y', 365, 36500)] : [] }
    const submissions: { plans: { id?: string; durationDays: number }[] }[] = []
    await page.route('**/api/admin/growth/tiers', route => route.fulfill({ json: {
      items: [tiers[0], savedTier], enforcement: { enabled: true, revision: 1, updatedAt: iso(-DAY) },
      defaultAccountCount: 2_406, platformStorageQuotaBytes: GB, storageOverageGraceDays: 30,
    } }))
    await page.route('**/api/admin/growth/tiers/tier_pro', async route => {
      expect(route.request().method()).toBe('PUT')
      const input = route.request().postDataJSON()
      submissions.push(input)
      savedTier = { ...savedTier, ...input, plans: input.plans.map((item: typeof savedTier.plans[number]) => ({
        ...item, id: item.id ?? `plan_pro_${item.durationDays}`, currency: 'CNY',
      })).sort((a: typeof savedTier.plans[number], b: typeof savedTier.plans[number]) => a.durationDays - b.durationDays) }
      await route.fulfill({ json: { item: savedTier } })
    })

    await page.goto('/admin/membership')
    await page.getByRole('button', { name: /专业版/ }).first().click()
    const editor = page.locator('form')
    const save = editor.getByRole('button', { name: '保存', exact: true })
    await editor.getByRole('button', { name: '添加 1 个月 方案', exact: true }).click()
    await editor.getByRole('button', { name: '添加 3 个月 方案', exact: true }).click()
    if (!existingYear) await editor.getByRole('button', { name: '添加 1 年 方案', exact: true }).click()
    await expect(editor.getByText('有未保存的更改', { exact: true })).toBeVisible()
    await save.click()
    await expect(editor.getByText('已保存 · 对所有会员生效', { exact: true })).toBeVisible()
    await expect(save).toBeDisabled()
    await expect(editor.getByText('有未保存的更改', { exact: true })).toHaveCount(0)
    expect(submissions).toHaveLength(1)
    expect(submissions[0]!.plans.some(item => !item.id)).toBe(true)
    const durations = editor.getByRole('spinbutton', { name: '时长', exact: true })
    await expect(durations).toHaveCount(3)
    for (const [index, days] of ['30', '90', '365'].entries()) await expect(durations.nth(index)).toHaveValue(days)

    // A subsequent edit must retain the IDs assigned by the first save.
    await editor.getByRole('textbox', { name: '说明', exact: true }).fill('已更新的会员说明')
    await save.click()
    await expect(save).toBeDisabled()
    await expect(editor.getByText('已保存 · 对所有会员生效', { exact: true })).toBeVisible()
    expect(submissions).toHaveLength(2)
    expect(submissions[1]!.plans.map(item => item.id)).toEqual(savedTier.plans.map(item => item.id))
    await page.getByRole('button', { name: /基础会员/ }).first().click()
    await expect(editor.getByRole('heading', { name: '基础会员', exact: true })).toBeVisible()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
  })
}
