import { HttpError } from '../../../../../lib/http/http-error'
import type { ChainModule } from '../../../core/chain-module'
import { withStep } from '../../../core/runtime/step-events'
import { runLocale } from '../../../core/runtime/messages'
import { normalizeBreakdown } from './breakdown-rules'
import { splitBatchEpisodes } from '../../../../series/script-split-plan'
import { episodeBreakdownPrompts as prompts } from './prompt'

const chainKey = 'writing.episode_breakdown' as const

/** Normalization owns the analysis. Breakdown materializes the confirmed version without another model call. */
export const episodeBreakdownChain: ChainModule = {
  definition: {
    contextNeeds: { attachments: false, documents: { scriptBatch: true }, generationProfile: false,
      history: false, storyAssets: false, styleProfile: false },
    descriptionMessageKey: 'agent_chain_writing_episode_breakdown_description', family: 'writing', key: chainKey,
    resultKind: 'episode_changes', titleMessageKey: 'agent_chain_writing_episode_breakdown_title',
  },
  prompts,
  createExecutor: deps => async input => {
    const projectId = input.thread?.projectId
    const target = input.run?.documentTarget
    if (!projectId || target?.docType !== 'script_batch' || !target.batchId || !deps.scriptBatchesService) {
      throw new HttpError(400, 'SCRIPT_BATCH_INVALID', { fallbackMessage: 'Select a script batch in this project before breakdown.' })
    }
    const batch = await deps.scriptBatchesService.get(input.accountId, target.batchId, projectId)
    if (target.baseVersion !== undefined && target.baseVersion !== batch.document.version) {
      throw new HttpError(409, 'STORY_DOCUMENT_VERSION_CONFLICT', { fallbackMessage: 'The batch changed after breakdown was requested. Review the current script and retry.' })
    }
    if ((batch.status !== 'ready' && batch.status !== 'locked') || batch.analysisVersion !== batch.document.version || !batch.summary?.episodes.length) {
      throw new HttpError(409, 'SCRIPT_BATCH_ANALYSIS_STALE', { fallbackMessage: 'Normalize the current version of this batch before creating its episodes.' })
    }
    const marked = splitBatchEpisodes(batch)
    if (marked.length !== batch.summary.episodes.length) throw new HttpError(409, 'SCRIPT_BATCH_ANALYSIS_STALE', {
      fallbackMessage: 'The episode boundaries no longer match the analysis. Normalize this batch again.',
    })
    const episodes = normalizeBreakdown(marked, { startingEpisodeNumber: batch.startEpisodeNumber, requestedSeconds: batch.summary.episodeSeconds }).map((episode, index) => ({
      ...episode, title: batch.summary!.episodes[index]!.title, synopsis: batch.summary!.episodes[index]!.synopsis,
    }))
    const result = await withStep(input, 'breakdown.apply', 'apply', { chainKey, count: episodes.length, split: 'markers' }, () =>
      deps.episodesService.applyBreakdown({ accountId: input.accountId, episodes, projectId, scriptBatchId: batch.id,
        expectedDocumentVersion: batch.document.version,
        source: { ...(input.run ? { runId: input.run.id, attempt: input.run.attempt ?? 1 } : {}),
          ...(input.run?.assistantMessageId ? { messageId: input.run.assistantMessageId } : {}),
          ...(input.thread?.id ? { threadId: input.thread.id } : {}) }, userId: input.userId }))
    const text = runLocale(input) === 'zh-Hans'
      ? `分集完成：新建 ${result.created.length} 集，已有 ${result.skipped.length} 集保持不变。`
      : `Breakdown complete: ${result.created.length} created; ${result.skipped.length} existing episodes preserved.`
    return { status: 'sent', parts: [{ type: 'episode_changes', ...result }, { type: 'text', text }] }
  },
}
