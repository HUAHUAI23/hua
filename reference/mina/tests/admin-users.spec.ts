import { execFileSync } from 'node:child_process'

import { expect, test } from '@playwright/test'
import type { APIRequestContext, APIResponse, Page } from '@playwright/test'

declare const process: {
  env: Record<string, string | undefined>
}


interface AuthResponse {
  session: { expiresAt: string; id: string; token: string; userId: string }
  user: { createdAt: string; email: string; id: string; role: string; updatedAt: string; username?: string }
}

const apiBaseUrl = process.env.MINA_E2E_API_BASE_URL ?? 'http://127.0.0.1:3001'
const authStorageKey = 'mina.auth.session'
const password = 'correct horse battery staple'

const expectApiOk = async (response: APIResponse, label: string) => {
  if (response.ok()) {
    return
  }
  const body = await response.text()
  expect(response.ok(), `${label} failed: ${response.status()} ${response.statusText()}\n${body.slice(0, 1_000)}`)
    .toBe(true)
}

const register = async (request: APIRequestContext, prefix: string): Promise<AuthResponse> => {
  const suffix = `${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8).replace(/-/g, '')}`
  const username = `${prefix}_${suffix}`
  const response = await request.post(`${apiBaseUrl}/api/auth/register`, {
    data: { email: `${username}@example.com`, password, username },
  })
  await expectApiOk(response, `register ${prefix}`)
  return response.json() as Promise<AuthResponse>
}

const login = async (request: APIRequestContext, identifier: string): Promise<AuthResponse> => {
  const response = await request.post(`${apiBaseUrl}/api/auth/login`, { data: { identifier, password } })
  await expectApiOk(response, `login ${identifier}`)
  return response.json() as Promise<AuthResponse>
}

/**
 * The first administrator of a deployment cannot be promoted through the admin
 * API — there is nobody to authorize it — so the seat is granted directly and
 * every later promotion goes through the UI under test. The write runs inside
 * the API workspace because that is where the database driver resolves.
 */
const grantAdminDirectly = (userId: string): void => {
  execFileSync(
    'bun',
    [
      '-e',
      `import postgres from 'postgres'
       import { normalizePostgresUrl } from './src/db/database-url'
       const sql = postgres(normalizePostgresUrl(process.env.MINA_E2E_DATABASE_URL), { max: 1, prepare: false, onnotice: () => {} })
       await sql\`update users set role = 'admin' where id = \${process.env.MINA_E2E_PROMOTE_USER_ID}\`
       await sql.end()`,
    ],
    {
      cwd: 'apps/api',
      env: { ...process.env, MINA_E2E_PROMOTE_USER_ID: userId },
      stdio: 'pipe',
    },
  )
}

const installAuthSession = async (page: Page, auth: AuthResponse) => {
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, JSON.stringify(value)),
    [authStorageKey, auth],
  )
}

const openAdminUsers = async (page: Page) => {
  await page.goto('/admin/users')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.locator('table tbody tr').first()).toBeVisible()
}

const rowFor = (page: Page, username: string) =>
  page.locator('table tbody tr').filter({ hasText: `@${username}` })

const openRowMenu = async (page: Page, username: string) => {
  await rowFor(page, username).getByRole('button', { name: /user actions|用户操作/i }).click()
}

test.describe('admin user management', () => {
  test('an administrator searches, inspects and moderates a user', async ({ page, request }) => {
    const target = await register(request, 'e2e_target')
    const adminAuth = await register(request, 'e2e_admin')
    grantAdminDirectly(adminAuth.user.id)
    const adminSession = await login(request, adminAuth.user.username!)

    await installAuthSession(page, adminSession)
    await openAdminUsers(page)

    // Search narrows the table to the one account.
    await page.getByPlaceholder(/username|用户名/i).fill(target.user.username!)
    await expect(rowFor(page, target.user.username!)).toBeVisible()
    await expect(page.locator('table tbody tr')).toHaveCount(1)

    // The name button opens a detail sheet carrying the login IP history.
    await rowFor(page, target.user.username!)
      .getByRole('button', { name: /open details|查看详情/i })
      .click()
    const sheet = page.getByRole('dialog')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByText(target.user.email).first()).toBeVisible()
    await expect(sheet.getByText(target.user.id).first()).toBeVisible()
    await expect(sheet.getByText(/addresses seen|登录 IP/i)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()

    // Credit is adjusted through the row menu and lands on the row.
    await openRowMenu(page, target.user.username!)
    await page.getByRole('menuitem').filter({ hasText: /adjust credit|调整余额/i }).click()
    const creditDialog = page.getByRole('dialog')
    await expect(creditDialog).toBeVisible()
    await creditDialog.getByRole('textbox').first().fill('750')
    await creditDialog.locator('textarea').fill('e2e goodwill credit')
    await creditDialog.getByRole('button', { name: /apply adjustment|确认调整/i }).click()
    await expect(creditDialog).toBeHidden()
    await expect(rowFor(page, target.user.username!)).toContainText('750')

    await page.screenshot({ fullPage: true, path: 'test-results/admin-users.png' })
  })

  test('a non-administrator cannot reach the admin page or its API', async ({ page, request }) => {
    const plain = await register(request, 'e2e_plain')

    const denied = await request.get(`${apiBaseUrl}/api/admin/users`, {
      headers: { Authorization: `Bearer ${plain.session.token}` },
    })
    expect(denied.status()).toBe(403)

    await installAuthSession(page, plain)
    await page.goto('/admin/users')
    // The panel refuses rather than rendering an empty table.
    await expect(page.locator('table')).toHaveCount(0)
    await expect(page.getByText(/administrator privileges|需要管理员权限/i)).toBeVisible()

    // And the rail never offers the entry.
    await page.goto('/projects')
    await expect(page.getByRole('link', { name: /^(Admin|管理后台)$/ })).toHaveCount(0)
  })

  test('pages through more users than fit on one page', async ({ page, request }) => {
    // The table shows 20 rows a page, so a second page needs 21 accounts to
    // exist — the admin created below is the 21st.
    const marker = `pg${Date.now().toString(36)}`
    for (let index = 0; index < 20; index += 1) {
      await register(request, `e2e_${marker}_${index}`)
    }
    const adminAuth = await register(request, `e2e_${marker}_admin`)
    grantAdminDirectly(adminAuth.user.id)
    const adminSession = await login(request, adminAuth.user.username!)

    await installAuthSession(page, adminSession)
    await openAdminUsers(page)
    await page.getByPlaceholder(/username|用户名/i).fill(marker)
    await expect(page.locator('table tbody tr')).toHaveCount(20)

    const firstPageNames = await page.locator('table tbody tr').allInnerTexts()
    await expect(page.getByText(/page 1 of 2|第 1 \/ 2 页/i)).toBeVisible()

    await page.getByRole('button', { name: /^(Next|下一页)$/ }).click()
    await expect(page.getByText(/page 2 of 2|第 2 \/ 2 页/i)).toBeVisible()
    await expect(page.locator('table tbody tr')).toHaveCount(1)
    const secondPageNames = await page.locator('table tbody tr').allInnerTexts()
    expect(secondPageNames[0]).not.toEqual(firstPageNames[0])

    // The last page is the last page.
    await expect(page.getByRole('button', { name: /^(Next|下一页)$/ })).toBeDisabled()

    await page.getByRole('button', { name: /^(Previous|上一页)$/ }).click()
    await expect(page.getByText(/page 1 of 2|第 1 \/ 2 页/i)).toBeVisible()
    await expect(page.locator('table tbody tr')).toHaveCount(20)
  })

  test('blocking a user ends their session immediately', async ({ page, request }) => {
    const target = await register(request, 'e2e_blocked')
    const adminAuth = await register(request, 'e2e_blocker')
    grantAdminDirectly(adminAuth.user.id)
    const adminSession = await login(request, adminAuth.user.username!)

    // The target's session works before the block.
    const before = await request.get(`${apiBaseUrl}/api/account/me`, {
      headers: { Authorization: `Bearer ${target.session.token}` },
    })
    expect(before.status()).toBe(200)

    await installAuthSession(page, adminSession)
    await openAdminUsers(page)
    await page.getByPlaceholder(/username|用户名/i).fill(target.user.username!)
    await expect(rowFor(page, target.user.username!)).toBeVisible()

    await openRowMenu(page, target.user.username!)
    await page.getByRole('menuitem').filter({ hasText: /set access|设置访问状态/i }).click()
    const statusDialog = page.getByRole('dialog')
    await expect(statusDialog).toBeVisible()
    await statusDialog.getByRole('combobox').click()
    await page.getByRole('option').filter({ hasText: /blocked|禁用/i }).click()
    await statusDialog.locator('textarea').fill('e2e abuse')
    await statusDialog.getByRole('button', { name: /save access|保存访问状态/i }).click()
    await expect(statusDialog).toBeHidden()

    await expect(rowFor(page, target.user.username!)).toContainText(/blocked|禁用/i)

    // The block is real: the token the user already held stops working.
    const after = await request.get(`${apiBaseUrl}/api/account/me`, {
      headers: { Authorization: `Bearer ${target.session.token}` },
    })
    expect(after.status()).toBe(401)

    const relogin = await request.post(`${apiBaseUrl}/api/auth/login`, {
      data: { identifier: target.user.username!, password },
    })
    expect(relogin.status()).toBe(403)
  })
})
