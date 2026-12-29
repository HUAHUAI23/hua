import assert from 'node:assert/strict'
import { describe, expect, it } from 'bun:test'
import type { DeviceInfo } from '../src/auth/contracts.ts'
import { pkceS256 } from '../src/auth/crypto.ts'
import type { Hono } from 'hono'
import { accountSchemas } from '../src/contracts/account.ts'

export const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
const userId = '019b0000-0000-7000-8000-000000000001'
const accountId = '019b0000-0000-7000-8000-000000000002'
const deviceId = '019b0000-0000-7000-8000-000000000003'
export const device: DeviceInfo = {
  device_id: deviceId,
  platform: 'linux',
  arch: 'x64',
  client_version: '0.2.3-alpha.4',
  name: 'Hua test desktop',
}
export const laptop: DeviceInfo = { ...device, device_id: '019b0000-0000-7000-8000-000000000004', name: 'Laptop' }
export const clientHeaders = {
  'X-Hua-Device-Id': deviceId,
  'X-Client-Platform': 'linux',
  'X-Client-Version': device.client_version,
}

export function authContract(name: string, setup: () => Pick<Hono, 'request'>) {
  describe(name, () => {
    it('runs the browser consent flow, callback exchange, account read, and refresh rotation', async () => {
      const app = setup()
      const tokens = await signIn(app)
      const meResponse = await app.request('/v1/me', {
        headers: { ...clientHeaders, Authorization: `Bearer ${tokens.access_token}` },
      })
      expect(meResponse.status).toBe(200)
      expect(accountSchemas.CurrentAccount.parse(await meResponse.json())).toEqual({
        user: { id: userId, display_name: 'Hua Test', avatar_url: null },
        account: { id: accountId },
        membership: { tier: 'free' },
      })

      const refreshResponse = await app.request('/v1/auth/refresh', {
        method: 'POST',
        headers: { ...clientHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: tokens.refresh_token }),
      })
      expect(refreshResponse.status).toBe(200)
      const rotatedTokens = accountSchemas.TokenSet.parse(await refreshResponse.json())
      expect(rotatedTokens.refresh_token).not.toBe(tokens.refresh_token)
      const oldRefresh = await app.request('/v1/auth/refresh', {
        method: 'POST',
        headers: { ...clientHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: tokens.refresh_token }),
      })
      expect(oldRefresh.status).toBe(401)
      expect(accountSchemas.ApiError.parse(await oldRefresh.json()).code).toBe('HUA_AUTH_REFRESH_INVALID')

      const logoutResponse = await app.request('/v1/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: rotatedTokens.refresh_token }),
      })
      expect(logoutResponse.status).toBe(204)
      expect(await logoutResponse.text()).toBe('')
      const repeatedLogout = await app.request('/v1/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: rotatedTokens.refresh_token }),
      })
      expect(repeatedLogout.status).toBe(204)
      const refreshAfterLogout = await app.request('/v1/auth/refresh', {
        method: 'POST',
        headers: { ...clientHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: rotatedTokens.refresh_token }),
      })
      expect(refreshAfterLogout.status).toBe(401)
      const unknownLogout = await app.request('/v1/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: 'a-token-that-does-not-exist-and-is-long-enough' }),
      })
      expect(unknownLogout.status).toBe(204)
      const malformedLogout = await app.request('/v1/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: 'short' }),
      })
      expect(malformedLogout.status).toBe(400)

      const afterLogout = await app.request('/v1/me', {
        headers: { ...clientHeaders, Authorization: `Bearer ${rotatedTokens.access_token}` },
      })
      expect(afterLogout.status).toBe(401)
    })

    it('pages devices and revokes only the chosen binding', () => deviceContract(setup()))

    it('rejects unrecognized request fields and malformed device ids', async () => {
      const app = setup()
      const response = await app.request('/v1/auth/device', {
        method: 'POST',
        headers: { ...clientHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ pkce_challenge: pkceS256(verifier), extra: true }),
      })
      expect(response.status).toBe(400)
      const body = accountSchemas.ApiError.parse(await response.json())
      expect(body.code).toBe('HUA_AUTH_BAD_REQUEST')

      const malformed = await app.request('/v1/auth/device', {
        method: 'POST',
        headers: { ...clientHeaders, 'X-Hua-Device-Id': 'not-a-uuid', 'Content-Type': 'application/json' },
        body: JSON.stringify({ pkce_challenge: pkceS256(verifier) }),
      })
      expect(malformed.status).toBe(400)
    })

    it('requires same-origin consent POSTs and a bearer token for account reads', async () => {
      const app = setup()
      const invalidOrigin = await app.request('/auth/login', {
        method: 'POST',
        headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(),
      })
      expect(invalidOrigin.status).toBe(403)

      const me = await app.request('/v1/me', { headers: clientHeaders })
      expect(me.status).toBe(401)
      expect(me.headers.get('Referrer-Policy')).toBe('no-referrer')
    })
  })
}

export async function startBrowserLogin(app: Pick<Hono, 'request'>) {
  const attempt = await app.request('/v1/auth/device', {
    method: 'POST', headers: { ...clientHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ pkce_challenge: pkceS256(verifier) }),
  })
  const { user_code } = accountSchemas.CreateDeviceAuthorizationResponse.parse(await attempt.json())
  const post = (path: string, fields: Record<string, string>, Origin = 'https://cloud.example.test') => app.request(path, {
    method: 'POST', headers: { Origin, 'Accept-Language': 'zh-CN' }, body: new URLSearchParams({ user_code, ...fields }),
  })
  const page = () => app.request('/auth/authorize?user_code=' + user_code)
  return { user_code, post, page }
}

export async function declineDevice(app: Pick<Hono, 'request'>) {
  const { user_code, post, page } = await startBrowserLogin(app)
  const path = '/auth/deny'
  expect((await post(path, {}, 'https://other.example.test')).status).toBe(403)
  expect((await post(path, {})).status).toBe(401)
  const login = await post('/auth/login', { username: 'test@example.com', password: 'correct-password' })
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  assert(cookie)
  const headers = { Cookie: cookie, Origin: 'https://cloud.example.test', 'Accept-Language': 'zh-CN' }
  const confirm = await app.request('/auth/authorize?user_code=' + user_code, { headers })
  expect(await confirm.text()).toContain('formaction="/auth/deny">拒绝授权')
  const submit = (url: string) => app.request(url, { method: 'POST', headers, body: new URLSearchParams({ user_code }) })
  const denied = await submit(path)
  expect(denied.status).toBe(200)
  expect(denied.headers.has('location')).toBe(false)
  expect(denied.headers.get('Content-Security-Policy')).not.toContain('hua:')
  const html = await denied.text()
  expect(html).toContain('请返回 hua 桌面端')
  expect(html).not.toContain('hua://')
  expect((await submit(path)).status).toBe(410)
  expect((await submit('/auth/authorize')).status).toBe(410)
  expect((await page()).status).toBe(410)
}

export async function signIn(app: Pick<Hono, 'request'>, target = device, username = 'test@example.com') {
  const headers = { ...clientHeaders, 'X-Hua-Device-Id': target.device_id, 'Content-Type': 'application/json' }
  const deviceResponse = await app.request('/v1/auth/device', {
    method: 'POST',
    headers,
    body: JSON.stringify({ pkce_challenge: pkceS256(verifier) }),
  })
  expect(deviceResponse.status).toBe(201)
  const authorization = accountSchemas.CreateDeviceAuthorizationResponse.parse(await deviceResponse.json())
  expect(authorization).toMatchObject({ verify_url: 'https://cloud.example.test/auth/authorize', expires_in: 600 })

  const loginPage = await app.request(`/auth/authorize?user_code=${authorization.user_code}`)
  expect(loginPage.status).toBe(200)
  expect(loginPage.headers.get('Referrer-Policy')).toBe('same-origin')
  expect(loginPage.headers.get('Cache-Control')).toBe('no-store')
  expect(loginPage.headers.get('Content-Security-Policy')).not.toContain('hua:')
  expect(await loginPage.text()).toContain('Sign in to your hua account')

  const loginResponse = await app.request('/auth/login', {
    method: 'POST',
    headers: {
      Origin: 'https://cloud.example.test',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ username, password: 'correct-password', user_code: authorization.user_code }),
  })
  return confirmAndExchange(app, authorization.user_code, loginResponse, target)
}

/** Both browser login methods must require a separate confirmation before a single PKCE exchange. */
export async function confirmAndExchange(app: Pick<Hono, 'request'>, userCode: string, loginResponse: Response, target = device) {
  const headers = { ...clientHeaders, 'X-Hua-Device-Id': target.device_id, 'Content-Type': 'application/json' }
  expect(loginResponse.status).toBe(303)
  expect(loginResponse.headers.get('location')).toBe(`/auth/authorize?user_code=${userCode}`)
  const cookieHeader = loginResponse.headers.get('set-cookie')
  if (!cookieHeader) throw new Error('Expected browser login session cookie')
  expect(cookieHeader).toContain('HttpOnly')
  expect(cookieHeader).toContain('SameSite=Lax')
  expect(cookieHeader).toContain('Secure')
  const cookie = cookieHeader.split(';', 1)[0]
  if (!cookie) throw new Error('Expected browser login session cookie value')

  const consentPage = await app.request(`/auth/authorize?user_code=${userCode}`, { headers: { Cookie: cookie } })
  expect(consentPage.headers.get('Referrer-Policy')).toBe('same-origin')
  expect(consentPage.headers.get('Content-Security-Policy')).toContain("form-action 'self' hua:")
  const consent = await consentPage.text()
  expect(consent).toContain('Authorize this device?')
  expect(consent).toContain(`name="user_code" value="${userCode}"`)
  expect(consent).not.toContain('hua://')
  const consentResponse = await app.request('/auth/authorize', {
    method: 'POST',
    headers: {
      Origin: 'https://cloud.example.test',
      Cookie: cookie,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ user_code: userCode }),
  })
  expect(consentResponse.status).toBe(303)
  const callback = new URL(consentResponse.headers.get('location') ?? '')
  expect(callback.protocol).toBe('hua:')
  expect(callback.hostname).toBe('auth')
  const code = callback.searchParams.get('code')
  if (!code) throw new Error('Expected callback code')

  const exchange = () => app.request('/v1/auth/token', {
    method: 'POST',
    headers,
    body: JSON.stringify({ code, pkce_verifier: verifier, device_info: target }),
  })
  const tokenResponse = await exchange()
  expect(tokenResponse.status).toBe(200)
  expect((await exchange()).status).toBe(401)
  return accountSchemas.TokenSet.parse(await tokenResponse.json())
}

export async function deviceContract(app: Pick<Hono, 'request'>) {
  const first = await signIn(app)
  const second = await signIn(app, laptop)
  const headers = { ...clientHeaders, Authorization: 'Bearer ' + first.access_token }
  const laptopHeaders = { ...clientHeaders, 'X-Hua-Device-Id': laptop.device_id }
  const list = async (query = '') => {
    const response = await app.request('/v1/devices' + query, { headers })
    expect(response.status).toBe(200)
    return accountSchemas.Devices.parse(await response.json())
  }
  const revoke = (id: string) => app.request('/v1/devices/' + id + '/revoke', { method: 'POST', headers })
  const page = await list('?limit=1')
  expect(page.items).toMatchObject([device])
  if (!page.next_cursor) throw new Error('Expected a second page')
  const next = await list('?cursor=' + encodeURIComponent(page.next_cursor))
  expect(next.items).toMatchObject([laptop])
  expect(next.next_cursor).toBeNull()
  for (const query of ['?limit=0', '?cursor=invalid', '?account_id=other']) {
    expect((await app.request('/v1/devices' + query, { headers })).status).toBe(400)
  }
  expect((await revoke('invalid')).status).toBe(400)
  expect((await revoke('019b0000-0000-7000-8000-000000000005')).status).toBe(404)
  const path = '/v1/devices/' + laptop.device_id + '/revoke'
  for (const url of ['/v1/me', '/v1/devices', path]) {
    const method = url === path ? 'POST' : 'GET'
    expect((await app.request(url, { method, headers: clientHeaders })).status).toBe(401)
    const mismatched = { ...laptopHeaders, Authorization: headers.Authorization }
    expect((await app.request(url, { method, headers: mismatched })).status).toBe(401)
  }
  const me = () => app.request('/v1/me', { headers: { ...laptopHeaders, Authorization: 'Bearer ' + second.access_token } })
  expect((await me()).status).toBe(200)
  expect((await revoke(laptop.device_id)).status).toBe(204)
  expect((await revoke(laptop.device_id)).status).toBe(204)
  expect((await me()).status).toBe(401)
  const refresh = await app.request('/v1/auth/refresh', {
    method: 'POST',
    headers: { ...laptopHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: second.refresh_token }),
  })
  expect(refresh.status).toBe(401)
  expect((await list()).items).toMatchObject([device])
  await signIn(app, laptop)
  expect((await me()).status).toBe(401)
  expect((await list()).items).toMatchObject([device, laptop])
}
