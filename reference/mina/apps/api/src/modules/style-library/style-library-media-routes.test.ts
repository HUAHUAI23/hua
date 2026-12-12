import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import type { StyleLibraryItem } from '@mina/contracts/modules/style-library'

import { HttpError } from '../../lib/http/http-error'
import { PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS } from '../../lib/http/private-content-redirect'
import type { CreatePresignedGetUrlInput } from '../../lib/storage/object-storage'
import { FakeObjectStorage } from '../../test/doubles'
import { createMediaObjectTestScenario } from '../../test/scenarios/media-object-scenario'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import type { StyleLibraryRepository } from './style-library.repository'
import { createStyleLibraryRoutes } from './style-library.routes'
import { StyleLibraryService } from './style-library.service'

async function scenario() {
  const reads: CreatePresignedGetUrlInput[] = []
  class Storage extends FakeObjectStorage {
    override async createPresignedGetUrl(input: CreatePresignedGetUrlInput) {
      reads.push(input)
      return `https://storage.test/style?expires=${input.expiresInSeconds}`
    }
  }
  const { service: media } = createMediaObjectTestScenario({ storage: new Storage() })
  const image = await media.createFromBuffer({
    accountId: 'uploader', body: new Uint8Array([1]), kind: 'image', mimeType: 'image/png',
    origin: 'user_upload', purpose: 'public_library', retention: 'library',
  })
  const templates = new Map([
    ['published', { id: 'published', media: [{ id: image.id }] } as StyleLibraryItem],
    ['draft', { id: 'draft', media: [{ id: image.id }] } as StyleLibraryItem],
  ])
  const repository = {
    find: async (id: string) => id === 'published' ? templates.get(id) : undefined,
    mediaOwner: async (templateId: string, mediaId: string) =>
      templates.get(templateId)?.media.some(item => item.id === mediaId) ? 'uploader' : undefined,
  } as unknown as StyleLibraryRepository
  const service = new StyleLibraryService(repository, {} as never, {} as never, media)
  const accounts = {
    getActorForSessionToken: async (token: string): Promise<AuthActor> => {
      if (!['operator', 'admin', 'user'].includes(token)) throw new HttpError(401, 'UNAUTHENTICATED', 'Invalid session.')
      return { accountId: 'viewer', userId: 'viewer', role: token as AuthActor['role'] }
    },
  } as unknown as AccountsService
  const app = new Hono().onError((error, c) => {
    if (error instanceof HttpError) return c.json({ error: { code: error.code } }, error.status)
    throw error
  }).route('/api/style-library', createStyleLibraryRoutes(service, accounts, {} as never))
  return { app, image, reads }
}

test.each(['operator', 'admin'] as const)('%s loads saved style images with browser cookies, including drafts uploaded by another operator', async role => {
  const { app, image, reads } = await scenario()
  for (const template of ['published', 'draft']) {
    const response = await app.request(`/api/style-library/admin/${template}/media/${image.id}`, { headers: { Cookie: `mina_session=${role}` } })
    expect(response.status).toBe(302)
    expect(response.headers.get('cache-control')).toBe(`private, max-age=${PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS}`)
    expect(response.headers.get('vary')).toBe('Authorization, Cookie')
    expect(reads.at(-1)!.accountId).toBe('uploader')
    expect(reads.at(-1)!.expiresInSeconds).toBeGreaterThan(PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS)
    expect(reads.at(-1)!.responseCacheControl).toBe(response.headers.get('cache-control')!)
  }
})

test('published style images accept browser cookies and expire after their cached redirects', async () => {
  const { app, image, reads } = await scenario()
  const response = await app.request(`/api/style-library/published/media/${image.id}`, { headers: { Cookie: 'mina_session=user' } })
  expect(response.status).toBe(302)
  expect(reads[0]!.expiresInSeconds).toBeGreaterThan(PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS)
  expect(reads[0]!.responseCacheControl).toBe(response.headers.get('cache-control')!)
})

test('style image cookie access preserves authentication, operator and publication checks', async () => {
  const { app, image, reads } = await scenario()
  const adminPath = `/api/style-library/admin/published/media/${image.id}`
  expect((await app.request(adminPath)).status).toBe(401)
  expect((await app.request(adminPath, { headers: { Cookie: 'mina_session=invalid' } })).status).toBe(401)
  expect((await app.request(adminPath, { headers: { Cookie: 'mina_session=user' } })).status).toBe(403)
  expect((await app.request(`/api/style-library/draft/media/${image.id}`, { headers: { Cookie: 'mina_session=user' } })).status).toBe(404)
  expect((await app.request('/api/style-library/published/media/unlinked', { headers: { Cookie: 'mina_session=user' } })).status).toBe(404)
  expect((await app.request(`/api/style-library/admin/published/media/unlinked`, { headers: { Cookie: 'mina_session=admin' } })).status).toBe(404)
  expect(reads).toHaveLength(0)
})

test('style image routes retain bearer authentication and JSON routes do not gain cookie access', async () => {
  const { app, image } = await scenario()
  expect((await app.request(`/api/style-library/admin/draft/media/${image.id}`, { headers: { Authorization: 'Bearer admin' } })).status).toBe(302)
  expect((await app.request('/api/style-library/admin/list', { headers: { Cookie: 'mina_session=admin' } })).status).toBe(401)
})
