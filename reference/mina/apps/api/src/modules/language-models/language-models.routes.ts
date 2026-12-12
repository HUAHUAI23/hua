/** The language-model catalogue: everyone reads the enabled models, administrators keep it. */
import {
  CreateLanguageModelSchema,
  DeleteLanguageModelResponseSchema,
  LanguageModelListResponseSchema,
  LanguageModelParamsSchema,
  LanguageModelResponseSchema,
  PlatformLanguageModelsResponseSchema,
  AccountLanguageModelsResponseSchema,
  LanguageModelPreferencesQuerySchema,
  UpdateLanguageModelPreferencesSchema,
  ReorderLanguageModelsSchema,
  UpdateLanguageModelSchema,
  MediaProbeRequestSchema,
  MediaProbeResponseSchema,
  type MediaProbeResponse,
} from '@mina/contracts/modules/language-models'
import { Hono } from 'hono'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertAdmin } from '../accounts/authorization'
import type { LanguageModelsService } from './language-models.service'
import type { PlatformLanguageModelsService } from './platform-language-models.service'
import type { ModelPreferencesService } from './model-preferences.service'
import { HttpError } from '../../lib/http/http-error'

/** Probes a model's routes with a known clip; absent where no binding resolver is wired. */
export type LanguageModelMediaProbe = (accountId: string, model: string, kind: 'video' | 'audio') => Promise<MediaProbeResponse>

export const createLanguageModelRoutes = (service: LanguageModelsService, accounts: AccountsService, platform?: PlatformLanguageModelsService, preferences?: ModelPreferencesService,
  probe?: LanguageModelMediaProbe): Hono => new Hono()
  .get('/', async c => {
    await requireAuthActor(c, accounts)
    return c.json(LanguageModelListResponseSchema.parse({ items: await service.listEnabled() }))
  })
  // What the platform's AI lets a conversation or script switch to, with its credit price.
  .get('/platform', async c => {
    await requireAuthActor(c, accounts)
    return c.json(PlatformLanguageModelsResponseSchema.parse(platform ? await platform.offer() : { defaults: {}, items: [] }))
  })
  .get('/preferences', apiValidator('query', LanguageModelPreferencesQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    if (!preferences) throw new HttpError(503, 'MODEL_PREFERENCES_UNAVAILABLE', 'Model preferences are unavailable.')
    return c.json(AccountLanguageModelsResponseSchema.parse(await preferences.view(actor.accountId, c.req.valid('query'))))
  })
  .put('/preferences', apiValidator('json', UpdateLanguageModelPreferencesSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    if (!preferences) throw new HttpError(503, 'MODEL_PREFERENCES_UNAVAILABLE', 'Model preferences are unavailable.')
    return c.json(AccountLanguageModelsResponseSchema.parse(await preferences.update(actor.accountId, c.req.valid('json'))))
  })
  // Whether a model really reads video or audio on the routes this account would use: one small call per route.
  .post('/probe', apiValidator('json', MediaProbeRequestSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    if (!probe) throw new HttpError(503, 'MODEL_PROBE_UNAVAILABLE', 'Model probes are unavailable.')
    const { model, kind } = c.req.valid('json')
    return c.json(MediaProbeResponseSchema.parse(await probe(actor.accountId, model, kind)))
  })

export const createAdminLanguageModelRoutes = (service: LanguageModelsService, accounts: AccountsService): Hono => new Hono()
  .use('*', async (c, next) => { assertAdmin(await requireAuthActor(c, accounts)); await next() })
  .get('/', async c => c.json(LanguageModelListResponseSchema.parse({ items: await service.list() })))
  .post('/', apiValidator('json', CreateLanguageModelSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(LanguageModelResponseSchema.parse({ item: await service.create(actor, c.req.valid('json')) }), 201)
  })
  .put('/order', apiValidator('json', ReorderLanguageModelsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(LanguageModelListResponseSchema.parse({ items: await service.reorder(actor, c.req.valid('json').ids) }))
  })
  .put('/:modelId', apiValidator('param', LanguageModelParamsSchema), apiValidator('json', UpdateLanguageModelSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(LanguageModelResponseSchema.parse({ item: await service.update(actor, c.req.valid('param').modelId, c.req.valid('json')) }))
  })
  .delete('/:modelId', apiValidator('param', LanguageModelParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.delete(actor, c.req.valid('param').modelId)
    return c.json(DeleteLanguageModelResponseSchema.parse({ success: true }))
  })
