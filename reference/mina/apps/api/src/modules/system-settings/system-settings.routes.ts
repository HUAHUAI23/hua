import { Hono } from 'hono'
import {
  AddSystemModelSchema,
  CreatePlatformBundleSchema,
  DiscoverPlatformUpstreamModelsResponseSchema,
  DiscoverPlatformUpstreamModelsSchema,
  PlatformBundleParamsSchema,
  UpdatePlatformBundleSchema,
  CreatePlatformChannelSchema,
  DeletePlatformChannelSchema,
  PlatformChannelParamsSchema,
  ResetSystemProviderSchema,
  SavePlatformModelRouteSchema,
  SaveSystemProviderSchema,
  SystemModelOptionsSchema,
  SystemProviderParamsSchema,
  SystemSettingsOverviewSchema,
  TestPlatformChannelResponseSchema,
  UpdatePlatformChannelSchema,
} from '@mina/contracts/modules/admin'
import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertAdmin } from '../accounts/authorization'
import type { AccountsService } from '../accounts/accounts.service'
import type { PlatformChannelsService } from '../ai-routing/platform-channels.service'
import type { SystemSettingsService } from './system-settings.service'
import type { RuntimeTuningService } from './runtime-tuning.service'
import { ResetRuntimeTuningSchema, RuntimeTuningViewSchema, SaveRuntimeTuningSchema } from '@mina/contracts/modules/admin'
import { BrowserAccessViewSchema, ResetBrowserAccessSchema, SaveBrowserAccessSchema } from '@mina/contracts/modules/admin'

export const createSystemSettingsRoutes = (service: SystemSettingsService, accounts: AccountsService, runtimeTuning: RuntimeTuningService, channels: PlatformChannelsService) => new Hono()
  .use('*', async (c, next) => { assertAdmin(await requireAuthActor(c, accounts)); await next() })
  .get('/runtime-tuning', async c => c.json(RuntimeTuningViewSchema.parse(await runtimeTuning.view(await requireAuthActor(c, accounts)))))
  .put('/runtime-tuning', apiValidator('json', SaveRuntimeTuningSchema), async c =>
    c.json(RuntimeTuningViewSchema.parse(await runtimeTuning.save(await requireAuthActor(c, accounts), c.req.valid('json')))))
  .delete('/runtime-tuning', apiValidator('json', ResetRuntimeTuningSchema), async c =>
    c.json(RuntimeTuningViewSchema.parse(await runtimeTuning.reset(await requireAuthActor(c, accounts), c.req.valid('json').expectedRevision))))
  .get('/browser-access', async c => c.json(BrowserAccessViewSchema.parse(await service.browserAccess(await requireAuthActor(c, accounts)))))
  .put('/browser-access', apiValidator('json', SaveBrowserAccessSchema), async c =>
    c.json(BrowserAccessViewSchema.parse(await service.saveBrowserAccess(await requireAuthActor(c, accounts), c.req.valid('json')))))
  .delete('/browser-access', apiValidator('json', ResetBrowserAccessSchema), async c =>
    c.json(BrowserAccessViewSchema.parse(await service.resetBrowserAccess(await requireAuthActor(c, accounts), c.req.valid('json').expectedRevision))))
  .get('/models', async c => c.json(SystemModelOptionsSchema.parse(await service.models(await requireAuthActor(c, accounts)))))
  .post('/models', apiValidator('json', AddSystemModelSchema), async c => c.json(SystemModelOptionsSchema.parse(await service.addModel(await requireAuthActor(c, accounts), c.req.valid('json'))), 201))
  // Channels and splits answer with the whole overview: one change moves shares across the page.
  .patch('/channels/:channelId', apiValidator('param', PlatformChannelParamsSchema), apiValidator('json', UpdatePlatformChannelSchema), async c =>
    c.json(SystemSettingsOverviewSchema.parse(await channels.updateChannel(await requireAuthActor(c, accounts), c.req.valid('param').channelId, c.req.valid('json')))))
  .delete('/channels/:channelId', apiValidator('param', PlatformChannelParamsSchema), apiValidator('json', DeletePlatformChannelSchema), async c =>
    c.json(SystemSettingsOverviewSchema.parse(await channels.deleteChannel(await requireAuthActor(c, accounts), c.req.valid('param').channelId, c.req.valid('json').expectedRevision))))
  .post('/channels/:channelId/test', apiValidator('param', PlatformChannelParamsSchema), async c =>
    c.json(TestPlatformChannelResponseSchema.parse(await channels.testChannel(await requireAuthActor(c, accounts), c.req.valid('param').channelId))))
  // One all-in-one relay key (蘑菇云) opening a channel per use and family, managed as one.
  .post('/bundles', apiValidator('json', CreatePlatformBundleSchema), async c =>
    c.json(SystemSettingsOverviewSchema.parse(await channels.createBundle(await requireAuthActor(c, accounts), c.req.valid('json'))), 201))
  .post('/bundles/models', apiValidator('json', DiscoverPlatformUpstreamModelsSchema), async c =>
    c.json(DiscoverPlatformUpstreamModelsResponseSchema.parse(await channels.discoverModels(await requireAuthActor(c, accounts), c.req.valid('json')))))
  .patch('/bundles/:bundleId', apiValidator('param', PlatformBundleParamsSchema), apiValidator('json', UpdatePlatformBundleSchema), async c =>
    c.json(SystemSettingsOverviewSchema.parse(await channels.updateBundle(await requireAuthActor(c, accounts), c.req.valid('param').bundleId, c.req.valid('json')))))
  .delete('/bundles/:bundleId', apiValidator('param', PlatformBundleParamsSchema), async c =>
    c.json(SystemSettingsOverviewSchema.parse(await channels.deleteBundle(await requireAuthActor(c, accounts), c.req.valid('param').bundleId))))
  .get('/', async c => c.json(SystemSettingsOverviewSchema.parse(await channels.overview(await requireAuthActor(c, accounts)))))
  .post('/:provider/channels', apiValidator('param', SystemProviderParamsSchema), apiValidator('json', CreatePlatformChannelSchema), async c =>
    c.json(SystemSettingsOverviewSchema.parse(await channels.createChannel(await requireAuthActor(c, accounts), c.req.valid('param').provider, c.req.valid('json'))), 201))
  .put('/:provider/routes', apiValidator('param', SystemProviderParamsSchema), apiValidator('json', SavePlatformModelRouteSchema), async c =>
    c.json(SystemSettingsOverviewSchema.parse(await channels.saveModelRoute(await requireAuthActor(c, accounts), c.req.valid('param').provider, c.req.valid('json')))))
  .put('/:provider', apiValidator('param', SystemProviderParamsSchema), apiValidator('json', SaveSystemProviderSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.save(actor, c.req.valid('param').provider, c.req.valid('json'))
    return c.json(SystemSettingsOverviewSchema.parse(await channels.overview(actor)))
  })
  .delete('/:provider', apiValidator('param', SystemProviderParamsSchema), apiValidator('json', ResetSystemProviderSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.reset(actor, c.req.valid('param').provider, c.req.valid('json').expectedRevision)
    return c.json(SystemSettingsOverviewSchema.parse(await channels.overview(actor)))
  })
