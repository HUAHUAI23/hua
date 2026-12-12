import { test, expect } from '@playwright/test'

const now = '2026-10-09T01:00:00.000Z'
const admin = { id: 'admin-user', username: 'mina_admin', displayName: 'Mina Studio', email: 'admin@example.test', createdAt: now, updatedAt: now, role: 'admin' }
const summary = { accountCreditBalance: 1000, accountRiskStatus: 'normal', accountStatus: 'active', riskStatus: 'normal', sessionCount: 1, status: 'active', aiProcessVisible: false }

test('an administrator lets one user see AI work details from the user detail sheet', async ({ page }) => {
  const auth = { session: { id: 'session', userId: admin.id, token: 's'.repeat(40), expiresAt: '2099-01-01T00:00:00.000Z' }, user: admin }
  await page.addInitScript(value => { localStorage.setItem('mina.locale', 'zh-Hans'); localStorage.setItem('mina.auth.session', JSON.stringify(value)) }, auth)
  let author = { ...admin, ...summary, id: 'author', username: 'writer_a', displayName: '编剧小林', email: 'writer@example.test', role: 'user', accountId: 'author-account' }
  const items = () => [{ ...admin, ...summary, accountId: 'admin-account' }, author]
  const patches: unknown[] = []
  let moguCode = ''
  const moguChanges: unknown[] = []
  await page.route(url => url.pathname.startsWith('/api/'), route => route.fulfill({ json: {} }))
  await page.route('**/api/auth/session', route => route.fulfill({ json: auth }))
  await page.route('**/api/account/me', route => route.fulfill({ json: { user: admin } }))
  await page.route(url => url.pathname === '/api/admin/users', route => {
    const filter = new URL(route.request().url()).searchParams.get('aiProcess')
    const result = items().filter(item => !filter || (item.role === 'admin' || item.aiProcessVisible) === (filter === 'allowed'))
    return route.fulfill({ json: { items: result, limit: 20, offset: 0, totalCount: result.length } })
  })
  await page.route(url => /^\/api\/admin\/users\/[^/]+$/.test(url.pathname), route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)
    return route.fulfill({ json: { item: { user: items().find(item => item.id === id), authEvents: [], ipUsage: [], sessions: [] } } })
  })
  await page.route('**/api/admin/users/author/ai-process', route => {
    const body = route.request().postDataJSON() as { visible: boolean }
    patches.push(body)
    author = { ...author, aiProcessVisible: body.visible }
    return route.fulfill({ json: { item: author } })
  })
  await page.route('**/api/admin/ai-upstreams/mogu/users/*', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as { inviteCode: string }
      moguChanges.push(body)
      moguCode = body.inviteCode
    }
    return route.fulfill({ json: { inviteCode: moguCode } })
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/admin/users')

  await page.getByRole('row').filter({ hasText: '编剧小林' }).getByRole('button', { name: /查看详情/ }).click()
  const sheet = page.getByRole('dialog')
  const toggle = sheet.getByRole('switch', { name: '允许查看系统默认提示词工作细节' })
  const mogu = sheet.getByRole('textbox', { name: '蘑菇云邀请码' })
  await expect(mogu).toHaveValue('')
  await mogu.fill('BEE877GXFNW8')
  await sheet.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect(sheet.getByRole('button', { name: '保存更改', exact: true })).toBeDisabled()
  await expect(mogu).toHaveValue('BEE877GXFNW8')
  await expect.poll(() => moguChanges).toEqual([{ inviteCode: 'BEE877GXFNW8' }])
  await mogu.fill('')
  await sheet.getByRole('button', { name: '保存更改', exact: true }).click()
  await expect(sheet.getByRole('button', { name: '保存更改', exact: true })).toBeDisabled()
  // The button settles before the request lands; wait for the request itself.
  await expect.poll(() => moguChanges).toEqual([{ inviteCode: 'BEE877GXFNW8' }, { inviteCode: '' }])

  // Off by default for an ordinary user.
  await expect(toggle).toHaveAttribute('data-state', 'unchecked')
  await expect(sheet.getByText('默认关闭；最终回复和 token 用量始终可见。', { exact: false })).toBeVisible()
  await toggle.click()
  await expect(toggle).toHaveAttribute('data-state', 'checked')
  await expect(sheet.getByText('可看 AI 细节')).toBeVisible()
  await expect.poll(() => patches).toEqual([{ visible: true }])
  await sheet.getByRole('heading', { name: 'AI 工作细节' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: 'temp/ai-call-resilience/admin-user-ai-process.png' })
  await toggle.click()
  await expect(toggle).toHaveAttribute('data-state', 'unchecked')
  await expect.poll(() => patches).toEqual([{ visible: true }, { visible: false }])

  // Administrators always see the details: their switch stays on and cannot be turned off.
  await page.keyboard.press('Escape')
  await page.getByRole('row').filter({ hasText: 'Mina Studio' }).getByRole('button', { name: /查看详情/ }).click()
  const adminToggle = page.getByRole('dialog').getByRole('switch', { name: '允许查看系统默认提示词工作细节' })
  await expect(adminToggle).toHaveAttribute('data-state', 'checked')
  await expect(adminToggle).toBeDisabled()
  await expect(page.getByRole('dialog').getByText('管理员始终可以查看 AI 工作细节。')).toBeVisible()
  await page.keyboard.press('Escape')
  const filter = page.getByRole('combobox', { name: '系统提示词工作细节' })
  await filter.click()
  await page.getByRole('option', { name: '允许查看', exact: true }).click()
  await expect(page.getByRole('row').filter({ hasText: '编剧小林' })).toHaveCount(0)
  await expect(page.getByRole('row').filter({ hasText: 'Mina Studio' })).toHaveCount(1)
  await filter.click()
  await page.getByRole('option', { name: '不允许查看', exact: true }).click()
  await expect(page.getByRole('row').filter({ hasText: '编剧小林' })).toHaveCount(1)
  await expect(page.getByRole('row').filter({ hasText: 'Mina Studio' })).toHaveCount(0)
  await page.screenshot({ path: 'temp/free-chat/admin-system-prompt-permission-filter.png' })
})
