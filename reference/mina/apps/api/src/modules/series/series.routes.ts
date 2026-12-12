import {
  CreateEpisodeRequestSchema,
  DeleteEpisodeResponseSchema,
  EpisodeListResponseSchema,
  EpisodeParamsSchema,
  EpisodeResponseSchema,
  ProjectEpisodesParamsSchema,
  UpdateEpisodeRequestSchema,
  EpisodeExportRequestSchema,
  WorkflowEpisodeParamsSchema,
  WorkflowEpisodeResponseSchema,
} from '@mina/contracts/modules/series/episode'
import {
  EpisodeAssetListResponseSchema,
  EpisodeAssetMembershipResponseSchema,
  EpisodeAssetParamsSchema,
  EpisodeAssetUsagesRequestSchema,
} from '@mina/contracts/modules/series/episode-asset'
import {
  ApplyStoryDocumentProposalRequestSchema,
  ApplyStoryDocumentProposalResponseSchema,
  CreateStoryDocumentSchema,
  ListStoryDocumentRevisionsQuerySchema,
  ListStoryDocumentsQuerySchema,
  PinWorkflowStoryboardParamsSchema,
  PinWorkflowStoryboardRequestSchema,
  RejectStoryDocumentProposalRequestSchema,
  RestoreStoryDocumentSchema,
  SaveStoryDocumentSchema,
  StoryDocumentDiffQuerySchema,
  StoryDocumentDiffResponseSchema,
  StoryDocumentHistoryQuerySchema,
  StoryDocumentHistoryResponseSchema,
  StoryDocumentListResponseSchema,
  StoryDocumentParamsSchema,
  StoryDocumentProposalDecisionRequestSchema,
  StoryDocumentProposalParamsSchema,
  StoryDocumentProposalResponseSchema,
  StoryDocumentResponseSchema,
  StoryDocumentRevisionListResponseSchema,
  StoryDocumentVersionParamsSchema,
  StoryDocumentVersionResponseSchema,
} from '@mina/contracts/modules/series/story-document'
import {
  CreateScriptBatchRequestSchema,
  DeleteScriptBatchesResponseSchema,
  ProjectScriptBatchesParamsSchema,
  ScriptBatchListResponseSchema,
  ScriptBatchResponseSchema,
} from '@mina/contracts/modules/series/script-batch'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import type { CollaborationRole } from '@mina/contracts/modules/collaboration'
import { Hono } from 'hono'

import { HttpError } from '../../lib/http/http-error'
import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccessAuthorizer, AccessGrant } from '../collaboration/access-authorizer'
import type { EpisodeAssetsService } from './episode-assets.service'
import type { EpisodesService } from './episodes.service'
import type { StoryDocumentsService } from './story-documents.service'
import type { ScriptBatchesService } from './script-batches.service'
import type { EpisodeExportService } from './episode-export.service'

const episodeNotFound = (): HttpError =>
  new HttpError(404, 'EPISODE_NOT_FOUND', { fallbackMessage: 'Episode not found.' })

const documentNotFound = (): HttpError =>
  new HttpError(404, 'STORY_DOCUMENT_NOT_FOUND', { fallbackMessage: 'Story document not found.' })

/**
 * Series routes own authorization: they resolve the acting user's
 * grant on the owning project/workflow resource and operate the
 * account-scoped services under the grant's owner account, viewer for
 * reads and editor for writes. No access surfaces as 404.
 */
export const createSeriesRoutes = (
  episodesService: EpisodesService,
  storyDocumentsService: StoryDocumentsService,
  scriptBatchesService: ScriptBatchesService,
  episodeAssetsService: EpisodeAssetsService,
  accountsService: AccountsService,
  accessAuthorizer: AccessAuthorizer,
  episodeExportService: EpisodeExportService,
): Hono => {
  const requireScopeRole = (
    userId: string,
    scope: AssetScope,
    role: CollaborationRole,
  ): Promise<AccessGrant> =>
    scope.type === 'project'
      ? accessAuthorizer.requireProjectRole(userId, scope.id, role)
      : accessAuthorizer.requireWorkflowRole(userId, scope.id, role)

  const requireEpisodeRole = async (
    userId: string,
    episodeId: string,
    role: CollaborationRole,
  ): Promise<AccessGrant> => {
    const ref = await episodesService.findEpisodeProjectRef(episodeId)
    if (!ref) {
      throw episodeNotFound()
    }
    return accessAuthorizer.requireProjectRole(userId, ref.projectId, role)
  }

  const requireDocumentRole = async (
    userId: string,
    documentId: string,
    role: CollaborationRole,
  ): Promise<AccessGrant> => {
    const ref = await storyDocumentsService.findDocumentScopeRef(documentId)
    if (!ref) {
      throw documentNotFound()
    }
    return requireScopeRole(userId, ref.scope, role)
  }

  return new Hono()
    .get(
      '/projects/:projectId/script-batches',
      apiValidator('param', ProjectScriptBatchesParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { projectId } = c.req.valid('param')
        const grant = await accessAuthorizer.resolveProjectAccess(actor.userId, projectId)
        return c.json(ScriptBatchListResponseSchema.parse({
          items: await scriptBatchesService.list(grant.ownerAccountId, projectId),
        }))
      },
    )
    .post(
      '/projects/:projectId/script-batches',
      apiValidator('param', ProjectScriptBatchesParamsSchema),
      apiValidator('json', CreateScriptBatchRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { projectId } = c.req.valid('param')
        const payload = c.req.valid('json')
        const grant = await accessAuthorizer.requireProjectRole(actor.userId, projectId, 'editor')
        return c.json(ScriptBatchResponseSchema.parse({
          item: await scriptBatchesService.create(
            grant.ownerAccountId,
            actor.userId,
            projectId,
            payload,
          ),
        }), 201)
      },
    )
    .delete(
      '/projects/:projectId/script-batches',
      apiValidator('param', ProjectScriptBatchesParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { projectId } = c.req.valid('param')
        const grant = await accessAuthorizer.requireProjectRole(actor.userId, projectId, 'editor')
        await scriptBatchesService.clearProject(grant.ownerAccountId, projectId)
        return c.json(DeleteScriptBatchesResponseSchema.parse({ success: true }))
      },
    )
    .get(
      '/projects/:projectId/episodes',
      apiValidator('param', ProjectEpisodesParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { projectId } = c.req.valid('param')
        const grant = await accessAuthorizer.resolveProjectAccess(actor.userId, projectId)
        return c.json(EpisodeListResponseSchema.parse({
          items: await episodesService.listEpisodes(grant.ownerAccountId, projectId),
        }))
      },
    )
    .post(
      '/projects/:projectId/episodes',
      apiValidator('param', ProjectEpisodesParamsSchema),
      apiValidator('json', CreateEpisodeRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { projectId } = c.req.valid('param')
        const grant = await accessAuthorizer.requireProjectRole(actor.userId, projectId, 'editor')
        const episode = await episodesService.createEpisode(
          grant.ownerAccountId,
          actor.userId,
          projectId,
          c.req.valid('json'),
        )
        return c.json(EpisodeResponseSchema.parse({
          item: await episodesService.getEpisode(grant.ownerAccountId, episode.id),
        }), 201)
      },
    )
    // The episode a canvas belongs to, for the canvas header's return
    // affordance. A plain canvas belongs to none: `item: null`, not a 404,
    // so opening any canvas does not log a failed request.
    .get(
      '/workflows/:workflowId/episode',
      apiValidator('param', WorkflowEpisodeParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { workflowId } = c.req.valid('param')
        const grant = await accessAuthorizer.resolveWorkflowAccess(actor.userId, workflowId)
        const episode = await episodesService.findEpisodeByWorkflow(grant.ownerAccountId, workflowId)
        return c.json(WorkflowEpisodeResponseSchema.parse({
          item: episode ? await episodesService.getEpisode(grant.ownerAccountId, episode.id) : null,
        }))
      },
    )
    .get('/episodes/:id', apiValidator('param', EpisodeParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await requireEpisodeRole(actor.userId, id, 'viewer')
      return c.json(EpisodeResponseSchema.parse({
        item: await episodesService.getEpisode(grant.ownerAccountId, id),
      }))
    })
    .patch(
      '/episodes/:id',
      apiValidator('param', EpisodeParamsSchema),
      apiValidator('json', UpdateEpisodeRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const grant = await requireEpisodeRole(actor.userId, id, 'editor')
        await episodesService.updateEpisode(grant.ownerAccountId, id, c.req.valid('json'))
        return c.json(EpisodeResponseSchema.parse({
          item: await episodesService.getEpisode(grant.ownerAccountId, id),
        }))
      },
    )
    .delete('/episodes/:id', apiValidator('param', EpisodeParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await requireEpisodeRole(actor.userId, id, 'editor')
      await episodesService.deleteEpisode(grant.ownerAccountId, id)
      return c.json(DeleteEpisodeResponseSchema.parse({ success: true }))
    })
    .post('/episodes/:id/exports', apiValidator('param', EpisodeParamsSchema), apiValidator('json', EpisodeExportRequestSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await requireEpisodeRole(actor.userId, id, 'viewer')
      const body = await episodeExportService.createZip({ accountId: grant.ownerAccountId, actor, request: c.req.valid('json') })
      return new Response(body, { headers: { 'Content-Disposition': `attachment; filename="episode-${id}.zip"`, 'Content-Type': 'application/zip' } })
    })
    .get('/episodes/:id/assets', apiValidator('param', EpisodeParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await requireEpisodeRole(actor.userId, id, 'viewer')
      return c.json(EpisodeAssetListResponseSchema.parse({
        items: await episodeAssetsService.listForEpisode(grant.ownerAccountId, id),
      }))
    })
    .put(
      '/episodes/:id/assets/:assetId',
      apiValidator('param', EpisodeAssetParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id, assetId } = c.req.valid('param')
        const grant = await requireEpisodeRole(actor.userId, id, 'editor')
        await episodeAssetsService.addManualLink(grant.ownerAccountId, id, assetId)
        return c.json(EpisodeAssetMembershipResponseSchema.parse({ success: true }))
      },
    )
    .delete(
      '/episodes/:id/assets/:assetId',
      apiValidator('param', EpisodeAssetParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id, assetId } = c.req.valid('param')
        const grant = await requireEpisodeRole(actor.userId, id, 'editor')
        await episodeAssetsService.removeLink(grant.ownerAccountId, id, assetId)
        return c.json(EpisodeAssetMembershipResponseSchema.parse({ success: true }))
      },
    )
    .put(
      '/episodes/:id/assets/:assetId/usages',
      apiValidator('param', EpisodeAssetParamsSchema),
      apiValidator('json', EpisodeAssetUsagesRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id, assetId } = c.req.valid('param')
        const grant = await requireEpisodeRole(actor.userId, id, 'editor')
        await episodeAssetsService.recordUsages(grant.ownerAccountId, id, assetId, c.req.valid('json').usages, true)
        return c.json(EpisodeAssetMembershipResponseSchema.parse({ success: true }))
      },
    )
    .post(
      '/workflows/:id/story-documents',
      apiValidator('param', PinWorkflowStoryboardParamsSchema),
      apiValidator('json', PinWorkflowStoryboardRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const payload = c.req.valid('json')
        const grant = await accessAuthorizer.requireWorkflowRole(actor.userId, id, 'editor')
        const scope = await storyDocumentsService.resolveThreadScope(grant.ownerAccountId, { workflowId: id })
        if (!scope) {
          throw new HttpError(400, 'STORY_DOCUMENT_TARGET_INVALID', {
            fallbackMessage: 'This workflow cannot resolve a document scope.',
          })
        }
        return c.json(StoryDocumentResponseSchema.parse({
          item: await storyDocumentsService.createDocument(grant.ownerAccountId, actor.userId, {
            content: payload.content,
            docType: 'storyboard',
            format: 'storyboard',
            scope,
            title: payload.title ?? 'Storyboard',
          }),
        }), 201)
      },
    )
    .get(
      '/story-documents',
      apiValidator('query', ListStoryDocumentsQuerySchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const query = c.req.valid('query')
        const grant = await requireScopeRole(
          actor.userId,
          { id: query.scopeId, type: query.scopeType },
          'viewer',
        )
        return c.json(StoryDocumentListResponseSchema.parse({
          items: await storyDocumentsService.listDocuments(grant.ownerAccountId, query),
        }))
      },
    )
    .post(
      '/story-documents',
      apiValidator('json', CreateStoryDocumentSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const payload = c.req.valid('json')
        const grant = await requireScopeRole(actor.userId, payload.scope, 'editor')
        return c.json(StoryDocumentResponseSchema.parse({
          item: await storyDocumentsService.createDocument(grant.ownerAccountId, actor.userId, payload),
        }), 201)
      },
    )
    .get('/story-documents/:id', apiValidator('param', StoryDocumentParamsSchema), async (c) => {
      const actor = await requireAuthActor(c, accountsService)
      const { id } = c.req.valid('param')
      const grant = await requireDocumentRole(actor.userId, id, 'viewer')
      return c.json(StoryDocumentResponseSchema.parse({
        item: await storyDocumentsService.getDocument(grant.ownerAccountId, id),
      }))
    })
    .put(
      '/story-documents/:id',
      apiValidator('param', StoryDocumentParamsSchema),
      apiValidator('json', SaveStoryDocumentSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const grant = await requireDocumentRole(actor.userId, id, 'editor')
        return c.json(StoryDocumentResponseSchema.parse({
          item: await storyDocumentsService.saveDocument(
            grant.ownerAccountId,
            id,
            c.req.valid('json'),
            actor.userId,
          ),
        }))
      },
    )
    .post(
      '/story-documents/:id/finalize',
      apiValidator('param', StoryDocumentParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const grant = await requireDocumentRole(actor.userId, id, 'editor')
        return c.json(StoryDocumentResponseSchema.parse({
          item: await storyDocumentsService.finalizeDocument(grant.ownerAccountId, id),
        }))
      },
    )
    .get(
      '/story-documents/:id/revisions',
      apiValidator('param', StoryDocumentParamsSchema),
      apiValidator('query', ListStoryDocumentRevisionsQuerySchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const grant = await requireDocumentRole(actor.userId, id, 'viewer')
        return c.json(StoryDocumentRevisionListResponseSchema.parse(
          await storyDocumentsService.listRevisions(grant.ownerAccountId, id, c.req.valid('query')),
        ))
      },
    )
    .get(
      '/story-documents/:id/history',
      apiValidator('param', StoryDocumentParamsSchema),
      apiValidator('query', StoryDocumentHistoryQuerySchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const grant = await requireDocumentRole(actor.userId, id, 'viewer')
        return c.json(StoryDocumentHistoryResponseSchema.parse(
          await storyDocumentsService.listHistory(grant.ownerAccountId, id, c.req.valid('query')),
        ))
      },
    )
    .get(
      '/story-documents/:id/versions/:version',
      apiValidator('param', StoryDocumentVersionParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id, version } = c.req.valid('param')
        const grant = await requireDocumentRole(actor.userId, id, 'viewer')
        return c.json(StoryDocumentVersionResponseSchema.parse({
          item: await storyDocumentsService.getVersion(grant.ownerAccountId, id, version),
        }))
      },
    )
    .get(
      '/story-documents/:id/diff',
      apiValidator('param', StoryDocumentParamsSchema),
      apiValidator('query', StoryDocumentDiffQuerySchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const query = c.req.valid('query')
        const grant = await requireDocumentRole(actor.userId, id, 'viewer')
        return c.json(StoryDocumentDiffResponseSchema.parse({
          item: await storyDocumentsService.getDiff(
            grant.ownerAccountId,
            id,
            query.fromVersion,
            query.toVersion,
          ),
        }))
      },
    )
    .post(
      '/story-documents/:id/restore',
      apiValidator('param', StoryDocumentParamsSchema),
      apiValidator('json', RestoreStoryDocumentSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id } = c.req.valid('param')
        const input = c.req.valid('json')
        const grant = await requireDocumentRole(actor.userId, id, 'editor')
        return c.json(StoryDocumentResponseSchema.parse({
          item: await storyDocumentsService.restoreVersion(
            grant.ownerAccountId,
            id,
            input.sourceVersion,
            input.expectedCurrentVersion,
            actor.userId,
          ),
        }))
      },
    )
    .get(
      '/story-documents/:id/proposals/:proposalId',
      apiValidator('param', StoryDocumentProposalParamsSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id, proposalId } = c.req.valid('param')
        const grant = await requireDocumentRole(actor.userId, id, 'viewer')
        return c.json(StoryDocumentProposalResponseSchema.parse({
          item: await storyDocumentsService.getProposal(grant.ownerAccountId, id, proposalId),
        }))
      },
    )
    .patch(
      '/story-documents/:id/proposals/:proposalId/decisions',
      apiValidator('param', StoryDocumentProposalParamsSchema),
      apiValidator('json', StoryDocumentProposalDecisionRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id, proposalId } = c.req.valid('param')
        const grant = await requireDocumentRole(actor.userId, id, 'editor')
        return c.json(StoryDocumentProposalResponseSchema.parse({
          item: await storyDocumentsService.updateProposalDecisions(
            grant.ownerAccountId,
            id,
            proposalId,
            c.req.valid('json').decisions,
          ),
        }))
      },
    )
    .post(
      '/story-documents/:id/proposals/:proposalId/apply',
      apiValidator('param', StoryDocumentProposalParamsSchema),
      apiValidator('json', ApplyStoryDocumentProposalRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id, proposalId } = c.req.valid('param')
        const input = c.req.valid('json')
        const grant = await requireDocumentRole(actor.userId, id, 'editor')
        return c.json(ApplyStoryDocumentProposalResponseSchema.parse(
          await storyDocumentsService.applyProposal(
            grant.ownerAccountId,
            id,
            proposalId,
            input.expectedCurrentVersion,
            actor.userId,
            input.resolvedContent,
          ),
        ))
      },
    )
    .post(
      '/story-documents/:id/proposals/:proposalId/reject',
      apiValidator('param', StoryDocumentProposalParamsSchema),
      apiValidator('json', RejectStoryDocumentProposalRequestSchema),
      async (c) => {
        const actor = await requireAuthActor(c, accountsService)
        const { id, proposalId } = c.req.valid('param')
        const grant = await requireDocumentRole(actor.userId, id, 'editor')
        return c.json(StoryDocumentProposalResponseSchema.parse({
          item: await storyDocumentsService.rejectProposal(grant.ownerAccountId, id, proposalId),
        }))
      },
    )
}
