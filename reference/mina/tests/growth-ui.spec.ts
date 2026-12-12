import { test, expect, type Page } from '@playwright/test'

const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString()
const HOUR = 3_600_000
const DAY = 24 * HOUR
const platform = { byokEnabled: true, systemCredentialsEnabled: true, creditBillingEnabled: true, revision: 0, source: 'env', growthEnabled: true }
const admin = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: iso(-30 * DAY), updatedAt: iso(-DAY), role: 'admin' }

const plan = (id: string, durationDays: number, priceMinor: number, listPriceMinor: number | null = null) => ({ id, durationDays, priceMinor, listPriceMinor, currency: 'CNY', enabled: true })
const tiers = [
  { id: 'tier_default', name: '基础会员', rank: 0, isDefault: true, windowHours: 5, imageLimit: 20, videoLimit: 5, tokenLimit: 20_000_000, accountCount: 0, createdAt: iso(-9 * DAY), updatedAt: iso(-9 * DAY), plans: [] },
  { id: 'tier_pro', name: '专业版', description: '面向独立创作者的日常产能', rank: 1, isDefault: false, windowHours: 5, imageLimit: 100, videoLimit: 50, tokenLimit: 500_000_000, accountCount: 128, createdAt: iso(-8 * DAY), updatedAt: iso(-2 * DAY),
    plans: [plan('plan_pro_m', 30, 3990), plan('plan_pro_y', 365, 39900, 47880)] },
  { id: 'tier_studio', name: '工作室', rank: 2, isDefault: false, windowHours: 24, imageLimit: 1000, videoLimit: 300, tokenLimit: null, accountCount: 12, createdAt: iso(-7 * DAY), updatedAt: iso(-DAY),
    plans: [plan('plan_studio_m', 30, 9900)] },
]
const outcome = (kind: 'start' | 'extend' | 'switch', days: number, carriedDays = 0) => ({ kind, startsAt: iso(0), endsAt: iso(days * DAY), carriedDays })
const catalog = {
  tiers: [
    { id: 'tier_pro', name: '专业版', description: '面向独立创作者的日常产能', current: true, highlights: ['完整的 AI 创作流程', '持续更新的创作课程'], limits: { windowHours: 5, imageLimit: 100, videoLimit: 50, tokenLimit: 500_000_000 }, storageQuotaBytes: 100 * 1024 ** 3,
      plans: [{ ...plan('plan_pro_m', 30, 3990), outcome: outcome('extend', 117) }, { ...plan('plan_pro_y', 365, 39900, 47880), outcome: outcome('extend', 452) }] },
    { id: 'tier_studio', name: '工作室', current: false, highlights: ['高速稳定的网络', '完整的 AI 创作流程', '优先客服支持'], limits: { windowHours: 24, imageLimit: 1000, videoLimit: 300, tokenLimit: null }, storageQuotaBytes: 1024 ** 4,
      plans: [{ ...plan('plan_studio_m', 30, 9900), outcome: outcome('switch', 65, 35) }] },
  ],
  methods: [{ id: 'pm_alipay', provider: 'alipay', name: '支付宝' }],
}
const policy = { enabled: true, inviterReward: { image: 10, video: 5, token: 1_000_000 }, inviteeReward: { image: 5, video: 2, token: 500_000 }, rewardTrigger: 'phone_verified', rewardValidDays: 90, maxRewardedInvites: 50, rejectSameIp: true }

async function setup(page: Page, options: { authenticated?: boolean; growth?: boolean; platformAi?: boolean } = {}) {
  const authenticated = options.authenticated ?? true
  const growth = options.growth ?? true
  const platformAi = options.platformAi ?? true
  const auth = { session: { id: 'session', userId: admin.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: admin }
  await page.addInitScript(({ auth, authenticated }) => {
    localStorage.setItem('mina.locale', 'zh-Hans')
    if (authenticated) localStorage.setItem('mina.auth.session', JSON.stringify(auth))
  }, { auth, authenticated })
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: admin } }))
  await page.route('**/api/auth/config', route => route.fulfill({ json: { registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: true, smsLoginEnabled: false, smsRegistrationEnabled: false, invitationsEnabled: true } }))
  await page.route('**/api/platform/ai-settings', route => route.fulfill({ json: { item: { ...platform, systemCredentialsEnabled: platformAi, creditBillingEnabled: platformAi, growthEnabled: growth } } }))
  await page.route('**/api/billing/overview', route => route.fulfill({ json: { item: {
    accountId: 'account', billingStatus: 'active', creditBalance: 12_840, currency: 'credit', planName: 'Free', storage: { planName: 'Free', quotaBytes: 100, usedBytes: 62 } } } }))
  await page.route('**/api/admin/growth/switch', route => route.fulfill({ json: { enabled: growth, revision: 2, updatedAt: iso(-DAY) } }))
  await page.route('**/api/account/membership', route => route.fulfill({ json: { item: {
    access: 'member', requireMembership: true,
    tier: { id: 'tier_pro', name: '专业版', description: '面向独立创作者的日常产能', windowHours: 5, isDefault: false },
    expiresAt: iso(87 * DAY), enforced: true,
    window: { startedAt: iso(-(2 * HOUR + 46 * 60_000)), endsAt: iso(2 * HOUR + 14 * 60_000) },
    meters: [
      { kind: 'image', used: 62, limit: 100, bonusRemaining: 10 },
      { kind: 'video', used: 46, limit: 50, bonusRemaining: 5 },
      { kind: 'token', used: 120_000_000, limit: 500_000_000, bonusRemaining: 1_000_000 },
    ],
    bonusExpiresAt: iso(41 * DAY),
  } } }))
  await page.route('**/api/account/invites', route => route.fulfill({ json: { item: {
    code: 'AB3XK9PQ', policy: { enabled: true, inviterReward: policy.inviterReward, inviteeReward: policy.inviteeReward, rewardTrigger: 'phone_verified', rewardValidDays: 90 },
    stats: { invited: 12, rewarded: 9, pending: 2, unrewarded: 1 },
    rewards: { granted: { image: 90, video: 45, token: 9_000_000 }, used: { image: 31, video: 12, token: 2_400_000 }, remaining: { image: 59, video: 33, token: 6_600_000 } },
  } } }))
  const reward = (used: number) => ({ granted: policy.inviterReward, remaining: { image: 10 - used, video: 5 - Math.min(used, 5), token: 1_000_000 - used * 100_000 }, expiresAt: iso((90 - used * 7) * DAY) })
  await page.route('**/api/account/invites/invitations**', route => route.fulfill({ json: { items: [
    { id: 'inv-1', invitee: { userId: 'user_a', name: '林**' }, createdAt: iso(-2 * DAY), channel: 'link', rewardStatus: 'rewarded', reward: reward(3) },
    { id: 'inv-2', invitee: { userId: 'user_b', name: '138****5521' }, createdAt: iso(-3 * DAY), channel: 'code', rewardStatus: 'pending' },
    { id: 'inv-3', invitee: { userId: 'user_c', name: '周*' }, createdAt: iso(-6 * DAY), channel: 'link', rewardStatus: 'rewarded', reward: reward(10) },
    { id: 'inv-4', invitee: { userId: 'user_d', name: 'mi***@example.com' }, createdAt: iso(-9 * DAY), channel: 'link', rewardStatus: 'rejected', rejectReason: 'same_ip' },
    { id: 'inv-5', invitee: { userId: 'user_e', name: '陈**' }, createdAt: iso(-12 * DAY), channel: 'link', rewardStatus: 'rewarded', reward: reward(0) },
  ], nextCursor: 'next' } }))
  await page.route('**/api/account/membership/plans', route => route.fulfill({ json: { item: catalog } }))
  await page.route(url => url.pathname === '/api/account/membership/orders', route => route.fulfill({ json: { items: [
    { id: 'mord_old', orderNo: 'M20260912083011482913', planId: 'plan_pro_m', tierName: '专业版', durationDays: 30, amountMinor: 3990, currency: 'CNY', status: 'paid',
      createdAt: iso(-31 * DAY), expiresAt: iso(-31 * DAY), paidAt: iso(-31 * DAY), membershipEndsAt: iso(87 * DAY) },
  ] } }))
  await page.route('**/api/admin/growth/tiers', route => route.fulfill({ json: { items: tiers, enforcement: { enabled: true, revision: 1, updatedAt: iso(-DAY) }, defaultAccountCount: 2_406, platformStorageQuotaBytes: 1024 ** 3, storageOverageGraceDays: 30 } }))
  await page.route('**/api/admin/growth/invite-policy', route => route.fulfill({ json: { config: policy, defaults: policy, source: 'database', revision: 3, updatedAt: iso(-DAY) } }))
  await page.route('**/api/invites/AB3XK9PQ', route => route.fulfill({ json: { valid: true, inviterName: 'Mina Studio', inviteeReward: policy.inviteeReward, rewardTrigger: 'phone_verified' } }))
  await page.setViewportSize({ width: 1440, height: 1000 })
}

test('a member reads their window allowance, reset clock and reward balance', async ({ page }) => {
  await setup(page)
  await page.goto('/account/membership')
  await expect(page.getByRole('heading', { name: '会员', exact: true })).toBeVisible()
  await expect(page.getByText('专业版').first()).toBeVisible()
  await expect(page.getByText(/2 小时 1[34] 分后重置/)).toBeVisible()
  await expect(page.getByRole('meter', { name: '视频' })).toHaveAttribute('aria-valuenow', '46')
  await expect(page.getByText('另有额外用量 10', { exact: true })).toBeVisible()
  const nav = page.getByRole('navigation', { name: '账户设置' })
  await expect(nav.getByRole('link', { name: '会员' })).toHaveAttribute('aria-current', 'page')
  await page.screenshot({ path: 'temp/growth-ui/membership.png', fullPage: true })
})

test('an inviter copies their link and sees who joined and how much of each reward is spent', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await setup(page)
  await page.goto('/account/invites')
  await expect(page.getByText('AB3XK9PQ')).toBeVisible()
  await page.getByRole('button', { name: '复制链接' }).click()
  await expect(page.getByRole('button', { name: '已复制' })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/i\/AB3XK9PQ$/)
  await expect(page.getByText('林**')).toBeVisible()
  await expect(page.getByText('待验证').first()).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/invites.png', fullPage: true })
  // At phone width the table becomes stacked rows and nothing scrolls sideways.
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: 'temp/growth-ui/invites-mobile.png', fullPage: true })
})

test('an administrator edits a tier against a live one-line preview', async ({ page }) => {
  await setup(page)
  await page.goto('/admin/membership')
  await expect(page.getByRole('heading', { name: '会员等级', exact: true })).toBeVisible()
  await page.getByRole('region', { name: '创作工作区' }).getByRole('button', { name: /专业版/ }).click()
  await expect(page.getByRole('paragraph').filter({ hasText: '每 5 小时用自带密钥：图片生成 100 · 视频生成 50 · Token 5亿' })).toBeVisible()
  await page.getByRole('radio', { name: '1 天' }).click()
  await expect(page.getByRole('paragraph').filter({ hasText: /每 1 天用自带密钥：图片生成 100/ })).toBeVisible()
  await expect(page.getByText('有未保存的更改')).toBeVisible()
  await page.getByRole('button', { name: '完整的 AI 创作流程' }).click()
  await page.getByPlaceholder('自定义权益', { exact: false }).fill('200 GB 云端空间')
  await page.getByRole('button', { name: '添加', exact: true }).click()
  await expect(page.getByRole('textbox', { name: '会员权益' })).toHaveCount(2)
  await page.screenshot({ path: 'temp/growth-ui/admin-tiers.png', fullPage: true })
})

test('an administrator tunes invitation rewards and sees the sign-up notice', async ({ page }) => {
  await setup(page)
  await page.goto('/admin/invite-policy')
  await expect(page.getByRole('heading', { name: '邀请策略', exact: true })).toBeVisible()
  await expect(page.getByText('注册并完成手机验证后，用自己的 API 密钥生成时可额外使用：5 次图片生成 · 2 次视频生成 · 50万 Token。')).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/admin-invite-policy.png', fullPage: true })
})

test('an invitation link opens sign-up with the inviter and the welcome reward', async ({ page }) => {
  await setup(page, { authenticated: false })
  await page.goto('/i/Ab3xK9pQ')
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText('Mina Studio 邀请你加入行尘')).toBeVisible()
  let body: Record<string, unknown> | undefined
  await page.route('**/api/auth/register', async route => { body = route.request().postDataJSON(); await route.fulfill({ status: 400, json: { code: 'X', message: 'stop' } }) })
  await page.getByLabel('用户名').fill('new_member')
  await page.getByLabel('邮箱').fill('new@example.test')
  await page.locator('input[type=password]').first().fill('a-strong-password-1')
  await page.getByRole('button', { name: /创建账号|注册/ }).click()
  await expect.poll(() => body?.inviteCode).toBe('AB3XK9PQ')
  await page.screenshot({ path: 'temp/growth-ui/signup-invite.png', fullPage: true })
})

test('an administrator puts a user on a tier for a period from the user table', async ({ page }) => {
  await setup(page)
  const member = { id: 'user_lin', username: 'lin', displayName: '林一', email: 'lin@example.test', accountId: 'acct_lin', accountCreditBalance: 12, accountRiskStatus: 'normal', accountStatus: 'active',
    riskStatus: 'normal', role: 'user', status: 'active', sessionCount: 1, createdAt: iso(-20 * DAY), updatedAt: iso(-DAY), membershipTierId: 'tier_pro', membershipTierName: '专业版', membershipExpiresAt: iso(30 * DAY) }
  await page.route('**/api/admin/users?**', route => route.fulfill({ json: { items: [member], limit: 25, offset: 0, totalCount: 1 } }))
  let body: Record<string, unknown> | undefined
  await page.route('**/api/admin/growth/users/user_lin/membership', async route => { body = route.request().postDataJSON(); await route.fulfill({ json: { item: { ...member, membershipTierId: 'tier_studio', membershipTierName: '工作室' } } }) })
  await page.goto('/admin/users')
  await expect(page.getByRole('cell', { name: /专业版/ })).toBeVisible()
  await page.getByRole('button', { name: '用户操作' }).click()
  await page.getByRole('menuitem', { name: '设置会员等级' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('radio', { name: /专业版/ })).toHaveAttribute('aria-checked', 'true')
  await dialog.getByRole('radio', { name: /工作室/ }).click()
  await dialog.getByRole('button', { name: '90 天' }).click()
  await expect(dialog.getByRole('button', { name: '90 天' })).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByRole('button', { name: '30 天' })).toHaveAttribute('aria-pressed', 'false')
  await page.mouse.move(0, 0)
  await page.screenshot({ path: 'temp/growth-ui/admin-user-membership.png' })
  await dialog.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => body?.tierId).toBe('tier_studio')
  expect(Date.parse(String(body?.expiresAt)) - Date.now()).toBeGreaterThan(89 * DAY)
})

test('with growth off, members see no growth entry and no growth request is made', async ({ page }) => {
  await setup(page, { growth: false })
  const growthCalls: string[] = []
  page.on('request', request => { if (/\/api\/account\/(membership|invites)/.test(request.url())) growthCalls.push(request.url()) })
  await page.goto('/account/profile')
  const nav = page.getByRole('navigation', { name: '账户设置' })
  await expect(nav.getByRole('link', { name: '个人资料' })).toBeVisible()
  await expect(nav.getByRole('link', { name: '会员' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: '邀请好友' })).toHaveCount(0)
  await page.goto('/account/membership')
  await expect(page.getByText('当前未开放')).toBeVisible()
  expect(growthCalls).toEqual([])
  await page.route('**/api/admin/users?**', route => route.fulfill({ json: { items: [], limit: 25, offset: 0, totalCount: 0 } }))
  await page.goto('/admin/users')
  await expect(page.getByRole('columnheader', { name: '会员等级' })).toHaveCount(0)
  await page.goto('/admin/membership')
  await expect(page.getByText('营销总开关已关闭：此处配置会保留，但暂不生效。')).toBeVisible()
})

test('an administrator switches growth on after confirming what it changes', async ({ page }) => {
  await setup(page, { growth: false })
  let body: Record<string, unknown> | undefined
  await page.route('**/api/admin/growth/switch', async route => {
    if (route.request().method() === 'PUT') { body = route.request().postDataJSON(); return route.fulfill({ json: { enabled: true, revision: 3, updatedAt: iso(0) } }) }
    return route.fulfill({ json: { enabled: false, revision: 2, updatedAt: iso(-DAY) } })
  })
  await page.goto('/admin/growth')
  await expect(page.getByRole('heading', { name: '营销功能已关闭' })).toBeVisible()
  await page.route('**/api/admin/growth/access', route => route.fulfill({ json: { config: { trial: { enabled: true, days: 3, tierId: null }, requireMembership: true },
    defaults: { trial: { enabled: true, days: 3, tierId: null }, requireMembership: true }, source: 'default', revision: 0,
    stats: { withoutMembership: 2406, onTrial: 0, trialEligible: 2406 } } }))
  await expect(page.getByText('未生效')).toHaveCount(4)
  await page.screenshot({ path: 'temp/growth-ui/admin-growth-off.png', fullPage: true })
  await page.getByRole('switch', { name: '营销开关' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('开启营销功能？')
  // Accounts that predate growth start their trial now, however long ago they signed up.
  await expect(page.getByRole('alertdialog')).toContainText('2,406 个没有会员的已有账户从现在开始试用 3 天')
  await expect(page.getByRole('alertdialog')).toContainText('试用结束后，需开通会员才能用自带密钥生成。')
  await page.screenshot({ path: 'temp/growth-ui/admin-growth-confirm.png' })
  await page.getByRole('button', { name: '开启', exact: true }).click()
  await expect.poll(() => body).toEqual({ enabled: true, expectedRevision: 2 })
  await expect(page.getByRole('heading', { name: '营销功能已开启' })).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/admin-growth-on.png', fullPage: true })
})

test('a member switches tier by scanning a code, and the page turns to paid by itself', async ({ page }) => {
  await setup(page)
  let created: Record<string, unknown> | undefined
  let polls = 0
  const order = { id: 'mord_1', orderNo: 'M20261013120000123456', planId: 'plan_studio_m', tierName: '工作室', durationDays: 30, amountMinor: 9900, currency: 'CNY',
    status: 'pending', createdAt: iso(0), expiresAt: iso(15 * 60_000),
    payment: { id: 'pay_1', tradeNo: 'P20261013120000123456789012', status: 'pending', provider: 'alipay', methodName: '支付宝', checkout: { kind: 'qr', content: 'https://qr.alipay.com/bax00000000000000000000' } } }
  await page.route('**/api/account/membership/orders', async route => {
    if (route.request().method() !== 'POST') return route.fallback()
    created = route.request().postDataJSON()
    return route.fulfill({ status: 201, json: { item: order } })
  })
  await page.route('**/api/account/membership/orders/mord_1?**', route => {
    polls += 1
    expect(new URL(route.request().url()).searchParams.get('sync')).toBe('true')
    return route.fulfill({ json: { item: polls < 2 ? order : { ...order, status: 'paid', paidAt: iso(0), membershipEndsAt: iso(65 * DAY),
      payment: { ...order.payment, status: 'succeeded', checkout: undefined } } } })
  })
  await page.goto('/account/membership')
  await expect(page.getByRole('heading', { name: '选择方案' })).toBeVisible()
  await expect(page.getByText('立即切换，剩余价值折算 35 天', { exact: false })).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/membership-plans.png', fullPage: true })
  await page.getByRole('article').filter({ hasText: '工作室' }).getByRole('button', { name: '切换到此档位' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '支付宝扫码支付' })).toBeVisible()
  await expect(dialog.getByRole('img', { name: '支付宝付款码' })).toBeVisible()
  await expect(dialog.getByText(/付款码 1[45]:\d\d 后失效/)).toBeVisible()
  expect(created).toEqual({ planId: 'plan_studio_m', methodId: 'pm_alipay' })
  await page.screenshot({ path: 'temp/growth-ui/membership-checkout.png' })
  await expect(dialog.getByRole('heading', { name: '支付成功' })).toBeVisible({ timeout: 10_000 })
  await expect(dialog.getByText('工作室已生效')).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/membership-paid.png' })
})

test('with the platform AI on, the sidebar shows credits and membership side by side', async ({ page }) => {
  await setup(page)
  await page.route('**/api/account/ai-credentials', route => route.fulfill({ json: {
    platform: { ...platform, growthEnabled: undefined }, items: [],
    settings: [{ capability: 'image', source: 'system', revision: 0 }, { capability: 'video', source: 'user', revision: 0 }, { capability: 'llm', source: 'system', revision: 0 }] } }))
  // The usage block lives in the workspace sidebar only; account settings already list the same pages.
  await page.goto('/account/membership')
  await expect(page.locator('aside').getByRole('navigation', { name: '用量' })).toHaveCount(0)
  await page.goto('/projects')
  const usage = page.locator('aside')
  // The plan sits under the name; a member with nothing to act on gets no button beside it.
  // The membership is a ticket beside the name; a member with nothing to act on gets a quiet one.
  const account = usage.getByRole('button', { name: /Mina Studio/ })
  const block = usage.getByRole('navigation', { name: '用量' })
  await expect(block.getByRole('link', { name: '专业版', exact: true })).toHaveAttribute('href', '/account/membership')
  await expect(block.getByRole('link', { name: /积分\s*1\.3万/ })).toHaveAttribute('href', '/account/billing')
  await expect(block.getByRole('link', { name: /空间\s*62%/ })).toHaveAttribute('href', '/account/storage')
  await usage.locator('div.mt-auto').screenshot({ path: 'temp/growth-ui/sidebar-usage-platform-on.png' })
  await account.click()
  await page.screenshot({ path: 'temp/growth-ui/sidebar-account-menu.png' })
  await expect(page.getByRole('menuitem', { name: '积分与账单' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: '会员' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.goto('/account/membership')
  await page.screenshot({ path: 'temp/growth-ui/membership-member.png', fullPage: true })
  // Each capability says how it is paid for: credits on the platform's AI, the membership on one's own keys.
  await page.goto('/account/ai-credentials')
  await expect(page.getByText('消耗平台积分 · 余额 1.3万').first()).toBeVisible()
  await expect(page.getByText('计入会员额度 · 专业版')).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/ai-services-billing-notes.png', fullPage: true })
})

test('with the platform AI off, membership is the only paid entry and old billing links land on it', async ({ page }) => {
  await setup(page, { platformAi: false })
  await page.route('**/api/account/membership', route => route.fulfill({ json: { item: {
    access: 'trial', requireMembership: true, tier: { id: 'tier_pro', name: '专业版', windowHours: 5, isDefault: false },
    expiresAt: iso(2 * DAY + HOUR), enforced: true, meters: [] } } }))
  await page.goto('/account/billing')
  await expect(page).toHaveURL(/\/account\/membership$/)
  await expect(page.getByRole('navigation', { name: '账户设置' }).getByRole('link', { name: '积分与账单' })).toHaveCount(0)
  await page.screenshot({ path: 'temp/growth-ui/membership-trial.png', fullPage: true })
  await page.goto('/projects')
  const usage = page.locator('aside')
  await expect(usage.getByRole('link', { name: /专业版\s*试用剩 3 天\s*开通/ })).toHaveAttribute('href', '/account/membership')
  await usage.locator('div.mt-auto').screenshot({ path: 'temp/growth-ui/sidebar-usage-platform-off.png' })
  await usage.getByRole('button', { name: /Mina Studio/ }).click()
  await expect(page.getByRole('menuitem', { name: '会员' })).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/sidebar-usage-trial-menu.png' })
  await expect(page.getByRole('menu')).not.toContainText('积分')
  await expect(page.getByRole('menuitem', { name: '积分与账单' })).toHaveCount(0)
})

test('on the default tier with one plan on sale, the page leads with the pass, a wide plan and a plain invitation', async ({ page }) => {
  await setup(page, { platformAi: false })
  await page.route('**/api/account/membership', route => route.fulfill({ json: { item: {
    access: 'default', requireMembership: false, tier: { id: 'tier_default', name: '基础会员', windowHours: 5, isDefault: true },
    enforced: true, meters: [{ kind: 'image', used: 0, limit: null, bonusRemaining: 0 }, { kind: 'video', used: 0, limit: null, bonusRemaining: 0 }, { kind: 'token', used: 0, limit: null, bonusRemaining: 0 }] } } }))
  await page.route('**/api/account/membership/plans', route => route.fulfill({ json: { item: { ...catalog, tiers: [{ ...catalog.tiers[0]!, current: false,
    plans: [{ ...plan('plan_pro_m', 30, 3000), outcome: outcome('start', 30) }] }] } } }))
  await page.route('**/api/account/invites', route => route.fulfill({ json: { item: {
    code: 'AB3XK9PQ', policy: { enabled: false, inviterReward: policy.inviterReward, inviteeReward: policy.inviteeReward, rewardTrigger: 'phone_verified', rewardValidDays: 90 },
    stats: { invited: 0, rewarded: 0, pending: 0, unrewarded: 0 }, rewards: { granted: { image: 0, video: 0, token: 0 }, used: { image: 0, video: 0, token: 0 }, remaining: { image: 0, video: 0, token: 0 } } } } }))
  const orders = Array.from({ length: 7 }, (_, index) => ({ id: `mord_${index}`, orderNo: `M2026101502035${index}049085`, planId: 'plan_pro_m', tierName: '专业版', durationDays: 30,
    amountMinor: 3000, currency: 'CNY', status: index === 0 ? 'pending' : 'cancelled', createdAt: iso(-index * 60_000), expiresAt: iso(index === 0 ? 10 * 60_000 : -index * 60_000) }))
  await page.route(url => url.pathname === '/api/account/membership/orders', route => route.fulfill({ json: { items: orders } }))
  await page.goto('/account/membership')
  await expect(page.getByRole('heading', { name: '基础会员' })).toBeVisible()
  await expect(page.getByRole('button', { name: '升级会员' })).toBeVisible()
  // The only order that needs the member is on the page; the rest are in the history sheet.
  await expect(page.getByText('有一笔订单等待支付')).toBeVisible()
  await expect(page.getByText('M20261015020351049085')).toHaveCount(0)
  // Rewards are off: the invitation promises nothing.
  await expect(page.getByText('邀请同行，一起在行尘创作')).toBeVisible()
  await expect(page.getByText(/额外用量/)).toHaveCount(0)
  await expect(page.getByText('会员费不含 AI 模型调用费用', { exact: false })).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/membership-default.png', fullPage: true })
  await page.goto('/projects')
  await expect(page.locator('aside').getByRole('link', { name: /基础会员\s*升级/ })).toHaveAttribute('href', '/account/membership')
  await page.locator('aside div.mt-auto').screenshot({ path: 'temp/growth-ui/sidebar-pass-default.png' })
  await page.goto('/account/membership')
  await page.getByRole('button', { name: '会员费包含哪些？' }).click()
  await expect(page.getByText('模型调用本身由你的 AI 服务商收费', { exact: false })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: 'temp/growth-ui/membership-default-mobile.png', fullPage: true })
})

test('orders have their own page: search by number or tier, narrow by status, pay a waiting one', async ({ page }) => {
  await setup(page)
  const all = [
    { id: 'mord_a', orderNo: 'M20261015100000000001', planId: 'plan_pro_m', tierName: '专业版', durationDays: 30, amountMinor: 3990, currency: 'CNY', status: 'pending', createdAt: iso(-60_000), expiresAt: iso(10 * 60_000) },
    { id: 'mord_b', orderNo: 'M20261014100000000002', planId: 'plan_pro_y', tierName: '专业版', durationDays: 365, amountMinor: 39900, currency: 'CNY', status: 'paid', createdAt: iso(-DAY), expiresAt: iso(-DAY), paidAt: iso(-DAY), membershipEndsAt: iso(364 * DAY) },
    { id: 'mord_c', orderNo: 'M20261013100000000003', planId: 'plan_studio_m', tierName: '工作室', durationDays: 30, amountMinor: 9900, currency: 'CNY', status: 'cancelled', createdAt: iso(-2 * DAY), expiresAt: iso(-2 * DAY) },
  ]
  const asked: URLSearchParams[] = []
  await page.route(url => url.pathname === '/api/account/membership/orders', route => {
    const params = new URL(route.request().url()).searchParams
    asked.push(params)
    const q = params.get('q'), status = params.get('status')
    return route.fulfill({ json: { items: all.filter(order => (!status || order.status === status) && (!q || order.orderNo.includes(q) || order.tierName.includes(q))) } })
  })
  await page.goto('/account/orders')
  await expect(page.getByRole('heading', { name: '订单', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: '账户设置' }).getByRole('link', { name: '订单' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('row')).toHaveCount(4)
  await expect(page.getByRole('row', { name: /M20261015100000000001/ }).getByRole('button', { name: '继续支付' })).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/orders-page.png', fullPage: true })
  await page.getByRole('textbox', { name: '搜索订单号或档位' }).fill('工作室')
  await expect(page.getByRole('row')).toHaveCount(2)
  expect(asked.at(-1)?.get('q')).toBe('工作室')
  await page.getByRole('radio', { name: '已支付' }).click()
  await expect(page.getByText('没有符合条件的订单')).toBeVisible()
  await page.getByRole('button', { name: '清除筛选' }).click()
  await expect(page.getByRole('row')).toHaveCount(4)
})

test('a member whose trial ended is told plainly and offered the plans', async ({ page }) => {
  await setup(page)
  await page.route('**/api/account/membership', route => route.fulfill({ json: { item: { access: 'none', requireMembership: true, enforced: true, meters: [] } } }))
  await page.goto('/account/membership')
  await expect(page.getByRole('heading', { name: '尚未开通' })).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/membership-none.png', fullPage: true })
  await page.goto('/projects')
  await expect(page.locator('aside').getByRole('link', { name: /尚未开通\s*开通/ })).toHaveAttribute('href', '/account/membership')
  await page.locator('aside div.mt-auto').screenshot({ path: 'temp/growth-ui/sidebar-usage-join.png' })
  await page.goto('/account/membership')
  const banner = page.getByRole('link', { name: /邀请好友，双方都得额外用量/ })
  await expect(banner).toContainText('手机验证后生效：你得 10 次图片生成')
  await banner.screenshot({ path: 'temp/growth-ui/membership-invite-banner.png' })
  await expect(page.getByText('试用已结束。开通会员后即可继续使用自有密钥生成图片、视频和对话。')).toBeVisible()
  await expect(page.getByRole('button', { name: '开通会员' })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: 'temp/growth-ui/membership-none-mobile.png', fullPage: true })
})

test('an administrator prices a tier with plans saved together with its limits', async ({ page }) => {
  await setup(page)
  let body: Record<string, unknown> | undefined
  await page.route('**/api/admin/growth/tiers/tier_studio', async route => { body = route.request().postDataJSON(); await route.fulfill({ json: { item: tiers[2] } }) })
  await page.goto('/admin/membership')
  await page.getByRole('button', { name: /工作室/ }).click()
  await expect(page.getByText('售卖方案', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '添加 3 个月 方案' }).click()
  await expect(page.getByText('有未保存的更改')).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/admin-tier-plans.png', fullPage: true })
  await page.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => (body?.plans as unknown[] | undefined)?.length).toBe(2)
  expect((body!.plans as Array<Record<string, unknown>>)[1]).toMatchObject({ durationDays: 90, priceMinor: 29700, enabled: true })
})

test('an administrator decides what happens after the trial and sees who it affects', async ({ page }) => {
  await setup(page)
  let body: Record<string, unknown> | undefined
  const view = { config: { trial: { enabled: true, days: 3, tierId: null }, requireMembership: false }, defaults: { trial: { enabled: true, days: 3, tierId: null }, requireMembership: false },
    source: 'default', revision: 0, stats: { withoutMembership: 2406, onTrial: 37, trialEligible: 120 } }
  await page.route('**/api/admin/growth/access', async route => {
    if (route.request().method() === 'PUT') { body = route.request().postDataJSON(); return route.fulfill({ json: { ...view, config: (body as { config: unknown }).config, revision: 1, source: 'database' } }) }
    return route.fulfill({ json: view })
  })
  await page.goto('/admin/membership-access')
  await expect(page.getByRole('heading', { name: '试用与准入', exact: true })).toBeVisible()
  await expect(page.getByText('新用户注册后可免费试用「基础会员」3 天。', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: '7 天' }).click()
  await page.getByRole('radio', { name: /需开通会员才能使用/ }).click()
  await expect(page.getByText('保存后，这 2,406 个账户将无法使用自有密钥生成。')).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/admin-membership-access.png', fullPage: true })
  await page.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => body).toEqual({ config: { trial: { enabled: true, days: 7, tierId: null }, requireMembership: true }, expectedRevision: 0 })
})

test('an administrator sets up Alipay with the keys in the open and the rest under Advanced', async ({ page }) => {
  await setup(page)
  let body: Record<string, unknown> | undefined
  await page.route('**/api/admin/payments/methods', async route => {
    if (route.request().method() === 'POST') { body = route.request().postDataJSON(); return route.fulfill({ status: 201, json: { item: {} } }) }
    return route.fulfill({ json: { items: [], secretsAvailable: true } })
  })
  await page.goto('/admin/payments')
  await expect(page.getByRole('heading', { name: '支付方式', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '配置', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('App ID').fill('2021000123456789')
  await dialog.getByLabel('应用私钥').fill('MIIEvQ'.padEnd(120, 'A'))
  await dialog.getByLabel('支付宝公钥').fill('MIIBIj'.padEnd(120, 'B'))
  await dialog.getByRole('button', { name: '高级设置' }).click()
  await page.screenshot({ path: 'temp/growth-ui/admin-alipay-dialog.png' })
  await dialog.getByRole('button', { name: '保存' }).click()
  await expect.poll(() => body?.provider).toBe('alipay')
  expect(body).toMatchObject({ name: '支付宝', environment: 'production', config: { appId: '2021000123456789', qrExpiresMinutes: 15 } })
})

test('an administrator reads an order with every step of its payment', async ({ page }) => {
  await setup(page)
  const order = { id: 'mord_9', orderNo: 'M20261013093011482913', planId: 'plan_pro_m', tierName: '专业版', durationDays: 30, amountMinor: 3990, currency: 'CNY', status: 'paid',
    createdAt: iso(-HOUR), expiresAt: iso(-HOUR + 15 * 60_000), paidAt: iso(-HOUR + 60_000), membershipEndsAt: iso(30 * DAY),
    account: { id: 'acct_lin', userId: 'user_lin', name: '林一' },
    payment: { id: 'pay_9', tradeNo: 'P20261013093011123456789012', status: 'succeeded', provider: 'alipay', methodName: '支付宝' } }
  await page.route('**/api/admin/growth/orders?**', route => route.fulfill({ json: { items: [order, { ...order, id: 'mord_8', orderNo: 'M20261013080000000001', status: 'expired', paidAt: undefined, membershipEndsAt: undefined }] } }))
  await page.route('**/api/admin/payments/pay_9', route => route.fulfill({ json: { item: {
    id: 'pay_9', tradeNo: 'P20261013093011123456789012', provider: 'alipay', methodId: 'pm_alipay', methodName: '支付宝', status: 'succeeded', amountMinor: 3990, currency: 'CNY',
    providerTradeId: '2026101322001412345678901234', payer: 'lin***@example.com', expiresAt: iso(-HOUR + 15 * 60_000), paidAt: iso(-HOUR + 60_000), createdAt: iso(-HOUR),
    events: [
      { id: 'e1', kind: 'created', source: 'request', createdAt: iso(-HOUR) },
      { id: 'e2', kind: 'notified', source: 'notify', providerState: 'TRADE_SUCCESS', createdAt: iso(-HOUR + 60_000) },
      { id: 'e3', kind: 'succeeded', source: 'notify', providerState: 'TRADE_SUCCESS', createdAt: iso(-HOUR + 60_000) },
    ] } } }))
  await page.goto('/admin/orders?view=orders')
  await expect(page.getByRole('heading', { name: '增长概览', exact: true })).toHaveClass('sr-only')
  await page.getByRole('button', { name: /M20261013093011482913/ }).click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByText('2026101322001412345678901234')).toBeVisible()
  await expect(sheet.getByText('收到渠道通知')).toBeVisible()
  await page.screenshot({ path: 'temp/growth-ui/admin-orders.png' })
})

test('an administrator configures WeChat Native with a public key ID, then edits without exposing saved credentials', async ({ page }) => {
  await setup(page)
  let saved: Record<string, unknown> | undefined
  let body: Record<string, unknown> | undefined
  await page.route('**/api/admin/payments/methods', async route => {
    if (route.request().method() === 'POST') {
      body = route.request().postDataJSON()
      saved = { id: 'pm_wechat', provider: 'wechat_pay', name: '微信支付', enabled: false, environment: 'production', config: body!.config,
        secrets: { merchantPrivateKey: true, merchantCertificateSerialNumber: true, apiV3Key: true, platformPublicKey: true, platformKeyId: true },
        keyPreview: 'abcdef12', status: 'untested', notifyPath: '/api/payments/notify/wechat_pay', position: 0, revision: 1, createdAt: iso(0), updatedAt: iso(0) }
      return route.fulfill({ status: 201, json: { item: saved } })
    }
    return route.fulfill({ json: { items: saved ? [saved] : [], secretsAvailable: true } })
  })
  await page.route('**/api/admin/payments/methods/pm_wechat', async route => {
    body = route.request().postDataJSON()
    const method = body!.method as Record<string, unknown>
    saved = { ...saved, name: method.name, config: method.config, revision: 2 }
    return route.fulfill({ json: { item: saved } })
  })
  await page.goto('/admin/payments')
  await page.getByRole('button', { name: '配置微信支付' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: '沙箱', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '保存更改', exact: true })).toBeDisabled()
  await dialog.getByLabel('AppID', { exact: true }).fill('wx1234567890abcdef')
  await dialog.getByLabel('商户号', { exact: true }).fill('1900000001')
  await dialog.getByLabel('支付结果通知地址', { exact: true }).fill('https://mina.example/api/payments/notify/wechat_pay')
  await dialog.getByLabel('商户 API 证书私钥', { exact: true }).fill('test-private-key'.padEnd(128, 'A'))
  await dialog.getByLabel('商户证书序列号', { exact: true }).fill('0123456789ABCDEF0123456789ABCDEF')
  await dialog.getByLabel('API v3 Key', { exact: true }).fill('0123456789abcdef0123456789abcdef')
  await dialog.getByLabel('微信支付公钥 / 平台证书', { exact: true }).fill('test-public-key'.padEnd(128, 'B'))
  await dialog.getByLabel('微信支付公钥 ID / 证书序列号', { exact: true }).fill('PUB_KEY_ID_3000000001')
  await expect(dialog.getByRole('button', { name: '保存更改', exact: true })).toBeEnabled()
  await page.screenshot({ path: 'temp/growth-ui/admin-wechat-dialog.png', fullPage: true })
  await dialog.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect(body).toMatchObject({ provider: 'wechat_pay', environment: 'production', config: { mchId: '1900000001' }, secret: { platformKeyId: 'PUB_KEY_ID_3000000001' } })
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await expect(dialog.getByLabel('API v3 Key', { exact: true })).toHaveValue('')
  await expect(dialog.getByLabel('商户 API 证书私钥', { exact: true })).toHaveValue('')
  await dialog.getByLabel('展示名称', { exact: true }).fill('微信扫码')
  await dialog.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect(dialog).toBeHidden()
  expect((body!.method as { secret: Record<string, string> }).secret).toEqual({ merchantPrivateKey: '', merchantCertificateSerialNumber: '', apiV3Key: '', platformPublicKey: '', platformKeyId: '' })
  await expect(page.getByText('微信扫码', { exact: true })).toBeVisible()
})

test('a saved trial tier still shows after a reload, even when the tier list arrives last', async ({ page }) => {
  await setup(page)
  const view = { config: { trial: { enabled: true, days: 3, tierId: 'tier_pro' }, requireMembership: false }, defaults: { trial: { enabled: true, days: 3, tierId: null }, requireMembership: false },
    source: 'database', revision: 2, updatedAt: iso(-HOUR), stats: { withoutMembership: 2406, onTrial: 37, trialEligible: 120 } }
  let puts = 0
  await page.route('**/api/admin/growth/access', route => {
    if (route.request().method() === 'PUT') puts++
    return route.fulfill({ json: view })
  })
  // The access view lands first; the tier list holds back, so the select starts without the saved option.
  await page.route('**/api/admin/growth/tiers', async route => {
    await new Promise(resolve => setTimeout(resolve, 600))
    return route.fulfill({ json: { items: tiers, enforcement: { enabled: true, revision: 1, updatedAt: iso(-DAY) }, defaultAccountCount: 2_406, platformStorageQuotaBytes: 1024 ** 3, storageOverageGraceDays: 30 } })
  })
  await page.goto('/admin/membership-access')
  const select = page.getByRole('combobox')
  await expect(select).toHaveText('专业版')
  await expect(page.getByText('新用户注册后可免费试用「专业版」3 天。', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: '保存' })).toBeDisabled()
  expect(puts).toBe(0)
})
