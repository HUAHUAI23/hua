import { describe, expect, test } from 'bun:test'
import { AI_UPSTREAM_DEFINITIONS } from '@mina/contracts/schemas/ai-upstreams'
import { MoguReferralConfigSchema, moguPortalUrl, type MoguReferralSettings, type SaveMoguReferralSettings } from '@mina/contracts/schemas/mogu-referral'
import type { AuthActor } from '../accounts/auth-context'
import { createTestApp } from '../../test/app'
import type { MoguReferralRepository } from './mogu-referral.repository'
import { createAdminMoguReferralRoutes, createMoguPortalRoutes } from './mogu-referral.routes'
import { MoguReferralService } from './mogu-referral.service'

class Repository implements MoguReferralRepository {
  row: MoguReferralSettings | undefined
  codes = new Map<string, string>([['inviter', 'BEE877GXFNW8'], ['friend', 'OWN-CODE'], ['unassigned', '']])
  inviter = new Map<string, string>([['friend', 'inviter'], ['grandchild', 'friend'], ['no-code', 'unassigned']])
  async settings() { return this.row ? structuredClone(this.row) : undefined }
  async saveSettings(input: SaveMoguReferralSettings) {
    if ((this.row?.revision ?? 0) !== input.expectedRevision) return false
    this.row = { config: structuredClone(input.config), revision: input.expectedRevision + 1 }
    return true
  }
  async userCode(userId: string) { return this.codes.get(userId) }
  async saveUserCode(userId: string, inviteCode: string) {
    if (!this.codes.has(userId)) return false
    this.codes.set(userId, inviteCode)
    return true
  }
  async directInviterCode(userId: string) { return this.codes.get(this.inviter.get(userId) ?? '') }
}
const actor = (userId = 'admin', role: AuthActor['role'] = 'admin'): AuthActor => ({ accountId: `account-${userId}`, userId, role })

describe('Mogu referral links', () => {
  test('keeps the current link until configured; does not change upstream API endpoints', async () => {
    const service = new MoguReferralService(new Repository())
    expect(await service.portalLink(actor())).toEqual({ url: 'https://751855.wengaocloud.com/' })
    expect(AI_UPSTREAM_DEFINITIONS.mogu.llmBaseUrl).toBe('https://751855.wengaocloud.com/v1')
  })

  test('uses only the direct inviter code, falling back for missing relationships or unassigned inviters', async () => {
    const repository = new Repository()
    const service = new MoguReferralService(repository)
    await service.saveSettings(actor(), { expectedRevision: 0, config: { portalUrl: 'https://mogu.example/login?from=mina#signup', defaultInviteCode: 'DEFAULT' } })
    for (const [id, code] of [['friend', 'BEE877GXFNW8'], ['grandchild', 'OWN-CODE'], ['new-user', 'DEFAULT'], ['no-code', 'DEFAULT'], ['inviter', 'DEFAULT']]) {
      const url = new URL((await service.portalLink(actor(id, 'user'))).url)
      expect(url.searchParams.get('invite_code')).toBe(code!)
      expect(url.searchParams.get('from')).toBe('mina')
      expect(url.hash).toBe('#signup')
    }
    await service.saveUserCode(actor(), 'inviter', { inviteCode: '' })
    expect(new URL((await service.portalLink(actor('friend'))).url).searchParams.get('invite_code')).toBe('DEFAULT')
  })

  test('empty fallback adds no code and ignores an invitation embedded in the configured link', async () => {
    const service = new MoguReferralService(new Repository())
    await service.saveSettings(actor(), { expectedRevision: 0, config: { portalUrl: 'https://mogu.example/login?invite_code=old&from=mina&invite_code=other', defaultInviteCode: '' } })
    expect(await service.portalLink(actor('uninvited', 'user'))).toEqual({ url: 'https://mogu.example/login?from=mina' })
    expect(moguPortalUrl('https://mogu.example/login?invite_code=old', 'A+B&中文')).toBe('https://mogu.example/login?invite_code=A%2BB%26%E4%B8%AD%E6%96%87')
  })

  test('rejects stale global forms and restricts all code management to administrators', async () => {
    const service = new MoguReferralService(new Repository())
    const input = { expectedRevision: 0, config: { portalUrl: 'https://mogu.example/login', defaultInviteCode: 'CODE' } }
    for (const action of [() => service.settings(actor('friend', 'user')), () => service.saveSettings(actor('friend', 'user'), input), () => service.userCode(actor('friend', 'user'), 'inviter'), () => service.saveUserCode(actor('friend', 'user'), 'friend', { inviteCode: 'HACK' })]) {
      await expect(action()).rejects.toMatchObject({ status: 403 })
    }
    await service.saveSettings(actor(), input)
    await expect(service.saveSettings(actor(), input)).rejects.toMatchObject({ status: 409 })
    await expect(service.saveUserCode(actor(), 'missing', { inviteCode: '' })).rejects.toMatchObject({ status: 404 })
    await expect(service.userCode(actor(), 'missing')).rejects.toMatchObject({ status: 404 })
    expect(await service.saveUserCode(actor(), 'inviter', { inviteCode: ' NEW ' })).toEqual({ inviteCode: 'NEW' })
  })

  test('rejects unsafe links, credentials in URLs and invalid codes', () => {
    for (const portalUrl of ['javascript:alert(1)', 'file:///tmp/a', 'https://user:secret@mogu.example', 'not-a-url']) {
      expect(MoguReferralConfigSchema.safeParse({ portalUrl, defaultInviteCode: '' }).success).toBe(false)
    }
    for (const defaultInviteCode of ['A B', 'A\nB', 'A'.repeat(129)]) {
      expect(MoguReferralConfigSchema.safeParse({ portalUrl: 'https://mogu.example', defaultInviteCode }).success).toBe(false)
    }
  })

  test('HTTP routes authenticate users, authorize admin writes and resolve the authenticated user', async () => {
    const app = createTestApp()
    const repository = new Repository()
    const service = new MoguReferralService(repository)
    app.route('/api/ai-upstreams/mogu/portal', createMoguPortalRoutes(service, app.accountsService))
    app.route('/api/admin/ai-upstreams/mogu', createAdminMoguReferralRoutes(service, app.accountsService))
    const admin = await app.accountsService.register({ username: 'mogu-admin', email: 'mogu-admin@example.test', password: 'safe-test-password' })
    await app.adminUsersRepository.updateUserRole({ userId: admin.user.id, role: 'admin', updatedAt: new Date().toISOString() })
    const user = await app.accountsService.register({ username: 'mogu-user', email: 'mogu-user@example.test', password: 'safe-test-password' })
    repository.codes.set(user.user.id, '')
    repository.inviter.set(user.user.id, 'inviter')
    const headers = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' })
    const path = '/api/admin/ai-upstreams/mogu'
    expect((await app.request(path)).status).toBe(401)
    expect((await app.request('/api/ai-upstreams/mogu/portal')).status).toBe(401)
    for (const method of ['GET', 'PUT']) {
      for (const suffix of ['', `/users/${user.user.id}`]) {
        expect((await app.request(path + suffix, { method, headers: headers(user.session.token), ...(method === 'PUT' ? { body: '{}' } : {}) })).status).toBe(403)
      }
    }
    const saved = await app.request(path, { method: 'PUT', headers: headers(admin.session.token), body: JSON.stringify({ expectedRevision: 0, config: { portalUrl: 'https://mogu.example/login', defaultInviteCode: 'DEFAULT' } }) })
    expect(saved.status).toBe(200)
    const response = await app.request('/api/ai-upstreams/mogu/portal?userId=other', { headers: headers(user.session.token) })
    expect(await response.json()).toEqual({ url: 'https://mogu.example/login?invite_code=BEE877GXFNW8' })
    const assigned = await app.request(`${path}/users/${user.user.id}`, { method: 'PUT', headers: headers(admin.session.token), body: JSON.stringify({ inviteCode: 'NEW' }) })
    expect(await assigned.json()).toEqual({ inviteCode: 'NEW' })
    const bad = await app.request(path, { method: 'PUT', headers: headers(admin.session.token), body: JSON.stringify({ expectedRevision: 1, config: { portalUrl: 'javascript:alert(1)', defaultInviteCode: '' } }) })
    expect(bad.status).toBe(400)
  })
})
