import { createHash } from 'node:crypto'
import { StudioOperationSchema, type CreateStudioOperation, type StudioOperation } from '@mina/contracts/modules/series/studio'
import type { MinaLocale } from '@mina/i18n'
import { HttpError } from '../../lib/http/http-error'
import { PendingWork } from '../../lib/process/pending-work'
import { classifyChatAssistantError } from '../chat/chat-error-classifier'
import type { ChatRepository } from '../chat/chat.repository'
import type { ChatService } from '../chat/chat.service'
import type { SeriesRepository } from './series.repository'
import type { ScriptBatchesService } from './script-batches.service'
import type { StudioWorkbenchService } from './studio-workbench.service'
import { studioRunErrorCode, type StudioOperationRecord } from './studio-operation-record'
import { analyzeScriptSource, DEFAULT_EPISODE_SECONDS, MAX_SCRIPT_BATCH_EPISODES, splitMarkedScriptForBatches } from '@mina/contracts/modules/series/script-source'

const now = () => new Date().toISOString()
const active = (op: StudioOperationRecord) => op.state === 'queued' || op.state === 'running' || op.state === 'paused'
const leaseLost = () => new HttpError(409, 'STUDIO_OPERATION_SUPERSEDED', { fallbackMessage: 'This operation was updated by another request.' })

export class StudioOperationsService {
  readonly #pending = new PendingWork()
  #stopping = false

  stop(): void { this.#stopping = true }
  drain(): Promise<void> { return this.#pending.settled() }
  constructor(private readonly series: SeriesRepository, private readonly batches: ScriptBatchesService,
    private readonly chat: ChatService, private readonly chatRepository: ChatRepository, private readonly workbench: StudioWorkbenchService) {}

  async create(accountId: string, userId: string, projectId: string, input: CreateStudioOperation, locale: MinaLocale): Promise<StudioOperation> {
    // New workbench submissions always stop at a saved draft. Persisted legacy
    // operations retain their old execution contract when the scheduler resumes them.
    if (input.kind !== 'breakdown') input = { ...input, autoBreakdown: false, reviewRequired: true }
    if (input.kind !== 'breakdown' && (input.plan.episodeCount ?? 0) > MAX_SCRIPT_BATCH_EPISODES) {
      throw new HttpError(422, 'SCRIPT_SPLIT_RANGE_EXCEEDED', { fallbackMessage: 'A single split plan supports at most 200 episodes. Import smaller batches or use the original episode boundaries.' })
    }
    if (input.kind === 'import') {
      const labels = input.labels
      const pieces = input.segments.flatMap((source, index) => {
        const analysis = analyzeScriptSource(source)
        // Repeated episode numbers ride along: every episode is numbered by its
        // position in the batch, so a second take of 94-98 imports as 99-103.
        if (analysis.issue) throw new HttpError(422, analysis.issue === 'reference_only' ? 'SCRIPT_SOURCE_BODY_MISSING' : 'SCRIPT_SOURCE_BOUNDARIES_AMBIGUOUS', {
          fallbackMessage: 'The screenplay body could not be identified. Keep reference material out of the screenplay, or after all of it.',
        })
        const batches = splitMarkedScriptForBatches(source, 100_000)
        return batches.map((text, part) => ({ text, label: `${labels[index] ?? `Batch ${index + 1}`}${batches.length > 1 ? ` · ${part + 1}` : ''}` }))
      })
      if (pieces.length > 200) throw new HttpError(422, 'SCRIPT_IMPORT_BATCH_LIMIT', {
        fallbackMessage: 'This import needs more than 200 batches. Import a smaller source range at a time.',
      })
      input = { ...input, segments: pieces.map(piece => piece.text), labels: pieces.map(piece => piece.label) }
    }
    const thread = await this.chat.getThreadMeta(input.threadId)
    if (!thread || thread.accountId !== accountId || thread.projectId !== projectId) throw new HttpError(404, 'CHAT_THREAD_NOT_FOUND', { fallbackMessage: 'Project conversation not found.' })
    const overview = await this.workbench.overview(accountId, projectId)
    const id = `studio_operation_${createHash('sha256').update(`${accountId}:${projectId}:${input.clientOperationId}`).digest('hex')}`
    const op = await this.series.withStudioWrite({ accountId, projectId }, async series => {
      const existing = await series.findStudioOperation(accountId, id)
      if (existing) return existing
      const operations = await series.listStudioOperations(accountId, projectId)
      if (operations.some(active)) throw new HttpError(409, 'STUDIO_OPERATION_ACTIVE', { fallbackMessage: 'Finish, resume or cancel the current batch operation before starting another.' })
      if (input.kind !== 'import') {
        for (const batchId of new Set(input.batchIds)) {
          const batch = overview.batches.find(batch => batch.id === batchId)
          if (!batch) throw new HttpError(404, 'SCRIPT_BATCH_NOT_FOUND', { fallbackMessage: 'Script batch not found in this project.' })
          if (input.kind === 'breakdown' && !batch.canBreakdown) throw new HttpError(409,
            batch.conflictingBatchIds.length ? 'EPISODE_NUMBER_TAKEN' : 'SCRIPT_BATCH_ANALYSIS_STALE',
            { fallbackMessage: 'Normalize the current batch and resolve its episode numbering before breakdown.' })
          if (input.kind === 'normalize' && batch.status === 'locked') throw new HttpError(409, 'SCRIPT_BATCH_LOCKED', { fallbackMessage: 'Edit completed batches in their episode scripts.' })
        }
      }
      const timestamp = now()
      const items = input.kind === 'import'
        ? input.segments.map((_source, index) => ({ index, label: input.labels[index] ?? `Batch ${overview.batches.length + index + 1}`, state: 'queued' as const, attempt: 0 }))
        : [...new Set(input.batchIds)].map((batchId, index) => ({ index, batchId,
          contentVersion: overview.batches.find(batch => batch.id === batchId)!.contentVersion,
          label: overview.batches.find(batch => batch.id === batchId)!.label, state: 'queued' as const, attempt: 0 }))
      const record: StudioOperationRecord = { id, accountId, userId, projectId, threadId: input.threadId, kind: input.kind,
        state: 'queued', items, input, locale, revision: 1, createdAt: timestamp, updatedAt: timestamp }
      await series.saveStudioOperation(record)
      return record
    })
    void this.reconcile().catch(error => console.error('Studio queue reconciliation failed', error))
    return StudioOperationSchema.parse(op)
  }

  async update(accountId: string, projectId: string, id: string, action: 'pause' | 'resume' | 'retry' | 'cancel'): Promise<StudioOperation> {
    const op = await this.series.withStudioWrite({ accountId, projectId }, async series => {
      const op = await series.findStudioOperation(accountId, id)
      if (!op || op.projectId !== projectId) throw new HttpError(404, 'STUDIO_OPERATION_NOT_FOUND', { fallbackMessage: 'Batch operation not found.' })
      if (op.state === 'succeeded' || op.state === 'cancelled') return op
      if ((action === 'retry' || action === 'resume') && (await series.listStudioOperations(accountId, projectId)).some(other => other.id !== op.id && active(other))) {
        throw new HttpError(409, 'STUDIO_OPERATION_ACTIVE', { fallbackMessage: 'Finish or cancel the other active batch operation first.' })
      }
      const revision = op.revision
      if (action === 'pause') op.state = 'paused'
      if (action === 'resume') op.state = op.items.some(item => item.state === 'failed') ? 'failed' : 'queued'
      if (action === 'retry') {
        for (const item of op.items) if (item.state === 'failed' || item.state === 'cancelled') {
          if (item.batchId) item.contentVersion = (await this.batches.withRepository(series).get(accountId, item.batchId, projectId)).document.version
          item.state = 'queued'; item.attempt++; delete item.runId; delete item.messageId; delete item.errorCode; delete item.errorMessage; delete item.errorParams
        }
        op.state = 'queued'
      }
      if (action === 'cancel') {
        op.state = 'cancelled'
        op.cancellationPending = true
        for (const item of op.items) if (item.state === 'queued' || item.state === 'running') item.state = 'cancelled'
      }
      delete op.leaseUntil
      op.revision++; op.updatedAt = now()
      if (!await series.saveStudioOperation(op, revision)) throw leaseLost()
      return op
    })
    if (action === 'cancel') await this.finishCancellation(op)
    void this.reconcile().catch(error => console.error('Studio queue reconciliation failed', error))
    return StudioOperationSchema.parse(op)
  }

  reconcile(): Promise<number> {
    if (this.#stopping) return Promise.resolve(0)
    return this.#pending.track(this.reconcilePending())
  }

  private async reconcilePending(): Promise<number> {
    const candidates = await this.series.listRunnableStudioOperations(now())
    let claimedCount = 0
    for (const candidate of candidates) {
      if (this.#stopping) break
      if (candidate.state === 'cancelled' && candidate.cancellationPending) {
        try { await this.finishCancellation(candidate) } catch { /* Durable marker keeps cleanup eligible after a restart. */ }
        continue
      }
      const op = await this.series.withStudioWrite({ accountId: candidate.accountId, projectId: candidate.projectId }, async series => {
        const current = await series.findStudioOperation(candidate.accountId, candidate.id)
        if (!current || !active(current) || (current.leaseUntil && current.leaseUntil > now())) return undefined
        const next: StudioOperationRecord = { ...current, revision: current.revision + 1, leaseUntil: new Date(Date.now() + 30_000).toISOString(), updatedAt: now() }
        return await series.saveStudioOperation(next, current.revision) ? next : undefined
      })
      if (!op) continue
      claimedCount++
      try {
        await this.advance(op)
      } catch (error) {
        if (error instanceof HttpError && error.code === 'STUDIO_OPERATION_SUPERSEDED') continue
        const persisted = await this.series.findStudioOperation(op.accountId, op.id)
        if (!persisted || persisted.revision !== op.revision) continue
        const enqueued = persisted.items.some(item => item.runId && !op.items.some(local => local.runId === item.runId))
        if (enqueued) {
          // The run and queue link committed before the enqueue response failed.
          // Preserve that receipt so recovery tracks the existing run.
          op.items = persisted.items; op.state = persisted.state
        } else {
        const classification = classifyChatAssistantError(error)
        const item = op.items.find(item => item.state === 'running' || item.state === 'queued')
        if (item) { item.state = 'failed'; item.errorCode = typeof classification.params?.domainCode === 'string' ? classification.params.domainCode : classification.code
          item.errorMessage = classification.origin === 'application' ? classification.debugMessage : undefined
          item.errorParams = classification.params }
        op.state = 'failed'
        }
      }
      const revision = op.revision
      op.revision++; op.updatedAt = now(); delete op.leaseUntil
      await this.series.saveStudioOperation(op, revision)
    }
    return claimedCount
  }

  private async assertLease(op: StudioOperationRecord): Promise<void> {
    const current = await this.series.findStudioOperation(op.accountId, op.id)
    if (!current || current.revision !== op.revision || current.state === 'cancelled' || !current.leaseUntil || current.leaseUntil <= now()) throw leaseLost()
  }

  private async finishCancellation(op: StudioOperationRecord): Promise<void> {
    for (const item of op.items) if (item.messageId && item.state === 'cancelled') {
      await this.chat.cancelAssistantMessage(op.accountId, op.threadId, item.messageId)
    }
    await this.series.withStudioWrite({ accountId: op.accountId, projectId: op.projectId }, async series => {
      const current = await series.findStudioOperation(op.accountId, op.id)
      if (!current || current.state !== 'cancelled' || !current.cancellationPending) return
      const revision = current.revision
      delete current.cancellationPending
      current.revision++; current.updatedAt = now()
      await series.saveStudioOperation(current, revision)
    })
  }

  private async advance(op: StudioOperationRecord): Promise<void> {
    const reviewDraft = op.input.kind !== 'breakdown' && op.input.reviewRequired === true
    const pipeline = op.input.kind !== 'breakdown' && !reviewDraft && op.input.autoBreakdown === true
    const current = op.items.find(item => item.state === 'running')
    if (current?.runId) {
      const run = await this.chatRepository.findAssistantRun({ accountId: op.accountId, runId: current.runId })
      if (run?.status === 'running' || run?.status === 'queued') return
      if (!run || run.status !== 'succeeded') {
        current.state = run?.status === 'cancelled' ? 'cancelled' : 'failed'; current.errorCode = run ? studioRunErrorCode(run) ?? 'CHAT_OPERATION_FAILED' : 'CHAT_OPERATION_FAILED'
        current.errorMessage = run?.errorParams?.domainCode ? run.errorDebugMessage : undefined
        current.errorParams = run?.errorParams
        op.state = 'failed'; return
      }
      const batch = current.batchId ? await this.batches.get(op.accountId, current.batchId, op.projectId) : undefined
      if (!batch || (op.kind === 'breakdown' || current.phase === 'breakdown' ? batch.status !== 'locked' : batch.analysisVersion !== batch.document.version)) {
        current.state = 'failed'; current.errorCode = 'SCRIPT_BATCH_ANALYSIS_STALE'; op.state = 'failed'; return
      }
      if (pipeline && current.phase !== 'breakdown' && batch.status !== 'locked') {
        current.phase = 'breakdown'; current.state = 'queued'; current.contentVersion = batch.document.version
        delete current.runId; delete current.messageId
        return // Persist the phase receipt before enqueueing its next run.
      }
      current.state = 'succeeded'
    }
    if (op.items.every(item => item.state === 'succeeded')) { op.state = 'succeeded'; return }
    const item = op.items.find(item => item.state === 'queued')
    if (op.state === 'paused' && item?.phase !== 'breakdown') return
    if (!item) { op.state = 'failed'; return }
    await this.assertLease(op)
    const batch = item.batchId ? await this.batches.get(op.accountId, item.batchId, op.projectId)
      : op.input.kind === 'import' ? await this.batches.create(op.accountId, op.userId, op.projectId,
        { content: op.input.segments[item.index]!, label: item.label }, `${op.id}:${item.index}`) : undefined
    if (!batch) throw new HttpError(404, 'SCRIPT_BATCH_NOT_FOUND', { fallbackMessage: 'Script batch not found.' })
    if (item.contentVersion !== undefined && item.contentVersion !== batch.document.version) {
      throw new HttpError(409, 'STORY_DOCUMENT_VERSION_CONFLICT', { fallbackMessage: 'The batch changed after this operation was submitted. Review the current script and retry.' })
    }
    item.batchId = batch.id
    const alreadyCreated = (op.kind === 'breakdown' || pipeline) && batch.status === 'locked'
      && (await this.series.listEpisodesWithFacts(op.accountId, op.projectId)).filter(episode => episode.scriptBatchId === batch.id && episode.hasScript).length === batch.summary?.episodes.length
    if (alreadyCreated || (!pipeline && op.kind === 'import' && batch.analysisVersion === batch.document.version)) {
      item.state = 'succeeded'; op.state = op.items.every(item => item.state === 'succeeded') ? 'succeeded' : 'queued'; return
    }
    await this.assertLease(op)
    const normalize = op.input.kind !== 'breakdown' && item.phase !== 'breakdown'
      && !(pipeline && batch.analysisVersion === batch.document.version && !op.input.plan.instructions?.trim())
    if (pipeline) item.phase = normalize ? 'normalize' : 'breakdown'
    const zh = op.locale === 'zh-Hans'
    // A later re-split keeps the length the batch was imported with unless the request names another.
    const seconds = op.input.kind === 'breakdown' ? 120 : op.input.plan.episodeSeconds ?? batch.summary?.episodeSeconds ?? DEFAULT_EPISODE_SECONDS
    const text = normalize
      ? zh ? `整理并分集「${batch.label}」。沿用原有集边界，无边界时按剧情节奏划分，每集约 ${seconds} 秒${op.input.kind !== 'breakdown' && op.input.plan.episodeCount ? `，参考 ${op.input.plan.episodeCount} 集` : ''}。原文逐字保留，使用独立的「第N集」标题，从第 ${batch.startEpisodeNumber} 集连续编号。`
        : `Organize and split "${batch.label}". Preserve existing episode boundaries; otherwise split at story breaks, around ${seconds} seconds per episode. Keep all source text verbatim and use separate 第N集 headings numbered from ${batch.startEpisodeNumber}.`
      : zh ? `为「${batch.label}」创建剧集，保留已确认的分集边界和原文。` : `Create episodes for "${batch.label}" using the confirmed boundaries and source text.`
    const instructions = normalize && op.input.kind !== 'breakdown' ? op.input.plan.instructions?.trim() : undefined
    const userMessage = await this.chat.createMessage(op.accountId, op.userId, op.threadId, {
      clientMessageId: `${op.id}:${item.index}:${item.attempt}${pipeline ? `:${item.phase}` : ''}`,
      chainKey: reviewDraft ? 'writing.episode_plan' : normalize ? 'writing.screenplay' : 'writing.episode_breakdown',
      documentTarget: { batchId: batch.id, docType: 'script_batch' },
      runIntent: reviewDraft && op.input.kind !== 'breakdown' ? { mode: 'plan_episodes', batchId: batch.id,
        initial: !op.input.plan.revisionInstruction, episodeSeconds: seconds,
        ...(op.input.plan.episodeCount ? { episodeCount: op.input.plan.episodeCount } : {}), ...(instructions ? { instructions } : {}) }
        : normalize ? { mode: 'append', scriptBatch: { batchIndex: batch.batchIndex, batchLabel: batch.label, outline: true, preserveSource: true, preserveEpisodeBoundaries: !instructions } } : { mode: 'generate' },
      parts: [{ type: 'text', text: reviewDraft && op.input.kind !== 'breakdown'
        ? op.input.plan.revisionInstruction ?? (zh ? `整理并分集「${batch.label}」，生成分集稿供我确认。` : `Organize and split "${batch.label}" into a draft for my review.`)
        : instructions ? `${text}\n\n${zh ? '本次用户确认的分集规则（优先于默认边界与时长规则，但必须逐字保留原文）：' : 'Confirmed splitting rules (override default boundaries and duration while preserving the source verbatim):'}\n${instructions}` : text }],
    }, { locale: op.locale, studioOperation: { id: op.id, revision: op.revision, itemIndex: item.index, batchId: batch.id, ...(item.phase ? { phase: item.phase } : {}) } })
    const run = await this.chatRepository.findAssistantRun({ accountId: op.accountId, userMessageId: userMessage.id })
    if (!run) throw new HttpError(503, 'STUDIO_RUN_UNAVAILABLE', { fallbackMessage: 'The AI operation could not be queued. Your source is saved.' })
    item.runId = run.id; item.messageId = run.assistantMessageId; item.state = 'running'; if (op.state !== 'paused') op.state = 'running'
    const latest = await this.series.findStudioOperation(op.accountId, op.id)
    if (latest?.state === 'cancelled') await this.chat.cancelAssistantMessage(op.accountId, op.threadId, run.assistantMessageId)
  }
}
