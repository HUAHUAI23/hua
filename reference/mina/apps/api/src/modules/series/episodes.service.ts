import type {
  CreateEpisodeRequest,
  Episode,
  EpisodeBreakdownEpisode,
  EpisodeBreakdownResult,
  EpisodeWithFacts,
  UpdateEpisodeRequest,
} from '@mina/contracts/modules/series/episode'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import { HttpError } from '../../lib/http/http-error'
import type { ProjectRepository } from '../projects/projects.repository'
import type { ProductionLifecycleRepository } from '../projects/production-lifecycle.repository'
import type { SeriesRepository } from './series.repository'
import type { StoryDocumentsService } from './story-documents.service'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

const BREAKDOWN_CHAIN_KEY = 'writing.episode_breakdown' as const
const MAX_CANVAS_NAME_CHARS = 120

/**
 * Narrow port for creating an episode's empty canvas inside the
 * project. Wired from the workflows + projects services in app
 * composition so this module does not depend on their full surface.
 */
export interface EpisodeCanvasFactory {
  createEpisodeCanvas(accountId: string, projectId: string, name: string, idempotencyKey?: string): Promise<{ workflowId: string }>
  renameEpisodeCanvas(accountId: string, workflowId: string, name: string): Promise<void>
}

export interface ApplyBreakdownInput {
  accountId: string
  episodes: EpisodeBreakdownEpisode[]
  projectId: string
  scriptBatchId?: string
  expectedDocumentVersion?: number
  /** Internal adoption path, after the producer reviews the exact draft version. */
  confirmDraft?: boolean
  source?: {
    runId?: string
    attempt?: number
    messageId?: string
    threadId?: string
  }
  userId?: string
}

export class EpisodesService {
  constructor(
    private readonly series: SeriesRepository,
    private readonly projects: ProjectRepository,
    private readonly storyDocuments: StoryDocumentsService,
    private readonly canvasFactory: EpisodeCanvasFactory,
    private readonly productionLifecycle: ProductionLifecycleRepository,
  ) {}

  withRepository(series: SeriesRepository): EpisodesService {
    return new EpisodesService(series, this.projects, this.storyDocuments.withRepository(series), this.canvasFactory, this.productionLifecycle)
  }

  async listEpisodes(accountId: string, projectId: string): Promise<EpisodeWithFacts[]> {
    await this.requireProject(accountId, projectId)
    return this.series.listEpisodesWithFacts(accountId, projectId)
  }

  async getEpisode(accountId: string, episodeId: string): Promise<EpisodeWithFacts> {
    const episode = await this.requireEpisode(accountId, episodeId)
    const withFacts = (await this.series.listEpisodesWithFacts(accountId, episode.projectId))
      .find((item) => item.id === episodeId)
    if (!withFacts) {
      throw this.episodeNotFound()
    }
    return withFacts
  }

  async findEpisodeByWorkflow(accountId: string, workflowId: string): Promise<Episode | undefined> {
    return this.series.findEpisodeByWorkflow(accountId, workflowId)
  }

  async findEpisodeProjectRef(episodeId: string): Promise<{ projectId: string } | undefined> {
    return this.series.findEpisodeProjectRef(episodeId)
  }

  async createEpisode(
    accountId: string,
    userId: string | undefined,
    projectId: string,
    input: CreateEpisodeRequest,
  ): Promise<Episode> {
    await this.requireProject(accountId, projectId)
    return this.series.withStudioWrite({ accountId, projectId }, series => new EpisodesService(series, this.projects,
      this.storyDocuments.withRepository(series), this.canvasFactory, this.productionLifecycle).createEpisodeLocked(accountId, userId, projectId, input))
  }

  private async createEpisodeLocked(accountId: string, userId: string | undefined, projectId: string, input: CreateEpisodeRequest): Promise<Episode> {
    const batches = await this.series.listScriptBatches(accountId, projectId)
    if (batches.some(batch => !batch.endEpisodeNumber || batch.status === 'draft' || batch.status === 'failed')) {
      throw new HttpError(409, 'SCRIPT_BATCH_PREVIOUS_PENDING', { fallbackMessage: 'Finish normalizing pending batches before adding an extra episode, so their reserved numbers remain stable.' })
    }
    const reservedEnd = Math.max(0, ...batches.map(batch => batch.endEpisodeNumber ?? batch.startEpisodeNumber))
    const episodeNumber = input.episodeNumber
      ?? Math.max(await this.series.maxEpisodeNumber(accountId, projectId), reservedEnd) + 1
    if (episodeNumber > 10_000) throw new HttpError(409, 'EPISODE_LIMIT_REACHED', { fallbackMessage: 'The project has reached its episode limit.' })
    const existing = await this.series.findEpisodeByNumber(accountId, projectId, episodeNumber)
    if (existing || batches.some(batch => episodeNumber >= batch.startEpisodeNumber && episodeNumber <= (batch.endEpisodeNumber ?? batch.startEpisodeNumber))) {
      throw new HttpError(409, 'EPISODE_NUMBER_TAKEN', {
        fallbackMessage: 'An episode with this number already exists.',
        params: { episodeNumber },
      })
    }
    const canvas = await this.canvasFactory.createEpisodeCanvas(
      accountId,
      projectId,
      canvasName(episodeNumber, input.title),
    )
    return this.series.createEpisode({
      accountId,
      ...(userId ? { createdByUserId: userId } : {}),
      ...(input.durationTargetSeconds ? { durationTargetSeconds: input.durationTargetSeconds } : {}),
      episodeNumber,
      id: createId('ep'),
      projectId,
      ...(input.synopsis ? { synopsis: input.synopsis } : {}),
      timestamp: nowIso(),
      title: input.title,
      workflowId: canvas.workflowId,
    })
  }

  async updateEpisode(accountId: string, episodeId: string, input: UpdateEpisodeRequest): Promise<Episode> {
    const current = await this.requireEpisode(accountId, episodeId)
    const updated = await this.series.updateEpisode({
      accountId,
      episodeId,
      timestamp: nowIso(),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.synopsis !== undefined ? { synopsis: input.synopsis } : {}),
      ...(input.durationTargetSeconds !== undefined
        ? { durationTargetSeconds: input.durationTargetSeconds }
        : {}),
    })
    if (!updated) {
      throw this.episodeNotFound()
    }
    if (input.title !== undefined && input.title !== current.title) {
      try {
        await this.canvasFactory.renameEpisodeCanvas(
          accountId,
          updated.workflowId,
          canvasName(updated.episodeNumber, updated.title),
        )
      } catch (error) {
        console.warn('Failed to rename episode canvas', { error, episodeId })
      }
    }
    return updated
  }

  /** Atomically retire the episode, its documents/memberships, and its one-to-one canvas. */
  async deleteEpisode(accountId: string, episodeId: string): Promise<void> {
    const deleted = await this.productionLifecycle.deleteEpisode({
      accountId,
      episodeId,
      timestamp: nowIso(),
    })
    if (!deleted) {
      throw this.episodeNotFound()
    }
  }

  /**
   * Apply one breakdown chain result. A breakdown is append-only: an
   * existing episode is never rewritten, because its script, assets,
   * storyboard, and canvas may already be in production.
   */
  async applyBreakdown(input: ApplyBreakdownInput): Promise<EpisodeBreakdownResult> {
    await this.requireProject(input.accountId, input.projectId)
    return this.series.withStudioWrite({
      accountId: input.accountId, projectId: input.projectId,
      ...(input.source?.runId && input.source.attempt !== undefined
        ? { ownership: { runId: input.source.runId, attempt: input.source.attempt } } : {}),
    }, (series) => new EpisodesService(series, this.projects, this.storyDocuments.withRepository(series), this.canvasFactory, this.productionLifecycle)
      .applyBreakdownLocked(input))
  }

  private async applyBreakdownLocked(input: ApplyBreakdownInput): Promise<EpisodeBreakdownResult> {
    if (input.scriptBatchId) {
      const batch = await this.series.findScriptBatch(input.accountId, input.scriptBatchId)
      if (!batch || batch.projectId !== input.projectId) throw new HttpError(404, 'SCRIPT_BATCH_NOT_FOUND', { fallbackMessage: 'Script batch not found.' })
      if (batch.summary?.reviewRequired && batch.status !== 'locked' && !input.confirmDraft) {
        throw new HttpError(409, 'STUDIO_SPLIT_CONFIRMATION_REQUIRED', { fallbackMessage: 'Review and confirm this split draft before creating production episodes.' })
      }
      const document = await this.series.findDocument(input.accountId, { id: input.projectId, type: 'project' }, 'script_batch', undefined, batch.id)
      if (!document || (input.expectedDocumentVersion !== undefined && document.version !== input.expectedDocumentVersion)) {
        throw new HttpError(409, 'STORY_DOCUMENT_VERSION_CONFLICT', { fallbackMessage: 'The script changed during this operation. Review the current version and retry.' })
      }
      if ((batch.status !== 'ready' && batch.status !== 'locked') || !batch.summary?.episodes.length || batch.analysisVersion !== document.version) {
        throw new HttpError(409, 'SCRIPT_BATCH_ANALYSIS_STALE', { fallbackMessage: 'Normalize this version of the script before creating its episodes.' })
      }
      const numbers = [...new Set(input.episodes.map((episode) => episode.episodeNumber))].sort((a, b) => a - b)
      if (numbers.length !== batch.summary.episodes.length || numbers.some((number, index) => number !== batch.startEpisodeNumber + index)
        || numbers.at(-1) !== batch.endEpisodeNumber) throw new HttpError(409, 'SCRIPT_BATCH_RANGE_CHANGED', { fallbackMessage: 'The episode count does not match this batch’s reserved range. Normalize the batch again.' })
      const conflict = (await this.series.listScriptBatches(input.accountId, input.projectId)).find((other) =>
        other.id !== batch.id && (!input.confirmDraft || other.status === 'locked') && other.endEpisodeNumber && other.startEpisodeNumber <= batch.endEpisodeNumber! && other.endEpisodeNumber >= batch.startEpisodeNumber)
      if (conflict) throw new HttpError(409, 'EPISODE_NUMBER_TAKEN', {
        fallbackMessage: 'This batch overlaps another reserved episode range. Review the numbering repair before continuing.',
        params: { batchId: batch.id, conflictingBatchId: conflict.id },
      })
    }
    const scope: AssetScope = { id: input.projectId, type: 'project' }
    const result: EpisodeBreakdownResult = { created: [], skipped: [], updated: [] }
    const seenNumbers = new Set<number>()

    for (const entry of input.episodes) {
      const existing = await this.series.findEpisodeByNumber(input.accountId, input.projectId, entry.episodeNumber)
      if (input.scriptBatchId && existing && existing.scriptBatchId !== input.scriptBatchId) {
        throw new HttpError(409, 'EPISODE_NUMBER_TAKEN', {
          fallbackMessage: 'An episode number in this batch is already owned by another batch.',
          params: { episodeNumber: entry.episodeNumber },
        })
      }
    }

    for (const entry of [...input.episodes].sort((a, b) => a.episodeNumber - b.episodeNumber)) {
      if (seenNumbers.has(entry.episodeNumber)) {
        result.skipped.push({ episodeNumber: entry.episodeNumber, reason: 'duplicate_number' })
        continue
      }
      seenNumbers.add(entry.episodeNumber)

      const existing = await this.series.findEpisodeByNumber(
        input.accountId,
        input.projectId,
        entry.episodeNumber,
      )
      if (!existing) {
        const retired = input.scriptBatchId ? await this.series.countRetiredEpisodes(input.accountId, input.projectId, entry.episodeNumber) : 0
        const canvas = await this.canvasFactory.createEpisodeCanvas(
          input.accountId,
          input.projectId,
          canvasName(entry.episodeNumber, entry.title),
          input.scriptBatchId ? `${input.scriptBatchId}:${entry.episodeNumber}${retired ? `:restored:${retired}` : ''}` : undefined,
        )
        const episode = await this.series.createEpisode({
          accountId: input.accountId,
          ...(input.userId ? { createdByUserId: input.userId } : {}),
          ...(entry.durationTargetSeconds ? { durationTargetSeconds: entry.durationTargetSeconds } : {}),
          episodeNumber: entry.episodeNumber,
          id: createId('ep'),
          projectId: input.projectId,
          ...(input.scriptBatchId ? { scriptBatchId: input.scriptBatchId } : {}),
          ...(entry.synopsis ? { synopsis: entry.synopsis } : {}),
          timestamp: nowIso(),
          title: entry.title,
          workflowId: canvas.workflowId,
        })
        await this.saveEpisodeScript(input, scope, episode.id, entry)
        result.created.push({ episodeNumber: entry.episodeNumber, title: entry.title })
        continue
      }

      // An interrupted attempt may have created the identity but not its script.
      // Fill only the missing document; preserve any existing production edits.
      if (input.scriptBatchId && existing.scriptBatchId === input.scriptBatchId) {
        const document = await this.series.findDocument(input.accountId, scope, 'episode_script', existing.id)
        if (!document) await this.saveEpisodeScript(input, scope, existing.id, entry)
      }
      result.skipped.push({
        episodeNumber: entry.episodeNumber,
        reason: !input.scriptBatchId || existing.scriptBatchId === input.scriptBatchId
          ? 'already_exists'
          : 'number_owned_by_other_batch',
      })
    }
    if (input.scriptBatchId) {
      const timestamp = nowIso()
      await this.series.updateScriptBatch({ accountId: input.accountId, batchId: input.scriptBatchId,
        status: 'locked', lockedAt: timestamp, timestamp })
    }
    return result
  }

  private episodeNotFound(): HttpError {
    return new HttpError(404, 'EPISODE_NOT_FOUND', {
      fallbackMessage: 'Episode not found.',
    })
  }

  private async requireEpisode(accountId: string, episodeId: string): Promise<Episode> {
    const episode = await this.series.findEpisode(accountId, episodeId)
    if (!episode) {
      throw this.episodeNotFound()
    }
    return episode
  }

  private async requireProject(accountId: string, projectId: string): Promise<void> {
    const project = await this.projects.findById(accountId, projectId)
    if (!project) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', {
        fallbackMessage: 'Project not found.',
        messageKey: 'api_error_project_not_found',
      })
    }
  }

  private async saveEpisodeScript(
    input: ApplyBreakdownInput,
    scope: AssetScope,
    episodeId: string,
    entry: EpisodeBreakdownEpisode,
  ): Promise<void> {
    // Only the chain's anchor form leaves scriptText unset, and it is
    // resolved to sliced text before apply; an entry without text has
    // nothing to save.
    if (!entry.scriptText) {
      return
    }
    await this.storyDocuments.saveFromRun({
      accountId: input.accountId,
      content: entry.scriptText,
      scope,
      source: {
        chainKey: BREAKDOWN_CHAIN_KEY,
        ...(input.source?.messageId ? { messageId: input.source.messageId } : {}),
        ...(input.source?.threadId ? { threadId: input.source.threadId } : {}),
      },
      target: { docType: 'episode_script', episodeId },
      title: entry.title,
      ...(input.userId ? { userId: input.userId } : {}),
    })
  }
}

export const canvasName = (episodeNumber: number, title: string): string =>
  `E${episodeNumber} · ${title}`.slice(0, MAX_CANVAS_NAME_CHARS)
