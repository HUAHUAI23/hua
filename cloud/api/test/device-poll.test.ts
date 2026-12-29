import { existsSync } from 'node:fs'
import { expect, it } from 'bun:test'
import { chromium } from 'playwright'
import { pkceS256 } from '../src/auth/crypto.ts'
import { PostgresAuthRepository } from '../src/auth/postgres-repository.ts'
import type { AuthRepository } from '../src/auth/repository.ts'
import { accountSchemas } from '../src/contracts/account.ts'
import { accounts, passwordCredentials, users } from '../src/db/schema.ts'
import { clientHeaders, device, verifier } from './auth-contract.ts'
import { createAuthApp, RouteRepository } from './auth-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const origin = 'https://cloud.example.test'
const userId = '019b0000-0000-7000-8000-000000000001'
const credentials = { username: 'test@example.com', password: 'correct-password' }

function setup(repository: AuthRepository = new RouteRepository()) {
  const now = new Date('2026-12-29T00:00:00Z')
  const { app, auth } = createAuthApp(repository, now)
  const tick = (ms = 5000) => now.setTime(now.getTime() + ms)
  const post = (path: string, body: object, id = device.device_id) => app.request(path, {
    method: 'POST', headers: { ...clientHeaders, 'X-Hua-Device-Id': id, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const form = (path: string, fields: Record<string, string>, cookie = '') => app.request('/auth/' + path, {
    method: 'POST', headers: { Origin: origin, Cookie: cookie, 'Accept-Language': 'zh' }, body: new URLSearchParams(fields),
  })
  const request = (id?: string) => post('/v1/auth/device', { pkce_challenge: pkceS256(verifier), flow: 'poll' }, id)
  async function start() {
    const result = await request()
    expect(result.status).toBe(201)
    const info = accountSchemas.CreateDeviceAuthorizationResponse.parse(await result.json())
    expect(info).toMatchObject({ interval: 5, verify_url: origin + '/auth/device', expires_in: 600 })
    const { user_code, device_code } = info
    const poll = (overrides = {}) => post('/v1/auth/device/token', {
      device_code, pkce_verifier: verifier, device_info: device, ...overrides,
    })
    const entered = await form('device', { user_code: user_code.toLowerCase().replace('-', '') })
    expect(entered.status).toBe(200)
    const binding = entered.headers.get('set-cookie')!.split(';')[0]!
    expect(binding).toStartWith('hua_poll=')
    const fields = { user_code, ...credentials }
    expect((await form('login', fields)).status).toBe(410)
    const login = await form('login', fields, binding)
    expect(login.status).toBe(200)
    const html = await login.text()
    expect(login.headers.get('Content-Security-Policy')).toMatch(/; script-src 'sha256-[\w+/=]+'$/)
    expect(html).toContain('<dt>设备：</dt><dd>hua 网页版 · Linux · 000003</dd>')
    expect(html).toContain('北京时间')
    expect(html).toContain(now.toISOString().slice(0, 10))
    expect(html).toContain('可使用你的会员和额度')
    expect(html).not.toContain(device_code)
    const consent = /name="consent" value="([a-f0-9]+)"/.exec(html)![1]!
    const cookie = binding + '; ' + login.headers.get('set-cookie')!.split(';')[0]
    const decide = (action = 'authorize', proof = consent) => form(action, { user_code, consent: proof }, cookie)
    return { info, decide, poll, cookie }
  }
  return { start, auth, tick, post, form, app, request }
}

it.skipIf(!existsSync(chromium.executablePath()))('shows the local request time and elapsed minutes for a returning browser on a narrow screen', async () => {
  const repository = new RouteRepository()
  const account = 'Long'.repeat(18) + '<script>bad()</script>'
  repository.profiles.get(userId)!.displayName = account
  const { start, request, app, tick } = setup(repository)
  const { cookie } = await start()
  const { user_code } = accountSchemas.CreateDeviceAuthorizationResponse.parse(await (await request()).json())
  tick(65_000)
  const response = await app.request('/auth/device', {
    method: 'POST', headers: { Origin: origin, Cookie: cookie, 'Accept-Language': 'en-US' },
    body: new URLSearchParams({ user_code }),
  })
  expect(response.status).toBe(200)
  const policy = response.headers.get('Content-Security-Policy')!
  expect(policy).toMatch(/; script-src 'sha256-[\w+/=]+'$/)
  const html = await response.text()
  expect(html).toContain('Beijing time')
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ timezoneId: 'America/Los_Angeles', viewport: { width: 320, height: 640 } })
    await page.route(origin + '/auth/device', route => route.fulfill({
      contentType: 'text/html', headers: { 'Content-Security-Policy': policy }, body: html,
    }))
    await page.goto(origin + '/auth/device')
    expect(await page.locator('dt').allTextContents()).toEqual(['Cloud account:', 'Device:', 'Requested:'])
    expect(await page.locator('dd').allTextContents()).toEqual([
      account, 'hua Web · Linux · 000003', expect.stringMatching(/Dec 28, 2026.*04:00:00 PM PST · 1 minute ago/),
    ])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  } finally {
    await browser.close()
  }
}, 15000)

it('isolates browser proof, PKCE, desktop callbacks and single-use polling credentials', async () => {
  const { start, tick, app, form, post } = setup()
  const { info, decide, poll, cookie } = await start()
  const { user_code, device_code } = info
  expect((await app.request('/auth/authorize?user_code=' + user_code, { headers: { Cookie: cookie } })).status).toBe(410)
  expect((await form('authorize', { user_code }, cookie)).status).toBe(403)
  expect((await decide('authorize', '0'.repeat(64))).status).toBe(403)
  expect((await poll()).status).toBe(202)
  const limited = await poll()
  expect(limited.status).toBe(429)
  expect(limited.headers.get('Retry-After')).toBe('5')
  const confirmation = await decide()
  expect(confirmation.status).toBe(200)
  expect(confirmation.headers.has('location')).toBe(false)
  expect(await confirmation.text()).not.toContain(device_code)
  expect((await decide()).status).toBe(410)
  expect((await post('/v1/auth/token', { code: device_code, pkce_verifier: verifier, device_info: device })).status).toBe(401)
  tick()
  expect((await poll({ pkce_verifier: 'x'.repeat(43) })).status).toBe(401)
  tick()
  expect((await poll({ device_info: { ...device, platform: 'windows' } })).status).toBe(401)
  tick()
  const tokens = accountSchemas.TokenSet.parse(await (await poll()).json())
  expect(tokens.refresh_token.length).toBeGreaterThan(32)
  tick()
  expect((await poll()).status).toBe(410)
})

it('declines or expires an attempt without granting a session, including after late confirmation', async () => {
  const { start, tick } = setup()
  const denied = await start()
  expect((await denied.decide('deny')).status).toBe(200)
  expect((await denied.poll()).status).toBe(403)
  expect((await denied.decide()).status).toBe(410)
  const expired = await start()
  const late = await start()
  tick(599_999)
  expect((await late.decide()).status).toBe(200)
  tick(1)
  expect((await expired.decide()).status).toBe(410)
  expect((await expired.poll()).status).toBe(410)
  expect((await late.poll()).status).toBe(410)
})

it('limits requests per device and IP, counting only failed short code entries', async () => {
  const { form, request, tick } = setup()
  const code = accountSchemas.CreateDeviceAuthorizationResponse.parse(await (await request()).json()).user_code
  for (let i = 0; i < 20; i++) {
    expect((await form('device', { user_code: 'bad' })).status).toBe(410)
    if (i === 18) expect((await form('device', { user_code: code })).status).toBe(200)
  }
  expect((await form('device', { user_code: code })).status).toBe(429)
  await request()
  await request()
  expect((await request()).status).toBe(429)
  for (let i = 0; i < 7; i++) expect((await request(device.device_id.slice(0, -2) + (10 + i))).status).toBe(201)
  expect((await request(device.device_id.slice(0, -2) + '99')).status).toBe(429)
  tick(600_000)
  expect((await form('device', { user_code: code })).status).toBe(410)
})

async function exchangeAndRevoke(repository: AuthRepository) {
  const { start, auth, tick } = setup(repository)
  const current = await start()
  await current.decide()
  const input = {
    deviceCode: current.info.device_code, verifier, device,
    client: { deviceId: device.device_id, platform: device.platform, clientVersion: device.client_version },
  }
  const settled = await Promise.allSettled([auth.pollDevice(input), auth.pollDevice(input)])
  const winners = settled.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : [])
  expect(winners).toHaveLength(1)
  const tokens = winners[0]!
  const profile = await auth.currentAccount(tokens.access_token, device.device_id)
  tick()
  const approved = await start()
  await approved.decide()
  await auth.revokeDevice(profile, device.device_id)
  expect((await approved.poll()).status).toBe(410)
  await expect(auth.currentAccount(tokens.access_token, device.device_id)).rejects.toMatchObject({ status: 401 })
  await expect(auth.rotateRefreshToken(tokens.refresh_token, input.client)).rejects.toMatchObject({ status: 401 })
}

it('consumes once and revokes issued and unredeemed authorizations', () => exchangeAndRevoke(new RouteRepository()))

it.skipIf(!hasPostgres)('serializes PostgreSQL exchanges and revocation', () => withDatabase(async db => {
  await upgrade(db)
  await db.insert(users).values({ id: userId, displayName: 'Web', email: credentials.username })
  await db.insert(accounts).values({ id: '019b0000-0000-7000-8000-000000000002', ownerUserId: userId })
  await db.insert(passwordCredentials).values({ userId, passwordHash: 'test-password-hash' })
  await exchangeAndRevoke(new PostgresAuthRepository(db))
}))
