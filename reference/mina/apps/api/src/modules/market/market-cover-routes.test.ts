import { expect, test } from 'bun:test'
import { Hono } from 'hono'

import { coverMedia } from '../../app/market-composition'
import { PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS } from '../../lib/http/private-content-redirect'
import type { CreatePresignedGetUrlInput } from '../../lib/storage/object-storage'
import { FakeObjectStorage } from '../../test/doubles'
import { createMediaObjectTestScenario } from '../../test/scenarios/media-object-scenario'
import type { AccountsService } from '../accounts/accounts.service'
import { createMarketRoutes, type MarketRouteServices } from './market.routes'

test('listing and version cover redirects expire before their signed storage URLs and accept session cookies', async () => {
  const calls: CreatePresignedGetUrlInput[] = []
  class Storage extends FakeObjectStorage {
    override async createPresignedGetUrl(input: CreatePresignedGetUrlInput) {
      calls.push(input)
      return `https://storage.test/cover?expires=${input.expiresInSeconds}`
    }
  }
  const { service } = createMediaObjectTestScenario({ storage: new Storage() })
  const cover = await service.createFromBuffer({
    accountId: 'seller', body: new Uint8Array([1]), kind: 'image', mimeType: 'image/webp',
    origin: 'user_upload', purpose: 'market_cover', retention: 'library',
  })
  const media = coverMedia(service)
  const read = () => media.readUrl('seller', cover.id)
  const services = { catalog: { listingCoverUrl: read, versionCoverUrl: read } } as unknown as MarketRouteServices
  const accounts = { getActorForSessionToken: async () => ({ accountId: 'seller', userId: 'seller', role: 'user' }) } as unknown as AccountsService
  const app = new Hono().route('/market', createMarketRoutes(services, accounts))
  for (const scope of ['listings', 'versions']) {
    for (const variant of ['card', 'hero']) {
      const response = await app.request(`/market/${scope}/item/cover/${variant}`, { headers: { Cookie: 'mina_session=test' } })
      expect(response.status).toBe(302)
      expect(response.headers.get('cache-control')).toBe(`private, max-age=${PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS}`)
      expect(response.headers.get('vary')).toBe('Authorization, Cookie')
      expect(calls.at(-1)!.expiresInSeconds).toBeGreaterThan(PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS)
      expect(calls.at(-1)!.responseCacheControl).toBe(response.headers.get('cache-control')!)
    }
  }
})
