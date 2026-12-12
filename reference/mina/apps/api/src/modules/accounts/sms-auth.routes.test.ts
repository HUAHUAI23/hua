import { describe, expect, test } from 'bun:test'
import type { AuthResponse, SendSmsCodeResponse } from '@mina/contracts/modules/accounts'
import { createTestApp } from '../../test/app'
import { createSmsScenario } from '../../test/scenarios/sms-scenario'

const phone = '+8613800138000'
const password = 'correct horse battery staple'
const post = (app: ReturnType<typeof createTestApp>, path: string, body: unknown, token?: string) => app.request(`/api/auth/${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
})
const setup = (authConfig = {}) => {
  const sms = createSmsScenario()
  const app = createTestApp({ smsService: sms.service, smsRepository: sms.repository,
    authConfig: { smsLoginEnabled: true, smsRegistrationEnabled: true, ...authConfig } })
  const code = async (purpose: 'login' | 'register') => {
    const response = await post(app, 'sms/code', { phone, purpose })
    expect(response.status).toBe(200)
    const payload = await response.json() as SendSmsCodeResponse
    return { phone, challengeId: payload.challengeId, code: sms.sent.at(-1)!.code }
  }
  return { app, sms, code }
}

describe('SMS auth routes and configurable methods', () => {
  test('phone accounts set a password with an owner-bound setup code, then change it using the old password', async () => {
    const { app, sms, code } = setup({ passwordRegistrationEnabled: false })
    const auth = await (await post(app, 'sms/register', await code('register'))).json() as AuthResponse
    const token = auth.session.token
    expect((await post(app, 'password/code', {})).status).toBe(401)
    sms.advance(60)
    const loginCode = await code('login')
    expect((await post(app, 'password/setup', { ...loginCode, newPassword: password }, token)).status).toBe(401)
    sms.advance(60)
    const sent = await post(app, 'password/code', { phone: '+8613900000000' }, token)
    expect(sent.status).toBe(200)
    expect(sms.sent.at(-1)?.phone).toBe(phone)
    const input = { challengeId: (await sent.json() as SendSmsCodeResponse).challengeId, code: sms.sent.at(-1)!.code, newPassword: password }
    expect((await post(app, 'password/setup', { ...input, code: input.code === '000000' ? '111111' : '000000' }, token)).status).toBe(401)
    const otherPhone = '+8613900000000'
    const otherSent = await post(app, 'sms/code', { phone: otherPhone, purpose: 'register' })
    const other = await (await post(app, 'sms/register', { phone: otherPhone, challengeId: (await otherSent.json() as SendSmsCodeResponse).challengeId, code: sms.sent.at(-1)!.code })).json() as AuthResponse
    expect((await post(app, 'password/setup', input, other.session.token)).status).toBe(401)
    expect((await post(app, 'password/setup', input, token)).status).toBe(200)
    expect(await (await app.request('/api/auth/methods', { headers: { Authorization: `Bearer ${token}` } })).json()).toEqual({ hasPassword: true })
    expect((await post(app, 'password/setup', input, token)).status).toBe(409)
    expect((await post(app, 'password/code', {}, token)).status).toBe(409)
    expect((await post(app, 'login', { identifier: phone.slice(3), password })).status).toBe(200)
    const change = (currentPassword: string) => app.request('/api/account/password', { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ currentPassword, newPassword: 'changed-password' }) })
    expect((await change('incorrect-password')).status).toBe(401)
    expect((await change(password)).status).toBe(200)
    expect((await post(app, 'login', { identifier: phone, password: 'changed-password' })).status).toBe(200)
    expect((await post(app, 'login', { identifier: phone, password })).status).toBe(401)
  })

  test('initial password setup respects disabled methods and atomic credential creation', async () => {
    const { app, sms, code } = setup({ passwordLoginEnabled: false })
    const auth = await (await post(app, 'sms/register', await code('register'))).json() as AuthResponse
    expect((await post(app, 'password/code', {}, auth.session.token)).status).toBe(403)
    expect(sms.sent).toHaveLength(1)
    const results = await Promise.all(['first', 'second'].map(passwordHash => app.accountsRepository.createInitialPasswordCredential({ userId: auth.user.id, passwordHash })))
    expect(results.sort()).toEqual([false, true])
    expect((await app.accountsRepository.findPasswordCredentialByUserId(auth.user.id))?.passwordHash).toBe('first')
  })

  test('expired setup challenges and support sessions cannot set a password', async () => {
    const { app, sms, code } = setup()
    const auth = await (await post(app, 'sms/register', await code('register'))).json() as AuthResponse
    const actor = await app.accountsService.getActorForSessionToken(auth.session.token)
    const supportActor = { ...actor, impersonatedByUserId: 'support-admin' }
    await expect(app.accountsService.sendPasswordSetupCode(supportActor, {}, {})).rejects.toMatchObject({ status: 403 })
    sms.advance(60)
    const response = await post(app, 'password/code', {}, auth.session.token)
    const input = { challengeId: (await response.json() as SendSmsCodeResponse).challengeId, code: sms.sent.at(-1)!.code, newPassword: password }
    await expect(app.accountsService.setInitialPassword(supportActor, input, {})).rejects.toMatchObject({ status: 403 })
    sms.advance(301)
    expect((await post(app, 'password/setup', input, auth.session.token)).status).toBe(401)
    expect(await app.accountsRepository.findPasswordCredentialByUserId(auth.user.id)).toBeUndefined()
  })

  test('phone-only registration creates a complete account, no fake email/password, and a working session cookie', async () => {
    const { app, sms, code } = setup({ passwordRegistrationEnabled: false, passwordLoginEnabled: false })
    const response = await post(app, 'sms/register', { ...await code('register'), displayName: '短信用户', role: 'admin' })
    expect(response.status).toBe(201)
    expect(response.headers.get('set-cookie')).toContain('mina_session=')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const auth = await response.json() as AuthResponse
    expect(auth.user).toMatchObject({ phone, displayName: '短信用户', role: 'user' })
    expect(auth.user.email).toBeUndefined()
    expect(await app.accountsRepository.findPasswordCredentialByUserId(auth.user.id)).toBeUndefined()
    const account = await app.accountsRepository.findAccountByOwnerUserId(auth.user.id)
    expect(account?.ownerUserId).toBe(auth.user.id)
    expect(await app.accountsService.getCurrentSession(auth.session.token)).toMatchObject({ user: { id: auth.user.id } })
    expect((await app.accountsRepository.findUserById(auth.user.id))?.avatarUpdatedAt).toBeDefined()
    sms.advance(60)
    const loginCode = await code('login')
    const login = await post(app, 'sms/login', loginCode)
    expect(login.status).toBe(200)
    expect(await login.json()).toMatchObject({ user: { id: auth.user.id } })
    expect((await post(app, 'sms/login', loginCode)).status).toBe(401)
    const methodInfo = await app.request('/api/auth/methods', { headers: { Authorization: `Bearer ${auth.session.token}` } })
    expect(await methodInfo.json()).toEqual({ hasPassword: false })
  })

  test('SMS login automatically registers a new phone and starts a session with the phone as display name', async () => {
    const { app, code } = setup()
    const input = await code('login')
    const login = await post(app, 'sms/login', input)
    expect(login.status).toBe(200)
    expect(login.headers.get('set-cookie')).toContain('mina_session=')
    const auth = await login.json() as AuthResponse
    expect(auth.user).toMatchObject({ phone, displayName: '13800138000', role: 'user' })
    expect(auth.user.email).toBeUndefined()
    expect(await app.accountsRepository.findUserByPhone(phone)).toMatchObject({ id: auth.user.id, displayName: '13800138000' })
    expect(await app.accountsService.getCurrentSession(auth.session.token)).toMatchObject({ user: { id: auth.user.id } })
  })

  test('automatic SMS registration respects global and SMS registration switches', async () => {
    for (const authConfig of [{ registrationEnabled: false }, { smsRegistrationEnabled: false }]) {
      const { app, code } = setup(authConfig)
      const login = await post(app, 'sms/login', await code('login'))
      expect(login.status).toBe(403)
      expect(await login.json()).toMatchObject({ error: { code: authConfig.registrationEnabled === false ? 'REGISTRATION_DISABLED' : 'AUTH_METHOD_DISABLED' } })
      expect(await app.accountsRepository.findUserByPhone(phone)).toBeUndefined()
    }
  })

  test('registration code sending stays blocked when global registration is disabled', async () => {
    const { app, sms } = setup({ registrationEnabled: false })
    const rejected = await post(app, 'sms/code', { phone, purpose: 'register' })
    expect(rejected.status).toBe(403)
    expect(sms.sent).toHaveLength(0)
  })

  test('each server-side switch blocks direct routes and service calls before sending or creating users', async () => {
    const { app, sms } = setup({ smsLoginEnabled: false, smsRegistrationEnabled: false, passwordLoginEnabled: false, passwordRegistrationEnabled: false })
    const invalidCode = { phone, code: '123456', challengeId: crypto.randomUUID() }
    for (const purpose of ['login', 'register']) {
      expect((await post(app, 'sms/code', { phone, purpose })).status).toBe(403)
      expect((await post(app, `sms/${purpose}`, invalidCode)).status).toBe(403)
    }
    expect((await post(app, 'register', { email: 'new@example.test', username: 'newuser', password, registrationEnabled: true })).status).toBe(403)
    expect((await post(app, 'login', { identifier: 'newuser', password })).status).toBe(403)
    await expect(app.accountsService.loginWithSms(invalidCode)).rejects.toMatchObject({ code: 'AUTH_METHOD_DISABLED' })
    await expect(app.accountsService.registerWithSms(invalidCode)).rejects.toMatchObject({ status: 403 })
    expect(sms.sent).toHaveLength(0)
  })

  test('SMS-only registration does not leave the old password registration route open', async () => {
    const { app } = setup({ passwordRegistrationEnabled: false })
    expect((await post(app, 'register', { email: 'new@example.test', username: 'newuser', password })).status).toBe(403)
    const config = await (await app.request('/api/auth/config')).json()
    expect(config).toEqual({ registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: false, smsLoginEnabled: true, smsRegistrationEnabled: true, invitationsEnabled: false })
    expect(config).not.toHaveProperty('secret')
  })

  test('wrong-purpose tokens, duplicate registrations and blocked accounts cannot issue sessions', async () => {
    const { app, sms, code } = setup()
    const signup = await code('register')
    expect((await post(app, 'sms/login', signup)).status).toBe(401)
    const auth = await (await post(app, 'sms/register', signup)).json() as AuthResponse
    sms.advance(60)
    const duplicate = await post(app, 'sms/register', await code('register'))
    expect(duplicate.status).toBe(409)
    await app.adminUsersRepository.updateUserStatus({ userId: auth.user.id, status: 'blocked', updatedAt: new Date().toISOString() })
    sms.advance(60)
    const login = await post(app, 'sms/login', await code('login'))
    expect(login.status).toBe(403)
    expect(await login.json()).toMatchObject({ error: { code: 'ACCOUNT_BLOCKED' } })
  })

  test('cooldowns return Retry-After and malformed or unsupported numbers never send', async () => {
    const { app, sms, code } = setup()
    for (const value of ['+12025550123', 'abc', '13800138000,13900000000']) {
      expect((await post(app, 'sms/code', { phone: value, purpose: 'login' })).status).toBe(400)
    }
    expect(sms.sent).toHaveLength(0)
    await code('login')
    const limited = await post(app, 'sms/code', { phone: '13800138000', purpose: 'register' })
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
  })

  test('old users bind phones with password + owner-bound OTP, retain data and reject rebinding', async () => {
    const { app, sms } = setup()
    const user = await (await post(app, 'register', { username: 'old_user', email: 'old@example.test', password })).json() as AuthResponse
    const other = await (await post(app, 'register', { username: 'other_user', email: 'other@example.test', password })).json() as AuthResponse
    const account = await app.accountsRepository.findAccountByOwnerUserId(user.user.id)
    const sendInput = { phone, currentPassword: password }
    expect((await post(app, 'phone/code', sendInput)).status).toBe(401)
    expect((await post(app, 'phone/code', { ...sendInput, currentPassword: 'wrong password' }, user.session.token)).status).toBe(401)
    expect(sms.sent).toHaveLength(0)
    const sent = await post(app, 'phone/code', sendInput, user.session.token)
    expect(sent.status).toBe(200)
    const { challengeId } = await sent.json() as SendSmsCodeResponse
    const input = { ...sendInput, challengeId, code: sms.sent[0]!.code }
    expect((await post(app, 'sms/login', input)).status).toBe(401)
    expect((await post(app, 'phone/bind', input, other.session.token)).status).toBe(401)
    const bound = await post(app, 'phone/bind', input, user.session.token)
    expect(bound.status).toBe(200)
    expect(await bound.json()).toMatchObject({ user: { id: user.user.id, phone, email: user.user.email } })
    expect((await app.accountsRepository.findAccountByOwnerUserId(user.user.id))?.id).toBe(account?.id)
    expect((await post(app, 'phone/code', { ...sendInput, phone: '+8613900000000' }, user.session.token)).status).toBe(409)
    sms.advance(60)
    const loginChallenge = await post(app, 'sms/code', { phone, purpose: 'login' })
    expect(loginChallenge.status).toBe(200)
    const login = await post(app, 'sms/login', { phone, challengeId: (await loginChallenge.json() as SendSmsCodeResponse).challengeId, code: sms.sent.at(-1)!.code })
    expect(login.status).toBe(200)
    const session = await login.json() as AuthResponse
    expect(session.user).toMatchObject({ id: user.user.id, username: user.user.username, email: user.user.email, phone })
    expect((await app.accountsRepository.findAccountByOwnerUserId(session.user.id))?.id).toBe(account?.id)
  })
})
