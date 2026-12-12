import { describe, expect, test } from 'bun:test'

import { createTestApp } from '../../test/app'
import { AccountsService } from './accounts.service'

const input = { username: 'registration_switch', email: 'registration-switch@example.com', password: 'correct horse battery staple' }

describe('public registration switch', () => {
  test('defaults to allowing registration and publishes only the public flag', async () => {
    const app = createTestApp()
    const config = await app.request('/api/auth/config')
    expect(await config.json()).toMatchObject({ registrationEnabled: true, passwordLoginEnabled: true, passwordRegistrationEnabled: true, smsLoginEnabled: false, smsRegistrationEnabled: false })
    expect(config.headers.get('cache-control')).toBe('no-store')
    const result = await app.request('/api/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    })
    expect(result.status).toBe(201)
    expect(result.headers.get('set-cookie')).toContain('mina_session=')
  })

  test('disabled registration rejects direct requests and service calls before creating an account', async () => {
    const app = createTestApp({ registrationEnabled: false })
    expect(await (await app.request('/api/auth/config')).json()).toMatchObject({ registrationEnabled: false, passwordLoginEnabled: true, passwordRegistrationEnabled: false, smsLoginEnabled: false, smsRegistrationEnabled: false })
    const result = await app.request('/api/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Mina-Locale': 'zh-Hans' },
      body: JSON.stringify({ ...input, registrationEnabled: true, role: 'admin' }),
    })
    expect(result.status).toBe(403)
    expect(await result.json()).toMatchObject({ error: { code: 'REGISTRATION_DISABLED', message: '当前未开放注册。' } })
    expect(result.headers.get('set-cookie')).toBeNull()
    await expect(app.accountsService.register(input)).rejects.toMatchObject({ status: 403, code: 'REGISTRATION_DISABLED' })
    expect(await app.accountsRepository.findUserByEmail(input.email)).toBeUndefined()
  })

  test('closing registration preserves existing login and sessions', async () => {
    const app = createTestApp({ registrationEnabled: false })
    // Provision an existing account using the previously open registration policy.
    const existing = await new AccountsService(app.accountsRepository).register(input)
    const login = await app.request('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: input.username, password: input.password }),
    })
    expect(login.status).toBe(200)
    expect(await login.json()).toMatchObject({ user: { id: existing.user.id } })
    const session = await app.request('/api/auth/session', { headers: { Authorization: `Bearer ${existing.session.token}` } })
    expect(session.status).toBe(200)
  })
})
