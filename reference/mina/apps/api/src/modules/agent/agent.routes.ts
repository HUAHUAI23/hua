import { ChainCatalogResponseSchema } from '@mina/contracts/modules/agent/chain'
import {
  CompilePreflightRequestSchema,
  CompilePreflightResponseSchema,
} from '@mina/contracts/modules/agent/compile-preflight'
import {
  AgentContextSettingsResponseSchema,
  UpsertAgentContextSettingsRequestSchema,
} from '@mina/contracts/modules/agent/context-settings'
import {
  GenerationProfileLayerQuerySchema,
  GenerationProfileLayerResponseSchema,
  GenerationProfileQuerySchema,
  GenerationProfileResponseSchema,
  UpsertGenerationProfileLayerRequestSchema,
  UpsertGenerationProfileRequestSchema,
} from '@mina/contracts/modules/agent/generation-profile'
import { AgentPlanResponseSchema } from '@mina/contracts/modules/agent/plan-graph'
import {
  CreatePromptPackageRequestSchema,
  ImportPromptPackageRequestSchema,
  PromptPackageChainParamsSchema,
  PromptPackageDeleteResponseSchema,
  PromptPackageExportResponseSchema,
  PromptPackageListResponseSchema,
  PromptPackageModuleListResponseSchema,
  PromptPackageParamsSchema,
  PromptPackagePreviewResponseSchema,
  PromptPackageResponseSchema,
  UpdatePromptPackageRequestSchema,
} from '@mina/contracts/modules/agent/prompt-package'
import { AppendPromptModuleSuggestionRequestSchema, ReplacePromptModulesRequestSchema } from '@mina/contracts/modules/agent/prompt-module'
import {
  DeleteStyleProfileResponseSchema,
  StyleProfileResponseSchema,
  StyleHistoryResponseSchema,
  StyleProfileScopeQuerySchema,
  RestoreStyleProfileRequestSchema,
  UpsertStyleProfileRequestSchema,
} from '@mina/contracts/modules/agent/style-profile'
import { getRequestLocale } from '@mina/i18n/server'
import { Hono } from 'hono'
import { z } from 'zod'

import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AgentChainsService } from './services/agent-chains.service'
import type { AgentContextSettingsService } from './services/context-settings.service'
import type { AgentPlansService } from './services/agent-plans.service'
import type { GenerationProfileService } from './services/generation-profile.service'
import type { PromptModulesService } from './services/prompt-modules.service'
import type { StyleProfileService } from './services/style-profile.service'
import type { CompilePreflightService } from './services/compile-preflight.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'

const AgentPlanParamsSchema = z.object({
  planId: z.string().min(1),
})

export const createAgentRoutes = (
  agentChainsService: AgentChainsService,
  agentPlansService: AgentPlansService,
  generationProfileService: GenerationProfileService,
  agentContextSettingsService: AgentContextSettingsService,
  promptModulesService: PromptModulesService,
  styleProfileService: StyleProfileService,
  accountsService: AccountsService,
  accessAuthorizer: AccessAuthorizer,
  compilePreflightService: CompilePreflightService,
): Hono =>
  new Hono()
    .get('/chains', async (c) => {
      await requireAuthActor(c, accountsService)
      return c.json(ChainCatalogResponseSchema.parse(agentChainsService.listCatalog()))
    })
    .post('/compile-preflight', apiValidator('json', CompilePreflightRequestSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const input = c.req.valid('json')
      const grant = await accessAuthorizer.resolveWorkflowAccess(actor.userId, input.workflowId)
      return c.json(CompilePreflightResponseSchema.parse(
        await compilePreflightService.inspect(grant.ownerAccountId, input),
      ))
    })
    .get('/prompt-packages', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(PromptPackageListResponseSchema.parse(await promptModulesService.listPackages(actor.accountId, actor.role === 'admin')))
    })
    .post('/prompt-packages', apiValidator('json', CreatePromptPackageRequestSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(PromptPackageResponseSchema.parse(
        await promptModulesService.createPackage(actor.accountId, c.req.valid('json'), actor.role === 'admin'),
      ), 201)
    })
    .post('/prompt-module-suggestions', apiValidator('json', AppendPromptModuleSuggestionRequestSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(await promptModulesService.appendSuggestion(
        actor.accountId,
        getRequestLocale(c),
        c.req.valid('json'),
      ))
    })
    .post('/prompt-packages/import', apiValidator('json', ImportPromptPackageRequestSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(PromptPackageResponseSchema.parse(
        await promptModulesService.importPackage(actor.accountId, c.req.valid('json')),
      ), 201)
    })
    .patch(
      '/prompt-packages/:packageId',
      apiValidator('param', PromptPackageParamsSchema),
      apiValidator('json', UpdatePromptPackageRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { packageId } = c.req.valid('param')
        return c.json(PromptPackageResponseSchema.parse(
          await promptModulesService.updatePackage(actor.accountId, packageId, c.req.valid('json')),
        ))
      },
    )
    .delete('/prompt-packages/:packageId', apiValidator('param', PromptPackageParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { packageId } = c.req.valid('param')
      return c.json(PromptPackageDeleteResponseSchema.parse(
        await promptModulesService.deletePackage(actor.accountId, packageId),
      ))
    })
    .post('/prompt-packages/:packageId/deactivate', apiValidator('param', PromptPackageParamsSchema), async c => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(await promptModulesService.deactivatePackage(actor.accountId, c.req.valid('param').packageId))
    })
    .post('/prompt-packages/:packageId/activate', apiValidator('param', PromptPackageParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { packageId } = c.req.valid('param')
      return c.json(PromptPackageResponseSchema.parse(
        await promptModulesService.activatePackage(actor.accountId, packageId),
      ))
    })
    .get('/prompt-packages/:packageId/export', apiValidator('param', PromptPackageParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { packageId } = c.req.valid('param')
      return c.json(PromptPackageExportResponseSchema.parse(await promptModulesService.exportPackage(actor.accountId, packageId, actor.role === 'admin')))
    })
    .get(
      '/prompt-packages/:packageId/chains/:chainKey/prompt-modules',
      apiValidator('param', PromptPackageChainParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { chainKey, packageId } = c.req.valid('param')
        return c.json(PromptPackageModuleListResponseSchema.parse(
          await promptModulesService.listPackageModules(actor.accountId, packageId, chainKey, getRequestLocale(c), actor.role === 'admin'),
        ))
      },
    )
    .put(
      '/prompt-packages/:packageId/chains/:chainKey/prompt-modules',
      apiValidator('param', PromptPackageChainParamsSchema),
      apiValidator('json', ReplacePromptModulesRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { chainKey, packageId } = c.req.valid('param')
        return c.json(PromptPackageModuleListResponseSchema.parse(
          await promptModulesService.replacePackageModules(actor.accountId, packageId, chainKey, getRequestLocale(c), c.req.valid('json')),
        ))
      },
    )
    .get(
      '/prompt-packages/:packageId/chains/:chainKey/prompt-preview',
      apiValidator('param', PromptPackageChainParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { chainKey, packageId } = c.req.valid('param')
        return c.json(PromptPackagePreviewResponseSchema.parse(
          await promptModulesService.previewPackage(actor.accountId, packageId, chainKey, getRequestLocale(c), actor.role === 'admin'),
        ))
      },
    )
    .get('/generation-profile', apiValidator('query', GenerationProfileQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(GenerationProfileResponseSchema.parse({
        item: await generationProfileService.resolve(actor.accountId, c.req.valid('query')),
      }))
    })
    .put('/generation-profile', apiValidator('json', UpsertGenerationProfileRequestSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(GenerationProfileResponseSchema.parse({
        item: await generationProfileService.upsert(actor.accountId, c.req.valid('json')),
      }))
    })
    .get('/generation-profile/layer', apiValidator('query', GenerationProfileLayerQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { scopeId, scopeType } = c.req.valid('query')
      return c.json(GenerationProfileLayerResponseSchema.parse(
        await generationProfileService.findLayer(actor.accountId, { id: scopeId, type: scopeType }),
      ))
    })
    .put('/generation-profile/layer', apiValidator('json', UpsertGenerationProfileLayerRequestSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(GenerationProfileLayerResponseSchema.parse(
        await generationProfileService.upsertLayer(actor.accountId, c.req.valid('json')),
      ))
    })
    .get('/context-settings', async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AgentContextSettingsResponseSchema.parse({
        item: await agentContextSettingsService.resolve(actor.accountId, getRequestLocale(c)),
      }))
    })
    .put('/context-settings', apiValidator('json', UpsertAgentContextSettingsRequestSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AgentContextSettingsResponseSchema.parse({
        item: await agentContextSettingsService.upsert(actor.accountId, c.req.valid('json')),
      }))
    })
    .get('/style-profile/history', apiValidator('query', StyleProfileScopeQuerySchema), async c => {
      const actor = await requireAuthActor(c, accountsService)
      const { scopeId, scopeType } = c.req.valid('query')
      return c.json(StyleHistoryResponseSchema.parse({ items: await styleProfileService.history(actor.accountId, { id: scopeId, type: scopeType }) }))
    })
    .get('/style-profile', apiValidator('query', StyleProfileScopeQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { scopeId, scopeType } = c.req.valid('query')
      return c.json(StyleProfileResponseSchema.parse({
        item: await styleProfileService.find(actor.accountId, { id: scopeId, type: scopeType }),
      }))
    })
    .put(
      '/style-profile',
      apiValidator('query', StyleProfileScopeQuerySchema),
      apiValidator('json', UpsertStyleProfileRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { scopeId, scopeType } = c.req.valid('query')
        return c.json(StyleProfileResponseSchema.parse({
          item: await styleProfileService.upsert(actor.accountId, { id: scopeId, type: scopeType }, c.req.valid('json')),
        }))
      },
    )
    .post('/style-profile/restore', apiValidator('query', StyleProfileScopeQuerySchema), apiValidator('json', RestoreStyleProfileRequestSchema), async c => {
      const actor = await requireAuthActor(c, accountsService)
      const { scopeId, scopeType } = c.req.valid('query')
      return c.json(StyleProfileResponseSchema.parse({
        item: await styleProfileService.restore(actor.accountId, { id: scopeId, type: scopeType }, c.req.valid('json').sourceVersion, c.req.valid('json').expectedVersion),
      }))
    })
    .delete('/style-profile', apiValidator('query', StyleProfileScopeQuerySchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { scopeId, scopeType } = c.req.valid('query')
      await styleProfileService.remove(actor.accountId, { id: scopeId, type: scopeType })
      return c.json(DeleteStyleProfileResponseSchema.parse({ success: true }))
    })
    .get('/plans/:planId', apiValidator('param', AgentPlanParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { planId } = c.req.valid('param')
      return c.json(AgentPlanResponseSchema.parse({ item: await agentPlansService.getPlan(actor.accountId, planId) }))
    })
    .post('/plans/:planId/recompile-assets', apiValidator('param', AgentPlanParamsSchema), async c => {
      const actor = await requireAuthActor(c, accountsService)
      return c.json(AgentPlanResponseSchema.parse({ item: await agentPlansService.recompileAssets(actor.accountId, c.req.valid('param').planId, getRequestLocale(c)) }))
    })
