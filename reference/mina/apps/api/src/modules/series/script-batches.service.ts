import {
  ScriptBatchSchema,
  type CreateScriptBatchRequest,
  type ScriptBatch,
  type ScriptBatchOutlineEntry,
  type ScriptBatchSummary,
} from '@mina/contracts/modules/series/script-batch'
import type { MinaLocale } from '@mina/i18n'
import type { ScriptExport } from '@mina/contracts/modules/screenwriting'

import { HttpError } from '../../lib/http/http-error'
import type { ProjectRepository } from '../projects/projects.repository'
import type { SeriesRepository, ScriptBatchRecord } from './series.repository'
import { assertSplitPlanContent, createSplitPlan, splitContentHash } from './script-split-plan'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const projectScope = (projectId: string) => ({ id: projectId, type: 'project' as const })
/**
 * Previous batches are carried as a compact recap, not as a second
 * script. At 40k this block alone rivalled the batch being worked on
 * and was half of what pushed long imports past the model's window.
 */
const MAX_PREVIOUS_BATCH_CONTEXT_CHARS = 8_000
const assembleImportedEpisodes = (
  episodes: Array<{ content: string; number: number; title: string }>,
  startEpisodeNumber: number,
) => {
  let cursor = 0
  const segments: Array<{ start: number; end: number }> = []
  const content = episodes.map((episode, index) => {
    // The source episode is already an authoritative unit. Preserve every character,
    // including internal episode labels, and record the unit instead of reparsing it.
    const text = `# 第${startEpisodeNumber + index}集 · ${episode.title}\n\n${episode.content}${index + 1 < episodes.length ? '\n\n---\n\n' : ''}`
    segments.push({ start: cursor, end: cursor + text.length }); cursor += text.length
    return text
  }).join('')
  return { content, segments }
}

/** Consumer-owned boundary: production can read a finalized screenplay export, never its mutable workbench state. */
export interface ScriptExportReader {
  export(accountId: string, scriptId: string, from: number, to?: number): Promise<ScriptExport>
}

/** 批次是剧本阶段唯一可编辑单元；总剧本仅是它们的只读投影。 */
export class ScriptBatchesService {
  constructor(
    private readonly series: SeriesRepository,
    private readonly projects: ProjectRepository,
    private scriptExportReader?: ScriptExportReader,
  ) {}

  setScriptExportReader(reader: ScriptExportReader): void {
    this.scriptExportReader = reader
  }

  withRepository(series: SeriesRepository): ScriptBatchesService {
    return new ScriptBatchesService(series, this.projects, this.scriptExportReader)
  }

  async list(accountId: string, projectId: string): Promise<ScriptBatch[]> {
    await this.requireProject(accountId, projectId)
    const records = await this.series.withStudioWrite({ accountId, projectId }, (series) =>
      this.withRepository(series).ensureLegacyBatch(accountId, projectId))
    return Promise.all(records.map((record) => this.hydrate(accountId, record)))
  }

  async get(accountId: string, batchId: string, projectId?: string): Promise<ScriptBatch> {
    const record = await this.series.findScriptBatch(accountId, batchId)
    if (!record || (projectId && record.projectId !== projectId)) {
      throw this.notFound()
    }
    return this.hydrate(accountId, record)
  }

  /** Re-splitting always reads the imported source, never an accumulating set of AI drafts. */
  async originalContent(accountId: string, batchId: string): Promise<string> {
    const batch = await this.get(accountId, batchId)
    if (batch.document.version === 1) return batch.document.content
    const original = await this.series.findVersion(accountId, batch.document.id, 1)
    if (!original) throw new HttpError(409, 'SCRIPT_BATCH_SOURCE_MISSING', { fallbackMessage: 'The original imported script is unavailable. The current draft has been preserved.' })
    return original.content
  }

  async create(
    accountId: string,
    userId: string | undefined,
    projectId: string,
    input: CreateScriptBatchRequest,
    idempotencyKey?: string,
  ): Promise<ScriptBatch> {
    await this.requireProject(accountId, projectId)
    const source = 'content' in input ? { content: input.content, kind: 'manual' as const } : input.source
    const exported = source.kind === 'script'
      ? await this.requireScriptExportReader().export(accountId, source.scriptId, source.from, source.to)
      : undefined
    // Production works episode by episode; a work delivered as one document is exported, not imported.
    if (exported && exported.kind !== 'episodes') throw new HttpError(409, 'SCRIPT_HANDOFF_REQUIRES_EPISODES', {
      fallbackMessage: 'Only a work whose last stage advances by episode can be imported into production.' })
    const imported = exported?.kind === 'episodes' ? exported : undefined
    return this.series.withStudioWrite({ accountId, projectId }, (series) =>
      this.withRepository(series).createPrepared(accountId, userId, projectId, input, source, imported, idempotencyKey))
  }

  private async createPrepared(
    accountId: string, userId: string | undefined, projectId: string, input: CreateScriptBatchRequest,
    source: { kind: 'manual'; content: string } | { kind: 'script'; note?: string | undefined },
    imported: Extract<ScriptExport, { kind: 'episodes' }> | undefined,
    idempotencyKey?: string,
  ): Promise<ScriptBatch> {
    const stableId = idempotencyKey ? `script_batch_${new Bun.CryptoHasher('sha256').update(`${accountId}:${projectId}:${idempotencyKey}`).digest('hex')}` : undefined
    if (stableId && await this.series.findScriptBatch(accountId, stableId)) return this.get(accountId, stableId, projectId)
    const existingBatches = await this.ensureLegacyBatch(accountId, projectId)
    if (existingBatches.some((batch) => !batch.endEpisodeNumber || batch.status === 'draft' || batch.status === 'failed')) {
      throw new HttpError(409, 'SCRIPT_BATCH_PREVIOUS_PENDING', {
        fallbackMessage: 'Finish normalizing the previous batch before reserving the next batch’s episode numbers.',
      })
    }
    const [batchIndex, maxEpisodeNumber] = await Promise.all([
      this.series.maxScriptBatchIndex(accountId, projectId),
      this.series.maxEpisodeNumber(accountId, projectId),
    ])
    const lastReservedEpisode = existingBatches.reduce(
      (maximum, batch) => Math.max(maximum, batch.endEpisodeNumber ?? 0),
      0,
    )
    const nextIndex = batchIndex + 1
    const startingEpisode = Math.max(maxEpisodeNumber, lastReservedEpisode) + 1
    const sourceEpisodes = imported?.episodes.slice().sort((a, b) => a.number - b.number)
    const assembled = sourceEpisodes ? assembleImportedEpisodes(sourceEpisodes, startingEpisode) : undefined
    const timestamp = nowIso()
    const record = await this.series.createScriptBatch({
      accountId,
      batchIndex: nextIndex,
      id: stableId ?? createId('script_batch'),
      ...(imported ? {
        importNote: source.kind === 'script'
          ? source.note ?? `${imported.title} · E${imported.from}–E${imported.to}`
          : imported.title,
        importSource: 'script_workbench' as const,
        importSnapshot: {
          scriptId: imported.scriptId, sourceVersion: 1 as const,
          sourceHash: splitContentHash(assembled!.content), sourceLength: assembled!.content.length,
          episodes: sourceEpisodes!.map((episode, index) => ({ ...assembled!.segments[index]!, number: episode.number, title: episode.title,
            ...(episode.episodeId ? { episodeId: episode.episodeId } : {}), ...(episode.documentId ? { documentId: episode.documentId } : {}),
            ...(episode.documentVersion ? { documentVersion: episode.documentVersion } : {}) })),
        },
      } : {}),
      label: input.label?.trim() || imported?.title || `Batch ${nextIndex}`,
      projectId,
      startEpisodeNumber: startingEpisode,
      timestamp,
    })
    const content = assembled
      ? assembled.content
      : source.kind === 'manual' ? source.content : ''
    await this.series.createDocument({
      accountId,
      batchId: record.id,
      content,
      ...(userId ? { createdByUserId: userId } : {}),
      docType: 'script_batch',
      format: 'screenplay',
      id: createId('doc'),
      scope: projectScope(projectId),
      timestamp,
      title: record.label,
    })
    if (imported) {
      const episodes = sourceEpisodes!.map((episode, index) => ({
        episodeNumber: record.startEpisodeNumber + index,
        synopsis: episode.synopsis?.trim() || episode.title,
        title: episode.title,
      }))
      await this.series.updateScriptBatch({
        accountId,
        batchId: record.id,
        analysisVersion: 1,
        endEpisodeNumber: record.startEpisodeNumber + episodes.length - 1,
        outline: episodes.map((episode) => ({
          anchor: `# 第${episode.episodeNumber}集 · ${episode.title}`,
          level: 'episode' as const,
          title: episode.title,
        })),
        status: 'ready',
        summary: {
          splitPlan: createSplitPlan({ source: content, content, sourceVersion: 1, bodyStart: 0, bodyEnd: content.length,
            segments: assembled!.segments.map(segment => ({ ...segment, sourceStart: segment.start, sourceEnd: segment.end, headingStart: segment.start })) }),
          continuityNotes: [],
          episodes,
          storySummary: episodes
            .map((episode) => `E${episode.episodeNumber} ${episode.title}: ${episode.synopsis}`)
            .join('\n')
            .slice(0, 10_000),
        },
        timestamp,
      })
      await this.rebuildMasterProjection(accountId, projectId)
    }
    return this.get(accountId, record.id)
  }

  async clearProject(accountId: string, projectId: string): Promise<void> {
    await this.requireProject(accountId, projectId)
    return this.series.withStudioWrite({ accountId, projectId }, async series => {
    if ((await series.listStudioOperations(accountId, projectId)).some(op => ['queued', 'running', 'paused'].includes(op.state))) {
      throw new HttpError(409, 'STUDIO_OPERATION_ACTIVE', { fallbackMessage: 'Cancel the batch operation before clearing its scripts.' })
    }
    const timestamp = nowIso()
    await series.softDeleteScriptBatchesByProject(accountId, projectId, timestamp)
    await series.createDocument({
      accountId,
      content: '',
      docType: 'master_script',
      format: 'screenplay',
      id: createId('doc'),
      scope: projectScope(projectId),
      timestamp,
      title: 'Master script',
    })
    })
  }

  async requireEditable(accountId: string, batchId: string): Promise<ScriptBatchRecord> {
    const batch = await this.series.findScriptBatch(accountId, batchId)
    if (!batch) {
      throw this.notFound()
    }
    if (batch.status === 'locked') {
      throw new HttpError(409, 'SCRIPT_BATCH_LOCKED', {
        fallbackMessage: 'This script batch has already been broken down. Edit its episode scripts instead.',
      })
    }
    return batch
  }

  /**
   * A normalization run that exhausted its retries. Only a batch that
   * was still waiting for its first normalized output can fail: one
   * already normalized keeps its text, and a locked one has episodes
   * downstream of it. Recording the failure is what lets the import
   * queue carry on and offer this batch alone for a retry.
   */
  async markNormalizationFailed(accountId: string, batchId: string): Promise<void> {
    const batch = await this.series.findScriptBatch(accountId, batchId)
    if (!batch || (batch.status !== 'draft' && batch.status !== 'failed')) {
      return
    }
    await this.series.updateScriptBatch({
      accountId,
      batchId: batch.id,
      status: 'failed',
      timestamp: nowIso(),
    })
  }

  async recordNormalizedOutput(input: {
    accountId: string
    batchId: string
    outline?: readonly ScriptBatchOutlineEntry[]
    summary?: ScriptBatchSummary
  }): Promise<ScriptBatch> {
    const record = await this.requireEditable(input.accountId, input.batchId)
    return this.series.withStudioWrite({ accountId: input.accountId, projectId: record.projectId }, (series) =>
      this.withRepository(series).recordNormalizedOutputLocked(input))
  }

  private async recordNormalizedOutputLocked(input: {
    accountId: string; batchId: string; outline?: readonly ScriptBatchOutlineEntry[]; summary?: ScriptBatchSummary
  }): Promise<ScriptBatch> {
    const batch = await this.requireEditable(input.accountId, input.batchId)
    const document = await this.series.findDocument(input.accountId, projectScope(batch.projectId), 'script_batch', undefined, batch.id)
    if (!document) throw this.notFound()
    const summary = input.summary
      ? {
          ...input.summary,
          episodes: (input.summary.splitPlan ? [...input.summary.episodes]
            : [...input.summary.episodes].sort((left, right) => left.episodeNumber - right.episodeNumber))
            .map((episode, index) => ({
              ...episode,
              episodeNumber: batch.startEpisodeNumber + index,
            })),
        }
      : undefined
    const carriesFreshAnalysis = Boolean(input.outline || input.summary)
    if (summary?.splitPlan) {
      assertSplitPlanContent(document.content, summary.splitPlan)
      const source = await this.series.findVersion(input.accountId, document.id, summary.splitPlan.sourceVersion)
      if (!source || splitContentHash(source.content) !== summary.splitPlan.sourceHash
        || summary.splitPlan.segments.length !== summary.episodes.length) {
        throw new HttpError(409, 'SCRIPT_SPLIT_PLAN_STALE', { fallbackMessage: 'The source version no longer matches the split plan. Generate a new split.' })
      }
    }
    if (summary?.episodes.length && !summary.reviewRequired) {
      const end = batch.startEpisodeNumber + summary.episodes.length - 1
      const others = await this.series.listScriptBatches(input.accountId, batch.projectId)
      const conflict = others.find((other) => other.id !== batch.id && other.endEpisodeNumber
        && other.startEpisodeNumber <= end && other.endEpisodeNumber >= batch.startEpisodeNumber)
      if (conflict) throw new HttpError(409, 'EPISODE_NUMBER_TAKEN', {
        fallbackMessage: 'This episode range overlaps another script batch. Review the numbering repair before continuing.',
        params: { batchId: batch.id, conflictingBatchId: conflict.id, start: batch.startEpisodeNumber, end },
      })
      const occupied = (await this.series.listEpisodes(input.accountId, batch.projectId)).find(episode =>
        episode.scriptBatchId !== batch.id && episode.episodeNumber >= batch.startEpisodeNumber && episode.episodeNumber <= end)
      if (occupied) throw new HttpError(409, 'EPISODE_NUMBER_TAKEN', {
        fallbackMessage: 'The revised episode range includes an existing episode outside this batch.',
        params: { batchId: batch.id, episodeNumber: occupied.episodeNumber },
      })
    }
    await this.series.updateScriptBatch({
      accountId: input.accountId,
      batchId: batch.id,
      analysisVersion: summary?.episodes.length ? document.version : null,
      // Reserve this batch's episode numbers as soon as it is
      // normalized, not only when it locks. The next batch derives its
      // first episode number from what earlier batches have taken, so
      // without this an import queue hands every batch the same start
      // and their episode numbering collides.
      ...(summary && summary.episodes.length > 0
        ? { endEpisodeNumber: batch.startEpisodeNumber + summary.episodes.length - 1 }
        : {}),
      outline: carriesFreshAnalysis ? [...(input.outline ?? [])] : [],
      status: 'ready',
      summary: summary ?? null,
      timestamp: nowIso(),
    })
    await this.rebuildMasterProjection(input.accountId, batch.projectId)
    return this.get(input.accountId, batch.id)
  }

  async recordManualEdit(accountId: string, batchId: string): Promise<void> {
    const batch = await this.requireEditable(accountId, batchId)
    // A hand edit changes the story source without an AI analysis pass.
    // Never expose the old outline/summary as continuity truth; episode
    // breakdown will refresh both before locking this batch.
    await this.series.updateScriptBatch({
      accountId,
      batchId,
      analysisVersion: null,
      outline: [],
      summary: null,
      timestamp: nowIso(),
    })
    await this.rebuildMasterProjection(accountId, batch.projectId)
  }

  async lock(input: {
    accountId: string
    batchId: string
    endEpisodeNumber: number
  }): Promise<ScriptBatch> {
    const current = await this.get(input.accountId, input.batchId)
    if (current.status === 'locked') return current
    const batch = await this.requireEditable(input.accountId, input.batchId)
    if (!batch.summary) {
      throw new HttpError(409, 'SCRIPT_BATCH_SUMMARY_REQUIRED', {
        fallbackMessage: 'Analyze the current script batch before locking it.',
      })
    }
    const timestamp = nowIso()
    await this.series.updateScriptBatch({
      accountId: input.accountId,
      batchId: batch.id,
      endEpisodeNumber: input.endEpisodeNumber,
      lockedAt: timestamp,
      status: 'locked',
      timestamp,
    })
    return this.get(input.accountId, batch.id)
  }

  /**
   * 后续批次读取前序已规范化批次的紧凑连续性上下文。
   *
   * 判据是「有没有摘要」而不是「锁没锁」：摘要在规范化那一刻就成立，
   * 分集并不会让它更可信。按 locked 过滤会让一次导入里的第 2 批往后
   * 完全拿不到前情——那正是这些批次必须顺序执行的理由。
   */
  async previousBatchContext(accountId: string, batchId: string, locale: MinaLocale): Promise<string | undefined> {
    const current = await this.series.findScriptBatch(accountId, batchId)
    if (!current) {
      throw this.notFound()
    }
    const previous = (await this.series.listScriptBatches(accountId, current.projectId))
      .filter((batch) => batch.batchIndex < current.batchIndex
        && (batch.status === 'ready' || batch.status === 'locked')
        && batch.summary)
    if (previous.length === 0) {
      return undefined
    }
    const zh = locale === 'zh-Hans'
    const blocks = previous.map((batch) => {
      const range = batch.endEpisodeNumber
        ? `${batch.startEpisodeNumber}-${batch.endEpisodeNumber}`
        : `${batch.startEpisodeNumber}+`
      const summary = batch.summary as ScriptBatchSummary
      return [
        `### ${batch.label} (${zh ? '集号' : 'episodes'} ${range})`,
        summary.storySummary.slice(0, 1_500),
        ...(summary.continuityNotes.length > 0
          ? [`${zh ? '连续性要点' : 'Continuity'}: ${summary.continuityNotes.slice(0, 20).join('；')}`]
          : []),
      ].join('\n')
    })
    const selected: string[] = []
    let used = 0
    for (const block of [...blocks].reverse()) {
      if (used + block.length > MAX_PREVIOUS_BATCH_CONTEXT_CHARS) {
        break
      }
      selected.push(block)
      used += block.length
    }
    selected.reverse()
    const omitted = blocks.length - selected.length
    return [
      zh ? '## 前序批次摘要' : '## Previous batch summaries',
      ...(omitted > 0
        ? [zh ? `（较早的 ${omitted} 个批次因上下文上限省略）` : `(${omitted} older batches omitted by the context limit)`]
        : []),
      ...selected,
    ].join('\n\n')
  }

  async findFirstProjectScriptBatch(input: { accountId: string; projectId: string }) {
    const first = (await this.list(input.accountId, input.projectId))
      .find((batch) => batch.status === 'ready' || batch.status === 'locked')
    return first
      ? { content: first.document.content, label: first.label, outline: first.outline }
      : undefined
  }

  async rebuildMasterProjection(accountId: string, projectId: string): Promise<void> {
    const scope = projectScope(projectId)
    const records = (await this.series.listScriptBatches(accountId, projectId))
      .filter((batch) => batch.status === 'ready' || batch.status === 'locked')
    const documents = await Promise.all(records.map((batch) =>
      this.series.findDocument(accountId, scope, 'script_batch', undefined, batch.id)))
    const content = documents
      .filter((document): document is NonNullable<typeof document> => Boolean(document))
      .map((document) => document.content.trim())
      .filter(Boolean)
      .join('\n\n')
    const existing = await this.series.findDocument(accountId, scope, 'master_script')
    if (existing?.content === content || (!existing && !content)) {
      return
    }
    const timestamp = nowIso()
    if (!existing) {
      await this.series.createDocument({
        accountId,
        content,
        docType: 'master_script',
        format: 'screenplay',
        id: createId('doc'),
        scope,
        timestamp,
        title: 'Master script',
      })
      return
    }
    await this.series.replaceContent({
      accountId,
      content,
      documentId: existing.id,
      revisionId: createId('docrev'),
      sourceChainKey: null,
      sourceMessageId: null,
      sourceThreadId: null,
      timestamp,
    })
  }

  private async hydrate(accountId: string, record: ScriptBatchRecord): Promise<ScriptBatch> {
    const document = await this.series.findDocument(
      accountId,
      projectScope(record.projectId),
      'script_batch',
      undefined,
      record.id,
    )
    if (!document) {
      throw new Error(`Script batch ${record.id} has no document.`)
    }
    return ScriptBatchSchema.parse({
      ...record,
      document,
    })
  }

  /**
   * Older projects stored only one editable master document. Adopt it
   * once as batch 1 so upgrading cannot silently discard that script
   * the first time a new batch refreshes the projection.
   */
  private async ensureLegacyBatch(accountId: string, projectId: string): Promise<ScriptBatchRecord[]> {
    const current = await this.series.listScriptBatches(accountId, projectId)
    if (current.length > 0) {
      return current
    }
    const scope = projectScope(projectId)
    const master = await this.series.findDocument(accountId, scope, 'master_script')
    if (!master?.content.trim()) {
      return []
    }
    const episodes = await this.series.listEpisodesWithFacts(accountId, projectId)
    const endEpisodeNumber = episodes.length > 0
      ? Math.max(...episodes.map((episode) => episode.episodeNumber))
      : undefined
    const legacyEpisodeSummaries = [...episodes]
      .sort((left, right) => left.episodeNumber - right.episodeNumber)
      .slice(0, 1_000)
      .map((episode) => ({
        episodeNumber: episode.episodeNumber,
        synopsis: episode.synopsis?.trim() || episode.title,
        title: episode.title,
      }))
    const legacySummary = legacyEpisodeSummaries.length > 0
      ? {
          continuityNotes: [],
          episodes: legacyEpisodeSummaries,
          storySummary: legacyEpisodeSummaries
            .map((episode) => `E${episode.episodeNumber} ${episode.title}: ${episode.synopsis}`)
            .join('\n')
            .slice(0, 10_000),
        }
      : undefined
    const timestamp = nowIso()
    const created = await this.series.createScriptBatch({
      accountId,
      batchIndex: 1,
      id: createId('script_batch'),
      label: 'Batch 1',
      projectId,
      startEpisodeNumber: 1,
      timestamp,
    })
    const record = await this.series.updateScriptBatch({
      accountId,
      batchId: created.id,
      ...(endEpisodeNumber ? { endEpisodeNumber, lockedAt: timestamp } : {}),
      status: endEpisodeNumber ? 'locked' : 'ready',
      ...(legacySummary ? { summary: legacySummary } : {}),
      timestamp,
    }) ?? created
    await this.series.createDocument({
      accountId,
      batchId: record.id,
      content: master.content,
      docType: 'script_batch',
      format: 'screenplay',
      id: createId('doc'),
      scope,
      timestamp,
      title: record.label,
    })
    return [record]
  }

  private async requireProject(accountId: string, projectId: string): Promise<void> {
    const project = await this.projects.findById(accountId, projectId)
    if (!project) {
      throw new HttpError(404, 'PROJECT_NOT_FOUND', { fallbackMessage: 'Project not found.' })
    }
  }

  private requireScriptExportReader(): ScriptExportReader {
    if (!this.scriptExportReader) throw new HttpError(503, 'SCRIPT_IMPORT_UNAVAILABLE', {
      fallbackMessage: 'Screenplay import is not configured.',
    })
    return this.scriptExportReader
  }

  private notFound(): HttpError {
    return new HttpError(404, 'SCRIPT_BATCH_NOT_FOUND', { fallbackMessage: 'Script batch not found.' })
  }
}
