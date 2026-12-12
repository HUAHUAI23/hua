/** Exposes authenticated account BYOK management without ever returning secret material. */
import {
  AiCredentialBundleParamsSchema,
  AiCredentialBundleResponseSchema,
  CreateAiCredentialBundleSchema,
  DiscoverUpstreamModelsResponseSchema,
  DiscoverUpstreamModelsSchema,
  UpdateAiCredentialBundleSchema,
  AiCapabilityParamsSchema,
  AiCapabilitySettingResponseSchema,
  AiCredentialParamsSchema,
  AiCredentialResponseSchema,
  CreateAiCredentialSchema,
  DeleteAiCredentialResponseSchema,
  RetireAiCredentialSchema,
  RevokeAiCredentialSchema,
  UpdateAiCapabilitySettingSchema,
  UpdateAiCredentialSchema,
  VerifyAiCredentialResponseSchema,
} from '@mina/contracts/modules/ai-credentials'
import { AiCredentialOverviewResponseSchema } from '@mina/contracts/modules/ai-credentials/platform'
import { Hono } from 'hono'

import { getRequestClientContext } from '../../lib/http/request-client'
import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AiCredentialsService } from './ai-credentials.service'

export const createAiCredentialsRoutes = (
  service: AiCredentialsService,
  accountsService: AccountsService,
): Hono =>
  new Hono()
    .get('/', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AiCredentialOverviewResponseSchema.parse(await service.overview(actor)))
    })
    .post('/', apiValidator('json', CreateAiCredentialSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const item = await service.create(actor, c.req.valid('json'), getRequestClientContext(c))
      return c.json(AiCredentialResponseSchema.parse({ item }), 201)
    })
    // One all-in-one relay key (蘑菇云) opening a connection per use, managed as one.
    .post('/bundles', apiValidator('json', CreateAiCredentialBundleSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const items = await service.createBundle(actor, c.req.valid('json'), getRequestClientContext(c))
      return c.json(AiCredentialBundleResponseSchema.parse({ items }), 201)
    })
    .post('/bundles/models', apiValidator('json', DiscoverUpstreamModelsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(DiscoverUpstreamModelsResponseSchema.parse(await service.discoverModels(actor, c.req.valid('json'))))
    })
    .patch(
      '/bundles/:bundleId',
      apiValidator('param', AiCredentialBundleParamsSchema),
      apiValidator('json', UpdateAiCredentialBundleSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const items = await service.updateBundle(actor, c.req.valid('param').bundleId, c.req.valid('json'), getRequestClientContext(c))
        return c.json(AiCredentialBundleResponseSchema.parse({ items }))
      },
    )
    .patch(
      '/settings/:capability',
      apiValidator('param', AiCapabilityParamsSchema),
      apiValidator('json', UpdateAiCapabilitySettingSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { capability } = c.req.valid('param')
        const { expectedRevision, source, weights } = c.req.valid('json')
        const item = await service.updateSetting(
          actor,
          capability,
          { source, ...(weights ? { weights } : {}) },
          expectedRevision,
          getRequestClientContext(c),
        )
        return c.json(AiCapabilitySettingResponseSchema.parse({ item }))
      },
    )
    .patch(
      '/:credentialId',
      apiValidator('param', AiCredentialParamsSchema),
      apiValidator('json', UpdateAiCredentialSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const item = await service.update(
          actor,
          c.req.valid('param').credentialId,
          c.req.valid('json'),
          getRequestClientContext(c),
        )
        return c.json(AiCredentialResponseSchema.parse({ item }))
      },
    )
    .delete('/:credentialId', apiValidator('param', AiCredentialParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      await service.delete(actor, c.req.valid('param').credentialId, getRequestClientContext(c))
      return c.json(DeleteAiCredentialResponseSchema.parse({ success: true }))
    })
    .post(
      '/:credentialId/verify',
      apiValidator('param', AiCredentialParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        return c.json(VerifyAiCredentialResponseSchema.parse(await service.verify(
          actor,
          c.req.valid('param').credentialId,
          getRequestClientContext(c),
        )))
      },
    )
    .post(
      '/:credentialId/retire',
      apiValidator('param', AiCredentialParamsSchema),
      apiValidator('json', RetireAiCredentialSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const item = await service.retire(
          actor,
          c.req.valid('param').credentialId,
          c.req.valid('json').replacement,
          getRequestClientContext(c),
        )
        return c.json(AiCredentialResponseSchema.parse({ item }))
      },
    )
    .post(
      '/:credentialId/restore',
      apiValidator('param', AiCredentialParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const item = await service.restore(actor, c.req.valid('param').credentialId, getRequestClientContext(c))
        return c.json(AiCredentialResponseSchema.parse({ item }))
      },
    )
    .post(
      '/:credentialId/revoke',
      apiValidator('param', AiCredentialParamsSchema),
      apiValidator('json', RevokeAiCredentialSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const item = await service.revoke(
          actor,
          c.req.valid('param').credentialId,
          c.req.valid('json').reason,
          getRequestClientContext(c),
        )
        return c.json(AiCredentialResponseSchema.parse({ item }))
      },
    )
