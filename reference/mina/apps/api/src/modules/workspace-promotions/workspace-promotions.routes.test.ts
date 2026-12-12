import { describe, expect, test } from 'bun:test'
import type { WorkspacePromotionsConfig } from '@mina/contracts/modules/workspace-promotions'
import { createTestApp } from '../../test/app'
import { createAdminWorkspacePromotionsRoutes, createWorkspacePromotionsRoutes } from './workspace-promotions.routes'
import {
  defaultWorkspacePromotionsConfig,
  WorkspacePromotionsService,
  type WorkspacePromotionMedia,
  type WorkspacePromotionsSettings,
} from './workspace-promotions.service'

class MemorySettings implements WorkspacePromotionsSettings {
  #config = defaultWorkspacePromotionsConfig()
  #revision = 0
  applyRows(): void {}
  current(): WorkspacePromotionsConfig { return structuredClone(this.#config) }
  async view() { return { config: this.current(), defaults: defaultWorkspacePromotionsConfig(), source: this.#revision ? 'database' as const : 'default' as const, revision: this.#revision } }
  async save(_actorUserId: string, config: WorkspacePromotionsConfig, expectedRevision: number) {
    if (expectedRevision !== this.#revision) throw new Error('stale settings revision')
    this.#config = structuredClone(config)
    this.#revision += 1
    return this.view()
  }
}

const media: WorkspacePromotionMedia = {
  assertImage: async () => {},
  readBody: async () => ({ body: new Uint8Array(), mimeType: 'image/webp' }),
  discard: async () => {},
}

describe('workspace promotion routes', () => {
  test('authenticates public reads and limits configuration to operators', async () => {
    const app = createTestApp()
    const service = new WorkspacePromotionsService(new MemorySettings(), media)
    app.route('/api/workspace-promotions', createWorkspacePromotionsRoutes(service, app.accountsService))
    app.route('/api/admin/workspace-promotions', createAdminWorkspacePromotionsRoutes(service, app.accountsService))

    const regular = await app.accountsService.register({ username: 'promo-reader', email: 'promo-reader@example.test', password: 'test-password-safe' })
    const operator = await app.accountsService.register({ username: 'promo-operator', email: 'promo-operator@example.test', password: 'test-password-safe' })
    await app.adminUsersRepository.updateUserRole({ userId: operator.user.id, role: 'operator', updatedAt: new Date().toISOString() })
    const auth = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' })

    expect((await app.request('/api/workspace-promotions')).status).toBe(401)
    const publicRead = await app.request('/api/workspace-promotions', { headers: auth(regular.session.token) })
    expect(publicRead.status).toBe(200)
    expect(await publicRead.json()).toMatchObject({ item: { modal: null, banner: null } })

    expect((await app.request('/api/admin/workspace-promotions', { headers: auth(regular.session.token) })).status).toBe(403)
    expect((await app.request('/api/admin/workspace-promotions', { headers: auth(operator.session.token) })).status).toBe(200)

    const config = defaultWorkspacePromotionsConfig()
    config.banner.enabled = true
    const saved = await app.request('/api/admin/workspace-promotions', {
      method: 'PUT',
      headers: auth(operator.session.token),
      body: JSON.stringify({ ...config, expectedRevision: 0 }),
    })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toMatchObject({ item: { revision: 1, config: { banner: { enabled: true } } } })
    expect((await app.request('/api/workspace-promotions', { headers: auth(regular.session.token) })).status).toBe(200)
  })
})
