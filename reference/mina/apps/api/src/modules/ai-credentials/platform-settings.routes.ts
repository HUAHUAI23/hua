/** Exposes public platform AI capability flags and administrator readiness controls. */
import {
  type PublicAiPlatformSettings,
  PlatformAiReadinessResponseSchema,
  PublicAiPlatformSettingsResponseSchema,
  UpdatePlatformAiSettingsSchema,
} from '@mina/contracts/modules/ai-credentials/platform'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import { getRequestClientContext } from '../../lib/http/request-client'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import type { PlatformSettingsService } from './platform-settings.service'

export const createPlatformSettingsRoutes = (
  service: PlatformSettingsService,
  accountsService: AccountsService,
  /**
   * Switches the workspace needs on every page (growth, the market, whether this account sees
   * credits). They ride on a response the workspace already loads instead of a request of their own.
   */
  extras?: (actor: AuthActor) => Promise<Partial<Pick<PublicAiPlatformSettings, 'growthEnabled' | 'marketEnabled' | 'creditsVisible' | 'communityVisible'>>>,
): Hono =>
  new Hono()
    .get('/', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const settings = await service.getPublicSettings()
      return c.json(PublicAiPlatformSettingsResponseSchema.parse({ item: extras ? { ...settings, ...await extras(actor) } : settings }))
    })
    .get('/readiness', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(PlatformAiReadinessResponseSchema.parse({ item: await service.getReadiness(actor) }))
    })
    .patch('/', apiValidator('json', UpdatePlatformAiSettingsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(PlatformAiReadinessResponseSchema.parse({
        item: await service.update(actor, c.req.valid('json'), getRequestClientContext(c)),
      }))
    })
