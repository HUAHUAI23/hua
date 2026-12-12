import type { EpisodeAssetItem, EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'

import { HttpError } from '../../lib/http/http-error'
import {
  NoopStoryAssetWorkflowEventPublisher,
  type StoryAssetWorkflowEventPublisher,
} from '../story-assets/story-asset-workflow-event-publisher'
import type { StoryAssetsRepository } from '../story-assets/story-assets.repository'
import type { SeriesRepository } from './series.repository'

const nowIso = (): string => new Date().toISOString()

export class EpisodeAssetsService {
  constructor(
    private readonly series: SeriesRepository,
    private readonly storyAssets: StoryAssetsRepository,
    private readonly eventPublisher: StoryAssetWorkflowEventPublisher = new NoopStoryAssetWorkflowEventPublisher(),
  ) {}

  /** The episode's usage membership joined with full asset records. */
  async listForEpisode(accountId: string, episodeId: string): Promise<EpisodeAssetItem[]> {
    await this.requireEpisode(accountId, episodeId)
    const links = await this.series.listLinks(accountId, episodeId)
    if (links.length === 0) {
      return []
    }
    const assets = await this.storyAssets.hydrateAssets({
      accountId,
      assetIds: links.map((link) => link.storyAssetId),
    })
    const assetsById = new Map(assets.map((asset) => [asset.id, asset]))
    const items: EpisodeAssetItem[] = []
    for (const link of links) {
      const asset = assetsById.get(link.storyAssetId)
      if (asset) {
        items.push({
          asset,
          source: link.source,
          ...(link.usages ? { usages: link.usages } : {}),
        })
      }
    }
    return items
  }

  /**
   * Just the membership ids. Chains narrowing their asset index to one
   * episode need identity, not the hydrated records the workbench list
   * renders.
   */
  async listAssetIdsForEpisode(accountId: string, episodeId: string): Promise<string[]> {
    const links = await this.listLinksForEpisode(accountId, episodeId)
    return links.map((link) => link.storyAssetId)
  }

  async listLinksForEpisode(accountId: string, episodeId: string) {
    return this.series.listLinks(accountId, episodeId)
  }

  async addManualLink(accountId: string, episodeId: string, storyAssetId: string): Promise<void> {
    const episode = await this.requireEpisode(accountId, episodeId)
    const [asset] = await this.storyAssets.hydrateAssets({ accountId, assetIds: [storyAssetId] })
    if (!asset) {
      throw new HttpError(404, 'STORY_ASSET_NOT_FOUND', {
        fallbackMessage: 'Story asset not found.',
      })
    }
    // Membership only makes sense inside the episode's own asset scope.
    if (asset.scope.type !== 'project' || asset.scope.id !== episode.projectId) {
      throw new HttpError(404, 'STORY_ASSET_NOT_FOUND', {
        fallbackMessage: 'Story asset does not belong to this project.',
      })
    }
    await this.series.upsertLinks({
      accountId,
      episodeId,
      links: [{ source: 'manual', storyAssetId }],
      timestamp: nowIso(),
    })
    await this.publishMembershipChanged(accountId, episode.projectId, storyAssetId)
  }

  async removeLink(accountId: string, episodeId: string, storyAssetId: string): Promise<void> {
    const episode = await this.requireEpisode(accountId, episodeId)
    const removed = await this.series.removeLink(accountId, episodeId, storyAssetId)
    if (!removed) {
      throw new HttpError(404, 'EPISODE_ASSET_LINK_NOT_FOUND', {
        fallbackMessage: 'This asset is not linked to the episode.',
      })
    }
    await this.publishMembershipChanged(accountId, episode.projectId, storyAssetId)
  }

  async recordUsages(accountId: string, episodeId: string, storyAssetId: string, usages: EpisodeAssetUsage[], replace = false): Promise<void> {
    const episode = await this.requireEpisode(accountId, episodeId)
    const [asset] = await this.storyAssets.hydrateAssets({ accountId, assetIds: [storyAssetId] })
    if (!asset || asset.scope.type !== 'project' || asset.scope.id !== episode.projectId ||
      usages.some(usage => !asset.variants.some(variant => variant.id === usage.variantId))) {
      throw new HttpError(422, 'EPISODE_ASSET_USAGE_INVALID', { fallbackMessage: 'Every usage must reference a state of this episode asset.' })
    }
    const updated = await this.series.writeLinkUsages({ accountId, episodeId, storyAssetId, usages, replace, timestamp: nowIso() })
    if (!updated) throw new HttpError(404, 'EPISODE_ASSET_LINK_NOT_FOUND', { fallbackMessage: 'This asset is not linked to the episode.' })
    await this.publishMembershipChanged(accountId, episode.projectId, storyAssetId)
  }

  /**
   * Chain path: record every asset an extraction run touched or
   * mentioned as used by the episode. Insert-if-absent, so re-runs and
   * manual links are stable.
   */
  async recordExtractedLinks(accountId: string, episodeId: string, storyAssetIds: string[]): Promise<void> {
    if (storyAssetIds.length === 0) {
      return
    }
    const episode = await this.requireEpisode(accountId, episodeId)
    await this.series.upsertLinks({
      accountId,
      episodeId,
      links: [...new Set(storyAssetIds)].map((storyAssetId) => ({
        source: 'extracted' as const,
        storyAssetId,
      })),
      timestamp: nowIso(),
    })
    await this.publishMembershipChanged(accountId, episode.projectId)
  }

  /**
   * Membership decides which assets an episode reads and which variant it reads them at, so an
   * open studio rail is showing a projection of these rows. They live in the series module rather
   * than in story assets, but they belong to the same project scope, so they ride the same
   * story-asset change event out to every canvas open on that project.
   */
  private async publishMembershipChanged(
    accountId: string,
    projectId: string,
    storyAssetId?: string,
  ): Promise<void> {
    await this.eventPublisher.publishChanged({
      accountId,
      ...(storyAssetId ? { assetId: storyAssetId } : {}),
      scope: { id: projectId, type: 'project' },
    })
  }

  private async requireEpisode(accountId: string, episodeId: string) {
    const episode = await this.series.findEpisode(accountId, episodeId)
    if (!episode) {
      throw new HttpError(404, 'EPISODE_NOT_FOUND', {
        fallbackMessage: 'Episode not found.',
      })
    }
    return episode
  }
}
