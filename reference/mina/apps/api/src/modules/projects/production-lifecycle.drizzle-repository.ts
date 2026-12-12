/**
 * Atomically retires project- and episode-owned production data without deleting retained history or
 * media. Reference-video caches (stills, clips, proxies) are derived, not retained: they go to the
 * trash with the references that own them.
 */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import {
  chatThreads,
  collaborationInvites,
  episodeAssets,
  episodeReferences,
  episodes,
  generationProfiles,
  mediaObjects,
  projectCollaborators,
  projectWorkflows,
  projects,
  scriptBatches,
  storyAssetImages,
  storyAssets,
  storyAssetVariants,
  storyAssetVoices,
  storyDocuments,
  styleProfiles,
  workflowCollaborators,
  workflows,
} from '../../db/schema'
import type { ProductionLifecycleRepository } from './production-lifecycle.repository'

export class DrizzleProductionLifecycleRepository implements ProductionLifecycleRepository {
  constructor(private readonly db: MinaDbClient) {}

  async deleteEpisode(input: {
    accountId: string
    episodeId: string
    timestamp: string
  }): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [episode] = await tx
        .select({ projectId: episodes.projectId, workflowId: episodes.workflowId })
        .from(episodes)
        .where(and(
          eq(episodes.id, input.episodeId),
          eq(episodes.accountId, input.accountId),
          isNull(episodes.deletedAt),
        ))
        .for('update')
        .limit(1)
      if (!episode) return false

      const deletedAt = new Date(input.timestamp)
      await tx.update(storyDocuments).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(storyDocuments.accountId, input.accountId),
        eq(storyDocuments.episodeId, input.episodeId),
        isNull(storyDocuments.deletedAt),
      ))
      await tx.delete(episodeAssets).where(and(
        eq(episodeAssets.accountId, input.accountId),
        eq(episodeAssets.episodeId, input.episodeId),
      ))
      // The episode's reference films and what was cut from them (sheets, proxies, clips) go with it.
      const referenceRows = await tx.delete(episodeReferences).where(and(
        eq(episodeReferences.accountId, input.accountId),
        eq(episodeReferences.episodeId, input.episodeId),
      )).returning({ id: episodeReferences.id })
      if (referenceRows.length > 0) {
        await tx.update(mediaObjects).set({ deletedAt, deleteOrigin: 'system', status: 'deleted', restorableUntil: null, updatedAt: deletedAt }).where(and(
          eq(mediaObjects.accountId, input.accountId),
          eq(mediaObjects.origin, 'system_generated'),
          isNull(mediaObjects.deletedAt),
          inArray(sql<string>`${mediaObjects.metadata}->>'referenceId'`, referenceRows.map(row => row.id)),
        ))
      }
      await tx.update(episodes).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(episodes.id, input.episodeId),
        eq(episodes.accountId, input.accountId),
        isNull(episodes.deletedAt),
      ))
      await tx.update(chatThreads).set({ status: 'archived', updatedAt: deletedAt }).where(and(
        eq(chatThreads.accountId, input.accountId),
        eq(chatThreads.workflowId, episode.workflowId),
        eq(chatThreads.status, 'active'),
      ))
      await tx.update(collaborationInvites).set({ revokedAt: deletedAt, updatedAt: deletedAt }).where(and(
        eq(collaborationInvites.accountId, input.accountId),
        eq(collaborationInvites.resourceType, 'workflow'),
        eq(collaborationInvites.resourceId, episode.workflowId),
        isNull(collaborationInvites.revokedAt),
      ))
      await tx.delete(workflowCollaborators).where(eq(workflowCollaborators.workflowId, episode.workflowId))
      await tx.delete(projectWorkflows).where(and(
        eq(projectWorkflows.projectId, episode.projectId),
        eq(projectWorkflows.workflowId, episode.workflowId),
      ))
      await tx.update(workflows).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(workflows.id, episode.workflowId),
        eq(workflows.accountId, input.accountId),
        isNull(workflows.deletedAt),
      ))
      return true
    })
  }

  async deleteProject(input: {
    accountId: string
    projectId: string
    timestamp: string
  }): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [project] = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(
          eq(projects.id, input.projectId),
          eq(projects.accountId, input.accountId),
          isNull(projects.deletedAt),
        ))
        .for('update')
        .limit(1)
      if (!project) return false

      const workflowRows = await tx.select({ id: projectWorkflows.workflowId }).from(projectWorkflows)
        .where(eq(projectWorkflows.projectId, input.projectId))
      const episodeRows = await tx.select({ id: episodes.id }).from(episodes).where(and(
        eq(episodes.accountId, input.accountId),
        eq(episodes.projectId, input.projectId),
      ))
      const assetRows = await tx.select({ id: storyAssets.id }).from(storyAssets).where(and(
        eq(storyAssets.accountId, input.accountId),
        eq(storyAssets.scopeType, 'project'),
        eq(storyAssets.scopeId, input.projectId),
      ))
      const workflowIds = workflowRows.map((row) => row.id)
      const episodeIds = episodeRows.map((row) => row.id)
      const assetIds = assetRows.map((row) => row.id)
      const deletedAt = new Date(input.timestamp)

      if (episodeIds.length > 0) {
        await tx.delete(episodeAssets).where(and(
          eq(episodeAssets.accountId, input.accountId),
          inArray(episodeAssets.episodeId, episodeIds),
        ))
      }
      if (assetIds.length > 0) {
        await tx.update(storyAssetImages).set({ deletedAt, updatedAt: deletedAt }).where(and(
          eq(storyAssetImages.accountId, input.accountId),
          inArray(storyAssetImages.storyAssetId, assetIds),
          isNull(storyAssetImages.deletedAt),
        ))
        await tx.update(storyAssetVoices).set({ deletedAt, updatedAt: deletedAt }).where(and(
          eq(storyAssetVoices.accountId, input.accountId),
          inArray(storyAssetVoices.storyAssetId, assetIds),
          isNull(storyAssetVoices.deletedAt),
        ))
        await tx.update(storyAssetVariants).set({ deletedAt, updatedAt: deletedAt }).where(and(
          eq(storyAssetVariants.accountId, input.accountId),
          inArray(storyAssetVariants.storyAssetId, assetIds),
          isNull(storyAssetVariants.deletedAt),
        ))
      }
      await tx.update(storyAssets).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(storyAssets.accountId, input.accountId),
        eq(storyAssets.scopeType, 'project'),
        eq(storyAssets.scopeId, input.projectId),
        isNull(storyAssets.deletedAt),
      ))
      await tx.update(storyDocuments).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(storyDocuments.accountId, input.accountId),
        eq(storyDocuments.scopeType, 'project'),
        eq(storyDocuments.scopeId, input.projectId),
        isNull(storyDocuments.deletedAt),
      ))
      await tx.update(scriptBatches).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(scriptBatches.accountId, input.accountId),
        eq(scriptBatches.projectId, input.projectId),
        isNull(scriptBatches.deletedAt),
      ))
      await tx.update(episodes).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(episodes.accountId, input.accountId),
        eq(episodes.projectId, input.projectId),
        isNull(episodes.deletedAt),
      ))
      const referenceRows = await tx.delete(episodeReferences).where(and(
        eq(episodeReferences.accountId, input.accountId),
        eq(episodeReferences.projectId, input.projectId),
      )).returning({ id: episodeReferences.id })
      if (referenceRows.length > 0) {
        await tx.update(mediaObjects).set({ deletedAt, deleteOrigin: 'system', status: 'deleted', restorableUntil: null, updatedAt: deletedAt }).where(and(
          eq(mediaObjects.accountId, input.accountId),
          eq(mediaObjects.origin, 'system_generated'),
          isNull(mediaObjects.deletedAt),
          inArray(sql<string>`${mediaObjects.metadata}->>'referenceId'`, referenceRows.map(row => row.id)),
        ))
      }
      await tx.delete(styleProfiles).where(and(
        eq(styleProfiles.accountId, input.accountId),
        eq(styleProfiles.scopeType, 'project'),
        eq(styleProfiles.scopeId, input.projectId),
      ))
      await tx.delete(generationProfiles).where(and(
        eq(generationProfiles.accountId, input.accountId),
        eq(generationProfiles.projectId, input.projectId),
      ))
      if (workflowIds.length > 0) {
        await tx.delete(generationProfiles).where(and(
          eq(generationProfiles.accountId, input.accountId),
          inArray(generationProfiles.workflowId, workflowIds),
        ))
      }

      const threadOwner = workflowIds.length > 0
        ? or(eq(chatThreads.projectId, input.projectId), inArray(chatThreads.workflowId, workflowIds))
        : eq(chatThreads.projectId, input.projectId)
      await tx.update(chatThreads).set({ status: 'archived', updatedAt: deletedAt }).where(and(
        eq(chatThreads.accountId, input.accountId),
        eq(chatThreads.status, 'active'),
        threadOwner,
      ))

      const inviteOwner = workflowIds.length > 0
        ? or(
            and(
              eq(collaborationInvites.resourceType, 'project'),
              eq(collaborationInvites.resourceId, input.projectId),
            ),
            and(
              eq(collaborationInvites.resourceType, 'workflow'),
              inArray(collaborationInvites.resourceId, workflowIds),
            ),
          )
        : and(
            eq(collaborationInvites.resourceType, 'project'),
            eq(collaborationInvites.resourceId, input.projectId),
          )
      await tx.update(collaborationInvites).set({ revokedAt: deletedAt, updatedAt: deletedAt }).where(and(
        eq(collaborationInvites.accountId, input.accountId),
        isNull(collaborationInvites.revokedAt),
        inviteOwner,
      ))
      await tx.delete(projectCollaborators).where(eq(projectCollaborators.projectId, input.projectId))
      if (workflowIds.length > 0) {
        await tx.delete(workflowCollaborators).where(inArray(workflowCollaborators.workflowId, workflowIds))
        await tx.update(workflows).set({ deletedAt, updatedAt: deletedAt }).where(and(
          eq(workflows.accountId, input.accountId),
          inArray(workflows.id, workflowIds),
          isNull(workflows.deletedAt),
        ))
      }
      await tx.delete(projectWorkflows).where(eq(projectWorkflows.projectId, input.projectId))
      await tx.update(projects).set({ deletedAt, updatedAt: deletedAt }).where(and(
        eq(projects.id, input.projectId),
        eq(projects.accountId, input.accountId),
        isNull(projects.deletedAt),
      ))
      return true
    })
  }
}
