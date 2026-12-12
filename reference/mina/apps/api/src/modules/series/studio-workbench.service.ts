import { StudioOperationSchema, StudioOverviewSchema, type StudioNumberingRepair, type StudioOverview, type StudioSplitConfirmationPreview } from '@mina/contracts/modules/series/studio'
import type { EpisodesService } from './episodes.service'
import { batchSplitPlan, renumberSplitPlan, splitBatchEpisodes } from './script-split-plan'
import type { ChatRepository } from '../chat/chat.repository'
import type { StyleProfileService } from '../agent/services/style-profile.service'
import { HttpError } from '../../lib/http/http-error'
import type { SeriesRepository } from './series.repository'
import type { ScriptBatchesService } from './script-batches.service'
import { numberingConflicts, previewNumbering, renumberHeadings, renumberDefaultEpisodeTitle } from './studio-numbering'
import { studioRunErrorCode } from './studio-operation-record'

export class StudioWorkbenchService {
  constructor(private readonly series: SeriesRepository, private readonly batches: ScriptBatchesService,
    private readonly chat: ChatRepository, private readonly styles: StyleProfileService, private readonly episodes?: EpisodesService) {}

  async overview(accountId: string, projectId: string): Promise<StudioOverview> {
    const [batches, episodes, runs, profile, operations] = await Promise.all([
      this.batches.list(accountId, projectId), this.series.listEpisodesWithFacts(accountId, projectId),
      this.chat.listProjectBatchRuns(accountId, projectId), this.styles.find(accountId, { id: projectId, type: 'project' }),
      this.series.listStudioOperations(accountId, projectId),
    ])
    const hasUsableScript = episodes.some(episode => episode.hasScript)
      || batches.some(batch => (batch.status === 'ready' || batch.status === 'locked') && Boolean(batch.document.content.trim()))
    const hasProducedEpisodes = episodes.some(episode => episode.hasScript)
    const runsById = new Map(runs.map(run => [run.id, run]))
    return StudioOverviewSchema.parse({ projectId, episodeCount: episodes.length, hasUsableScript,
      styleBound: Boolean(profile), canBindStyle: hasUsableScript && hasProducedEpisodes,
      canProduce: hasProducedEpisodes && Boolean(profile), operations: operations.map(op => StudioOperationSchema.parse({ ...op,
        items: op.items.map(item => {
          const run = item.runId ? runsById.get(item.runId) : undefined
          return run && item.errorCode === 'CHAT_OPERATION_FAILED' ? { ...item, errorCode: studioRunErrorCode(run) ?? item.errorCode, errorParams: run.errorParams } : item
        }),
      })),
      batches: batches.map(batch => {
        const run = runs.find(run => run.documentTarget?.batchId === batch.id)
        const analysisCurrent = batch.analysisVersion === batch.document.version && Boolean(batch.summary?.episodes.length)
        const conflictingBatchIds = batch.summary?.reviewRequired && batch.status !== 'locked' ? [] : numberingConflicts(batch, batches.filter(other => !other.summary?.reviewRequired || other.status === 'locked'))
        const busy = run?.status === 'queued' || run?.status === 'running'
        const createdEpisodeCount = episodes.filter(episode => episode.scriptBatchId === batch.id && episode.hasScript).length
        const incomplete = createdEpisodeCount < (batch.summary?.episodes.length ?? 0)
        return { id: batch.id, batchIndex: batch.batchIndex, label: batch.label, status: batch.status,
          contentVersion: batch.document.version, analysisVersion: batch.analysisVersion, analysisCurrent,
          startEpisodeNumber: batch.startEpisodeNumber, endEpisodeNumber: batch.endEpisodeNumber,
          episodeCount: batch.summary?.episodes.length ?? 0,
          createdEpisodeCount,
          conflictingBatchIds, canBreakdown: (batch.status === 'ready' || (batch.status === 'locked' && incomplete)) && analysisCurrent && conflictingBatchIds.length === 0 && !busy,
          ...(run ? { run: { id: run.id, messageId: run.assistantMessageId, threadId: run.threadId,
            kind: run.chainKey === 'writing.episode_breakdown' ? 'breakdown' : (run.runIntent?.mode === 'plan_episodes' || (run.runIntent?.mode === 'append' && run.runIntent.scriptBatch?.preserveSource)) ? 'normalize' : 'edit',
            status: run.status === 'queued' && run.nextRetryAt ? 'retry_wait' : run.status, attempt: run.attemptCount,
            startedAt: run.startedAt, deadlineAt: run.deadlineAt, lastHeartbeatAt: run.updatedAt,
            errorCode: studioRunErrorCode(run),
            errorParams: run.errorParams,
            // Domain messages have already passed the local classifier; provider debug is never exposed here.
            errorMessage: run.errorParams?.domainCode ? run.errorDebugMessage : undefined,
          } } : {}),
        }
      }),
    })
  }

  async previewRepair(accountId: string, projectId: string): Promise<StudioNumberingRepair> {
    const [batches, episodes, runs] = await Promise.all([this.batches.list(accountId, projectId),
      this.series.listEpisodesWithFacts(accountId, projectId), this.chat.listProjectBatchRuns(accountId, projectId)])
    const preview = previewNumbering(projectId, batches, episodes)
    if (runs.some(run => run.status === 'queued' || run.status === 'running')) {
      preview.blockers.push('active_operation'); preview.canApply = false
    }
    return preview
  }

  async applyRepair(accountId: string, projectId: string, input: { fingerprint: string; acknowledgeExistingEpisodeRenumbering: boolean }): Promise<StudioNumberingRepair> {
    return this.series.withStudioWrite({ accountId, projectId }, async series => {
      const scopedBatches = this.batches.withRepository(series)
      const preview = await new StudioWorkbenchService(series, scopedBatches, this.chat, this.styles, this.episodes).previewRepair(accountId, projectId)
      if (preview.fingerprint !== input.fingerprint) throw new HttpError(409, 'STUDIO_REPAIR_STALE', { fallbackMessage: 'The project changed. Review an updated repair preview.' })
      if (!preview.canApply) throw new HttpError(409, 'STUDIO_REPAIR_BLOCKED', { fallbackMessage: 'Resolve the issues listed in the repair preview before applying it.' })
      if (preview.batches.some(batch => batch.changesExistingEpisodes) && !input.acknowledgeExistingEpisodeRenumbering) {
        throw new HttpError(409, 'STUDIO_REPAIR_ACK_REQUIRED', { fallbackMessage: 'Review and acknowledge the episode number changes. Episode and canvas IDs will be preserved.' })
      }
      await this.applyNumbering(series, accountId, projectId, preview.batches)
      return new StudioWorkbenchService(series, scopedBatches, this.chat, this.styles, this.episodes).previewRepair(accountId, projectId)
    })
  }

  private async applyNumbering(series: SeriesRepository, accountId: string, projectId: string, rows: StudioNumberingRepair['batches']): Promise<void> {
      const timestamp = new Date().toISOString()
      const scopedBatches = this.batches.withRepository(series)
      const episodes = await series.listEpisodesWithFacts(accountId, projectId)
      // Move occupied numbers out of the destination range first; all changes commit together.
      const affected = episodes.filter(episode => rows.some(batch => batch.batchId === episode.scriptBatchId && batch.beforeStart !== batch.afterStart))
      for (const [index, episode] of affected.entries()) await series.renumberEpisode(accountId, episode.id, 1_000_000 + index, timestamp, false)
      for (const row of rows) {
        const batch = await scopedBatches.get(accountId, row.batchId)
        const renamed = renumberSplitPlan(batch.document.content, batchSplitPlan(batch), row.afterStart)
        const content = renamed.content
        const saved = await series.replaceContent({ accountId, documentId: batch.document.id, content,
          expectedVersion: row.contentVersion, revisionId: `docrev_${crypto.randomUUID()}`, actorType: 'system',
          changeKind: 'manual', sourceChainKey: null, sourceMessageId: null, sourceRunId: null, sourceThreadId: null, timestamp })
        if (saved.outcome !== 'replaced' && saved.outcome !== 'unchanged') throw new HttpError(409, 'STUDIO_REPAIR_STALE', { fallbackMessage: 'The script changed during numbering repair.' })
        const summary = batch.summary!
        const mapNumber = (text: string) => text.replace(/\bE(\d+)\b/g, (match, number: string) => {
          const index = Number(number) - row.beforeStart
          return index >= 0 && index < summary.episodes.length ? `E${row.afterStart + index}` : match
        })
        let outlineIndex = -1
        const outline = batch.outline.map(entry => {
          if (entry.level === 'episode') outlineIndex++
          const number = row.afterStart + Math.max(0, outlineIndex)
          return { ...entry, anchor: mapNumber(renumberHeadings(entry.anchor, number)),
            title: entry.level === 'episode' ? renumberDefaultEpisodeTitle(entry.title, number) : entry.title }
        })
        await series.updateScriptBatch({ accountId, batchId: batch.id, startEpisodeNumber: row.afterStart, endEpisodeNumber: row.afterEnd,
          analysisVersion: saved.document.version,
          outline,
          summary: { ...summary, splitPlan: renamed.plan, storySummary: mapNumber(summary.storySummary), episodes: summary.episodes.map((episode, index) => ({ ...episode, title: renumberDefaultEpisodeTitle(episode.title, row.afterStart + index), episodeNumber: row.afterStart + index })) }, timestamp })
        for (const episode of affected.filter(episode => episode.scriptBatchId === batch.id)) {
          const episodeNumber = row.afterStart + episode.episodeNumber - row.beforeStart
          const title = renumberDefaultEpisodeTitle(episode.title, episodeNumber)
          if (title !== episode.title) await series.updateEpisode({ accountId, episodeId: episode.id, title, timestamp })
          await series.renumberEpisode(accountId, episode.id, episodeNumber, timestamp)
          const document = await series.findDocument(accountId, { id: projectId, type: 'project' }, 'episode_script', episode.id)
          if (document) await series.replaceContent({ accountId, documentId: document.id,
            title: renumberDefaultEpisodeTitle(document.title, episodeNumber),
            content: renumberHeadings(document.content, episodeNumber, true), expectedVersion: document.version,
            revisionId: `docrev_${crypto.randomUUID()}`, actorType: 'system', changeKind: 'manual', timestamp })
        }
      }
      await scopedBatches.rebuildMasterProjection(accountId, projectId)
  }

  async previewConfirmation(accountId: string, projectId: string, batchId: string): Promise<StudioSplitConfirmationPreview> {
    const [batches, episodes, runs, operations] = await Promise.all([this.batches.list(accountId, projectId),
      this.series.listEpisodesWithFacts(accountId, projectId), this.chat.listProjectBatchRuns(accountId, projectId),
      this.series.listStudioOperations(accountId, projectId)])
    const target = batches.find(batch => batch.id === batchId)
    if (!target) throw new HttpError(404, 'SCRIPT_BATCH_NOT_FOUND', { fallbackMessage: 'Script batch not found.' })
    // Later batches that have not been analyzed have no numbering yet. They do not block
    // adoption unless their place precedes an existing production batch.
    const lastRequired = Math.max(target.batchIndex, ...batches.filter(batch => batch.status === 'locked').map(batch => batch.batchIndex))
    const relevant = batches.filter(batch => batch.batchIndex <= lastRequired || batch.summary?.episodes.length)
    const preview = previewNumbering(projectId, relevant, episodes)
    if (target.analysisVersion !== target.document.version || target.status !== 'ready') preview.blockers.push('draft_not_ready')
    if (runs.some(run => run.documentTarget?.batchId === batchId && (run.status === 'queued' || run.status === 'running'))
      || operations.some(op => ['queued', 'running', 'paused'].includes(op.state)
        && op.items.some(item => item.batchId === batchId && ['queued', 'running'].includes(item.state)))) preview.blockers.push('active_operation')
    // Renumbering a confirmed batch must not race an edit of its source either.
    if (runs.some(run => ['queued', 'running'].includes(run.status) && preview.batches.some(row => row.changesExistingEpisodes && row.batchId === run.documentTarget?.batchId))) preview.blockers.push('active_operation')
    return { ...preview, batchId, version: target.document.version, episodeCount: target.summary?.episodes.length ?? 0,
      canApply: preview.canApply && preview.blockers.length === 0 }
  }

  async confirmSplit(accountId: string, userId: string | undefined, projectId: string, batchId: string,
    input: { expectedVersion: number; fingerprint: string }): Promise<StudioOverview> {
    if (!this.episodes) throw new Error('Episode adoption is not configured.')
    await this.series.withStudioWrite({ accountId, projectId }, async series => {
      const batches = this.batches.withRepository(series)
      const target = await batches.get(accountId, batchId, projectId)
      if (target.status === 'locked' && target.summary?.confirmedDraftVersion === input.expectedVersion) return
      const scoped = new StudioWorkbenchService(series, batches, this.chat, this.styles, this.episodes)
      const preview = await scoped.previewConfirmation(accountId, projectId, batchId)
      if (preview.version !== input.expectedVersion || preview.fingerprint !== input.fingerprint) throw new HttpError(409, 'STUDIO_SPLIT_STALE', { fallbackMessage: 'The split or episode numbering changed. Review the latest draft before confirming.' })
      if (!preview.canApply) throw new HttpError(409, 'STUDIO_SPLIT_NOT_READY', { fallbackMessage: 'Wait for processing to finish and review the latest split draft.' })
      const all = await batches.list(accountId, projectId)
      // Other unconfirmed drafts retain their immutable version and confirmation card.
      const rows = preview.batches.filter(row => row.batchId === batchId || all.some(batch => batch.id === row.batchId && batch.status === 'locked'))
      await scoped.applyNumbering(series, accountId, projectId, rows)
      const adopted = await batches.get(accountId, batchId, projectId)
      await series.updateScriptBatch({ accountId, batchId, timestamp: new Date().toISOString(),
        summary: { ...adopted.summary!, confirmedDraftVersion: input.expectedVersion } })
      const segments = splitBatchEpisodes(adopted)
      await this.episodes!.withRepository(series).applyBreakdown({ accountId, projectId, scriptBatchId: batchId,
        ...(userId ? { userId } : {}), expectedDocumentVersion: adopted.document.version, confirmDraft: true,
        episodes: segments.map((segment, index) => ({ ...segment, title: adopted.summary!.episodes[index]!.title,
          synopsis: adopted.summary!.episodes[index]!.synopsis,
          ...(adopted.summary!.episodeSeconds ? { durationTargetSeconds: adopted.summary!.episodeSeconds } : {}) })) })
    })
    return this.overview(accountId, projectId)
  }

}
