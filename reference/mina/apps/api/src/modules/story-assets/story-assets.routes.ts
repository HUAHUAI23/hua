import {
  AssetScopeResponseSchema,
  BindStoryAssetImageRequestSchema,
  BindStoryAssetVoiceRequestSchema,
  CreateStoryAssetVariantRequestSchema,
  CreateStoryAssetRequestSchema,
  DeleteStoryAssetResponseSchema,
  ListStoryAssetsQuerySchema,
  MergeStoryAssetsRequestSchema,
  MergeStoryAssetsResponseSchema,
  MoveWorkflowStoryAssetsRequestSchema,
  MoveWorkflowStoryAssetsResponseSchema,
  ProjectStoryAssetsParamsSchema,
  StoryAssetImageCandidatesResponseSchema,
  StoryAssetImageParamsSchema,
  StoryAssetListResponseSchema,
  StoryAssetParamsSchema,
  StoryAssetResponseSchema,
  StoryAssetVoiceParamsSchema,
  StoryAssetVariantParamsSchema,
  UpdateStoryAssetImageRequestSchema,
  UpdateStoryAssetProductionRecipeRequestSchema,
  UpdateStoryAssetRequestSchema,
  UpdateStoryAssetVariantRequestSchema,
  WorkflowStoryAssetsParamsSchema,
} from '@mina/contracts/modules/story-assets'
import { Hono } from 'hono'
import { z } from 'zod'

import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { StoryAssetsService } from './story-assets.service'
import type { StoryAssetImageSyncService } from './story-asset-image-sync.service'
import { HttpError } from '../../lib/http/http-error'

const StoryAssetCandidateParamsSchema = z.object({ id: z.string().trim().min(1).max(200), candidateId: z.string().trim().regex(/^\d{1,18}(?:\.[1-9]\d{0,5})?$/) })

export const createStoryAssetsRoutes = (
  storyAssetsService: StoryAssetsService,
  accountsService: AccountsService,
  /** Rendered images that wait as candidates, and adopting one (docs/design/agent-plaza/12). */
  imageCandidates?: Pick<StoryAssetImageSyncService, 'candidates' | 'adopt'> & Partial<Pick<StoryAssetImageSyncService, 'retrySync' | 'dismiss'>>,
): Hono =>
  new Hono()
    .get('/story-assets/:id/candidates', apiValidator('param', StoryAssetParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const asset = await storyAssetsService.getAsset(actor.accountId, c.req.valid('param').id)
      const items = imageCandidates ? await imageCandidates.candidates(actor.accountId, asset.variants.map(variant => variant.id)) : []
      return c.json(StoryAssetImageCandidatesResponseSchema.parse({ items }))
    })
    .post('/story-assets/:id/candidates/:candidateId/dismiss', apiValidator('param', StoryAssetCandidateParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id, candidateId } = c.req.valid('param')
      if (!await imageCandidates?.dismiss?.(actor.accountId, id, candidateId))
        throw new HttpError(409, 'STORY_ASSET_SYNC_CHANGED', 'This candidate is no longer available.')
      return c.json({ accepted: true })
    })
    .post('/story-assets/:id/candidates/:candidateId/retry', apiValidator('param', StoryAssetCandidateParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id, candidateId } = c.req.valid('param')
      await storyAssetsService.getAsset(actor.accountId, id)
      if (!await imageCandidates?.retrySync?.(actor.accountId, id, candidateId)) {
        throw new HttpError(409, 'STORY_ASSET_SYNC_CHANGED', 'This image is no longer waiting for a sync retry.')
      }
      return c.json({ accepted: true }, 202)
    })
    .post('/story-assets/:id/candidates/:candidateId/adopt', apiValidator('param', StoryAssetCandidateParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id, candidateId } = c.req.valid('param')
      const asset = await storyAssetsService.getAsset(actor.accountId, id)
      // Only a candidate of this asset's own states is adopted through it.
      const own = imageCandidates ? (await imageCandidates.candidates(actor.accountId, asset.variants.map(variant => variant.id))).some(item => item.id === candidateId) : false
      if (!imageCandidates || !own || !await imageCandidates.adopt(actor.accountId, candidateId)) throw new HttpError(404, 'STORY_ASSET_CANDIDATE_NOT_FOUND', {
        fallbackMessage: 'This candidate image is no longer available.', messageKey: 'api_error_story_asset_candidate_not_found' })
      return c.json(StoryAssetResponseSchema.parse({ item: await storyAssetsService.getAsset(actor.accountId, id) }))
    })
    .get(
      '/projects/:projectId/story-assets',
      apiValidator('param', ProjectStoryAssetsParamsSchema),
      apiValidator('query', ListStoryAssetsQuerySchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { projectId } = c.req.valid('param')
        return c.json(StoryAssetListResponseSchema.parse(
          await storyAssetsService.listAssets(actor.accountId, { id: projectId, type: 'project' }, c.req.valid('query')),
        ))
      },
    )
    .post(
      '/projects/:projectId/story-assets',
      apiValidator('param', ProjectStoryAssetsParamsSchema),
      apiValidator('json', CreateStoryAssetRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { projectId } = c.req.valid('param')
        return c.json(
          StoryAssetResponseSchema.parse({
            item: await storyAssetsService.createAsset(actor.accountId, actor.userId, { id: projectId, type: 'project' }, c.req.valid('json')),
          }),
          201,
        )
      },
    )
    .get(
      '/workflows/:workflowId/story-assets',
      apiValidator('param', WorkflowStoryAssetsParamsSchema),
      apiValidator('query', ListStoryAssetsQuerySchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { workflowId } = c.req.valid('param')
        return c.json(StoryAssetListResponseSchema.parse(
          await storyAssetsService.listAssets(actor.accountId, { id: workflowId, type: 'workflow' }, c.req.valid('query')),
        ))
      },
    )
    .post(
      '/workflows/:workflowId/story-assets',
      apiValidator('param', WorkflowStoryAssetsParamsSchema),
      apiValidator('json', CreateStoryAssetRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { workflowId } = c.req.valid('param')
        return c.json(
          StoryAssetResponseSchema.parse({
            item: await storyAssetsService.createAsset(actor.accountId, actor.userId, { id: workflowId, type: 'workflow' }, c.req.valid('json')),
          }),
          201,
        )
      },
    )
    .get(
      '/workflows/:workflowId/asset-scope',
      apiValidator('param', WorkflowStoryAssetsParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { workflowId } = c.req.valid('param')
        return c.json(AssetScopeResponseSchema.parse({
          scope: await storyAssetsService.resolveWorkflowScope(actor.accountId, workflowId),
        }))
      },
    )
    .post(
      '/workflows/:workflowId/story-assets/move-to-project',
      apiValidator('param', WorkflowStoryAssetsParamsSchema),
      apiValidator('json', MoveWorkflowStoryAssetsRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { workflowId } = c.req.valid('param')
        const { projectId } = c.req.valid('json')
        return c.json(MoveWorkflowStoryAssetsResponseSchema.parse(
          await storyAssetsService.moveWorkflowAssetsToProject(actor.accountId, workflowId, projectId),
        ))
      },
    )
    .get('/story-assets/:id', apiValidator('param', StoryAssetParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      return c.json(StoryAssetResponseSchema.parse({ item: await storyAssetsService.getAsset(actor.accountId, id) }))
    })
    .patch(
      '/story-assets/:id',
      apiValidator('param', StoryAssetParamsSchema),
      apiValidator('json', UpdateStoryAssetRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        return c.json(StoryAssetResponseSchema.parse({
          item: await storyAssetsService.updateAsset(actor.accountId, id, c.req.valid('json')),
        }))
      },
    )
    .post(
      '/story-assets/:id/merge',
      apiValidator('param', StoryAssetParamsSchema),
      apiValidator('json', MergeStoryAssetsRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const { sourceAssetId } = c.req.valid('json')
        return c.json(MergeStoryAssetsResponseSchema.parse(
          await storyAssetsService.mergeAssets(actor.accountId, id, sourceAssetId),
        ))
      },
    )
    .patch(
      '/story-assets/:id/production-recipe',
      apiValidator('param', StoryAssetParamsSchema),
      apiValidator('json', UpdateStoryAssetProductionRecipeRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const { recipe, variantId, renderKey } = c.req.valid('json')
        return c.json(StoryAssetResponseSchema.parse({
          item: await storyAssetsService.updateProductionRecipe(actor.accountId, id, recipe, variantId, renderKey),
        }))
      },
    )
    .delete('/story-assets/:id', apiValidator('param', StoryAssetParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      await storyAssetsService.deleteAsset(actor.accountId, id)
      return c.json(DeleteStoryAssetResponseSchema.parse({ success: true }))
    })
    .post(
      '/story-assets/:id/images',
      apiValidator('param', StoryAssetParamsSchema),
      apiValidator('json', BindStoryAssetImageRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        return c.json(
          StoryAssetResponseSchema.parse({
            item: await storyAssetsService.bindImage(actor.accountId, id, c.req.valid('json')),
          }),
          201,
        )
      },
    )
    .post(
      '/story-assets/:id/variants',
      apiValidator('param', StoryAssetParamsSchema),
      apiValidator('json', CreateStoryAssetVariantRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        return c.json(
          StoryAssetResponseSchema.parse({
            item: await storyAssetsService.createVariant(actor.accountId, id, c.req.valid('json')),
          }),
          201,
        )
      },
    )
    .patch(
      '/story-asset-variants/:id',
      apiValidator('param', StoryAssetVariantParamsSchema),
      apiValidator('json', UpdateStoryAssetVariantRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        return c.json(StoryAssetResponseSchema.parse({
          item: await storyAssetsService.updateVariant(actor.accountId, id, c.req.valid('json')),
        }))
      },
    )
    .delete(
      '/story-asset-variants/:id',
      apiValidator('param', StoryAssetVariantParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        await storyAssetsService.deleteVariant(actor.accountId, id)
        return c.json(DeleteStoryAssetResponseSchema.parse({ success: true }))
      },
    )
    .patch(
      '/story-assets/:id/images/:imageId',
      apiValidator('param', StoryAssetImageParamsSchema),
      apiValidator('json', UpdateStoryAssetImageRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id, imageId } = c.req.valid('param')
        return c.json(StoryAssetResponseSchema.parse({
          item: await storyAssetsService.updateImage(actor.accountId, id, imageId, c.req.valid('json')),
        }))
      },
    )
    .delete('/story-assets/:id/images/:imageId', apiValidator('param', StoryAssetImageParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id, imageId } = c.req.valid('param')
      await storyAssetsService.deleteImage(actor.accountId, id, imageId)
      return c.json(DeleteStoryAssetResponseSchema.parse({ success: true }))
    })
    .post(
      '/story-assets/:id/voices',
      apiValidator('param', StoryAssetParamsSchema),
      apiValidator('json', BindStoryAssetVoiceRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        return c.json(
          StoryAssetResponseSchema.parse({
            item: await storyAssetsService.bindVoice(actor.accountId, id, c.req.valid('json')),
          }),
          201,
        )
      },
    )
    .delete('/story-assets/:id/voices/:voiceId', apiValidator('param', StoryAssetVoiceParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id, voiceId } = c.req.valid('param')
      await storyAssetsService.deleteVoice(actor.accountId, id, voiceId)
      return c.json(DeleteStoryAssetResponseSchema.parse({ success: true }))
    })
