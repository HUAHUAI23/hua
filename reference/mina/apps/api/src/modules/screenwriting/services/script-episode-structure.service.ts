import { and, asc, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import type { ScriptEpisode } from '@mina/contracts/modules/screenwriting'
import type { MinaLocale as ScriptLocale } from '@mina/i18n'
import type { MinaDbClient } from '../../../db/client'
import { scriptDocuments, scriptEpisodeChanges, scriptEpisodes, scriptStageRuns, scriptStepRuns, scripts } from '../../../db/schema'
import { HttpError } from '../../../lib/http/http-error'
import { lockScriptDocumentWrites } from '../document-write-lock'
import type { ScriptRevisionsService } from './script-revisions.service'

/** How a composite operation (split, merge) is named on the timeline instead of its primitive. */
type Recorded = { kind: 'insert' | 'remove' | 'restore' | 'move' | 'split' | 'merge'; note: string }
const createId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`
const episodeTitle = (locale: ScriptLocale, number: number) => locale === 'zh-Hans' ? `第 ${number} 集` : `Episode ${number}`
/** Episode documents are titled `<slot> · <episode>` when created; keep that suffix in step with the number. */
const renumberTitle = (title: string, locale: ScriptLocale, from: number, to: number) => {
  const suffix = ` · ${episodeTitle(locale, from)}`
  return title.endsWith(suffix) ? `${title.slice(0, -suffix.length)} · ${episodeTitle(locale, to)}` : title
}
/** Temporary numbers stay negative so the partial unique index on (script, number) holds at every statement. */
const PARKED = 100_000, RESTORING = -2 * PARKED
const busy = () => new HttpError(409, 'SCRIPT_STRUCTURE_BUSY', { fallbackMessage: 'An episode stage is in progress. Change the episode list once it is complete.', messageKey: 'api_error_script_structure_busy' })

/** Restating what a split or merge asks of the episode's first result; the author reviews the draft. */
const splitRequest = (locale: ScriptLocale) => locale === 'zh-Hans'
  ? '这一集要拆成连续的两集：这份稿件只保留前半部分的内容，结尾为紧接着的下一集留好衔接；后半部分会写成新的下一集。'
  : 'This episode becomes two consecutive episodes: keep only the first half of this manuscript and end on a hand-off to the next episode; the second half becomes the new next episode.'
const mergeRequest = (locale: ScriptLocale, next: string) => locale === 'zh-Hans'
  ? `下一集并入这一集，合成完整的一集：吸收下一集的内容，重新安排节奏与结尾。下一集原来的稿件：\n${next}`
  : `The next episode merges into this one: absorb its content and re-pace the episode and its ending. The next episode's manuscript:\n${next}`

/** Which results an episode starts from: those of the work's first episodic stage. */
export interface ScriptEpisodeWorkflow {
  episodeRootTypes(accountId: string, scriptId: string): Promise<string[]>
}

/**
 * The episode list as an ordered set of ids (docs/design/script-revision-sync §2.4).
 * Documents belong to an episode id, so reordering moves them with it; only the
 * numbers and the number-bearing titles change. Changes wait for every episode
 * stage to be at rest: a running batch addresses episodes by number.
 */
export class ScriptEpisodeStructureService {
  constructor(private readonly db: MinaDbClient, private readonly revisions?: ScriptRevisionsService, private readonly workflow?: ScriptEpisodeWorkflow) {}

  async insert(input: { accountId: string; scriptId: string; position: number; as?: Recorded | null }) {
    return this.change(input, async ({ tx, order, locale }) => {
      const id = createId('script_episode'), now = new Date()
      await tx.insert(scriptEpisodes).values({ id, accountId: input.accountId, scriptId: input.scriptId, number: order.length + 1,
        title: episodeTitle(locale, order.length + 1), createdAt: now, updatedAt: now })
      const position = Math.min(Math.max(input.position, 1), order.length + 1)
      return { order: [...order.slice(0, position - 1), id, ...order.slice(position - 1)], inserted: id, record: { kind: 'insert' as const, undo: { operation: 'remove' as const, episodeId: id },
        note: locale === 'zh-Hans' ? `在第 ${position} 集插入新的一集，后续集号顺延` : `Inserted a new episode ${position}; later episodes move down` } }
    })
  }

  async remove(input: { accountId: string; scriptId: string; episodeId: string; as?: Recorded | null }) {
    return this.change(input, async ({ tx, order, locale, numbers }) => {
      if (!order.includes(input.episodeId)) throw new HttpError(404, 'SCRIPT_EPISODE_NOT_FOUND', { fallbackMessage: 'Script episode not found.' })
      if (order.length <= 1) throw new HttpError(409, 'SCRIPT_EPISODE_LAST', { fallbackMessage: 'A script keeps at least one episode.' })
      // One timestamp marks what left together, so a restore brings back exactly that.
      const at = new Date()
      await tx.update(scriptEpisodes).set({ deletedAt: at, updatedAt: at }).where(eq(scriptEpisodes.id, input.episodeId))
      await tx.update(scriptDocuments).set({ deletedAt: at, updatedAt: at }).where(and(eq(scriptDocuments.accountId, input.accountId),
        eq(scriptDocuments.episodeId, input.episodeId), isNull(scriptDocuments.deletedAt)))
      const number = numbers.get(input.episodeId)!
      return { order: order.filter(id => id !== input.episodeId), record: { kind: 'remove' as const, undo: { operation: 'restore' as const, episodeId: input.episodeId },
        note: locale === 'zh-Hans' ? `删除第 ${number} 集，后续集号前移` : `Removed episode ${number}; later episodes move up` } }
    })
  }

  async restore(input: { accountId: string; scriptId: string; episodeId: string; as?: Recorded | null }) {
    return this.change(input, async ({ tx, order, locale }) => {
      const [episode] = await tx.select().from(scriptEpisodes).where(and(eq(scriptEpisodes.id, input.episodeId), eq(scriptEpisodes.accountId, input.accountId),
        eq(scriptEpisodes.scriptId, input.scriptId), isNotNull(scriptEpisodes.deletedAt))).for('update')
      if (!episode?.deletedAt) throw new HttpError(404, 'SCRIPT_EPISODE_NOT_FOUND', { fallbackMessage: 'Script episode not found.' })
      const at = new Date()
      await tx.update(scriptDocuments).set({ deletedAt: null, updatedAt: at }).where(and(eq(scriptDocuments.accountId, input.accountId),
        eq(scriptDocuments.episodeId, episode.id), eq(scriptDocuments.deletedAt, episode.deletedAt)))
      // Below the parking range until the reorder below places it; its titles still carry the old number.
      await tx.update(scriptEpisodes).set({ deletedAt: null, number: RESTORING, updatedAt: at }).where(eq(scriptEpisodes.id, episode.id))
      const position = Math.min(Math.max(episode.number, 1), order.length + 1)
      return { order: [...order.slice(0, position - 1), episode.id, ...order.slice(position - 1)], titledAs: new Map([[episode.id, episode.number]]),
        record: { kind: 'restore' as const, undo: { operation: 'remove' as const, episodeId: episode.id },
          note: locale === 'zh-Hans' ? `恢复为第 ${position} 集` : `Restored as episode ${position}` } }
    })
  }

  async move(input: { accountId: string; scriptId: string; episodeId: string; position: number; as?: Recorded | null }) {
    return this.change(input, async ({ order, locale, numbers }) => {
      if (!order.includes(input.episodeId)) throw new HttpError(404, 'SCRIPT_EPISODE_NOT_FOUND', { fallbackMessage: 'Script episode not found.' })
      const rest = order.filter(id => id !== input.episodeId), position = Math.min(Math.max(input.position, 1), order.length)
      const from = numbers.get(input.episodeId)!
      return { order: [...rest.slice(0, position - 1), input.episodeId, ...rest.slice(position - 1)], record: { kind: 'move' as const,
        undo: { operation: 'move' as const, episodeId: input.episodeId, position: from },
        note: locale === 'zh-Hans' ? `第 ${from} 集移到第 ${position} 集` : `Moved episode ${from} to ${position}` } }
    })
  }

  /** A new episode after this one, plus an AI draft of this episode's first result keeping the first half. */
  async split(input: { accountId: string; scriptId: string; episodeId: string; userId?: string }) {
    const before = await this.episodes(input.accountId, input.scriptId)
    const number = before.find(episode => episode.id === input.episodeId)?.number
    if (!number) throw new HttpError(404, 'SCRIPT_EPISODE_NOT_FOUND', { fallbackMessage: 'Script episode not found.' })
    const [script] = await this.db.select({ locale: scripts.locale }).from(scripts).where(eq(scripts.id, input.scriptId))
    const result = await this.insert({ ...input, position: number + 1, as: { kind: 'split', note: script?.locale === 'en'
      ? `Split episode ${number} into ${number} and ${number + 1}` : `第 ${number} 集拆分为第 ${number}、${number + 1} 集` } })
    const outline = await this.episodeRoot(input.accountId, input.scriptId, input.episodeId)
    const draft = outline && this.revisions ? await this.revisions.revise({ accountId: input.accountId, ...(input.userId ? { userId: input.userId } : {}),
      documentId: outline.id, purpose: 'amend', instruction: splitRequest(result.locale) }) : undefined
    return { ...result, ...(draft?.proposal ? { proposalId: draft.proposal.id, documentId: outline!.id } : {}) }
  }

  /** The next episode joins this one: an AI draft of the merged first result, then the next leaves the list (restorable). */
  async merge(input: { accountId: string; scriptId: string; episodeId: string; userId?: string }) {
    const before = await this.episodes(input.accountId, input.scriptId)
    const index = before.findIndex(episode => episode.id === input.episodeId), next = before[index + 1]
    if (index < 0 || !next) throw new HttpError(409, 'SCRIPT_EPISODE_MERGE_LAST', { fallbackMessage: 'There is no next episode to merge.' })
    await this.guard(this.db, input.accountId, input.scriptId)
    const [outline, nextOutline] = await Promise.all([this.episodeRoot(input.accountId, input.scriptId, input.episodeId), this.episodeRoot(input.accountId, input.scriptId, next.id)])
    const [script] = await this.db.select({ locale: scripts.locale }).from(scripts).where(eq(scripts.id, input.scriptId))
    const draft = outline && this.revisions ? await this.revisions.revise({ accountId: input.accountId, ...(input.userId ? { userId: input.userId } : {}),
      documentId: outline.id, purpose: 'amend', instruction: mergeRequest(script?.locale ?? 'zh-Hans', nextOutline?.content ?? '') }) : undefined
    const result = await this.remove({ accountId: input.accountId, scriptId: input.scriptId, episodeId: next.id, as: { kind: 'merge', note: script?.locale === 'en'
      ? `Merged episode ${next.number} into ${before[index]!.number}` : `第 ${next.number} 集并入第 ${before[index]!.number} 集` } })
    return { ...result, ...(draft?.proposal ? { proposalId: draft.proposal.id, documentId: outline!.id } : {}) }
  }

  /** Structural changes on the writing timeline, newest first. */
  async changes(accountId: string, scriptId: string) {
    const rows = await this.db.select().from(scriptEpisodeChanges).where(and(eq(scriptEpisodeChanges.accountId, accountId), eq(scriptEpisodeChanges.scriptId, scriptId)))
      .orderBy(desc(scriptEpisodeChanges.createdAt)).limit(50)
    return rows.map(row => ({ id: row.id, kind: row.kind, summary: row.summary, createdAt: row.createdAt.toISOString(), ...(row.undoneAt ? { undoneAt: row.undoneAt.toISOString() } : {}) }))
  }

  /** Applies a change's recorded inverse. The outline draft of a split or merge stays for the author to decide. */
  async undo(input: { accountId: string; scriptId: string; changeId: string }) {
    const [row] = await this.db.select().from(scriptEpisodeChanges).where(and(eq(scriptEpisodeChanges.id, input.changeId),
      eq(scriptEpisodeChanges.accountId, input.accountId), eq(scriptEpisodeChanges.scriptId, input.scriptId), isNull(scriptEpisodeChanges.undoneAt)))
    if (!row) throw new HttpError(404, 'SCRIPT_EPISODE_CHANGE_NOT_FOUND', { fallbackMessage: 'This change was already undone or does not exist.' })
    const scope = { accountId: input.accountId, scriptId: input.scriptId, episodeId: row.undo.episodeId, as: null }
    const result = row.undo.operation === 'remove' ? await this.remove(scope) : row.undo.operation === 'restore' ? await this.restore(scope)
      : await this.move({ ...scope, position: row.undo.position ?? 1 })
    await this.db.update(scriptEpisodeChanges).set({ undoneAt: new Date() }).where(eq(scriptEpisodeChanges.id, row.id))
    return result
  }

  /** Episodes taken out of the list, newest first, for restoring. */
  async removed(accountId: string, scriptId: string) {
    const rows = await this.db.select().from(scriptEpisodes).where(and(eq(scriptEpisodes.accountId, accountId), eq(scriptEpisodes.scriptId, scriptId),
      isNotNull(scriptEpisodes.deletedAt))).orderBy(asc(scriptEpisodes.deletedAt))
    return rows.reverse().map(row => ({ id: row.id, number: row.number, title: row.title, deletedAt: row.deletedAt!.toISOString() }))
  }

  /** The episode's result in the first episodic stage; later results follow it through sync. */
  private async episodeRoot(accountId: string, scriptId: string, episodeId: string) {
    const types = await this.workflow?.episodeRootTypes(accountId, scriptId) ?? []
    if (!types.length) return undefined
    const rows = await this.db.select({ id: scriptDocuments.id, docType: scriptDocuments.docType, content: scriptDocuments.content }).from(scriptDocuments)
      .where(and(eq(scriptDocuments.accountId, accountId), eq(scriptDocuments.episodeId, episodeId), inArray(scriptDocuments.docType, types), isNull(scriptDocuments.deletedAt)))
    const row = types.map(type => rows.find(item => item.docType === type)).find(item => item?.content.trim())
    return row ? { id: row.id, content: row.content } : undefined
  }

  private async episodes(accountId: string, scriptId: string) {
    return this.db.select({ id: scriptEpisodes.id, number: scriptEpisodes.number }).from(scriptEpisodes)
      .where(and(eq(scriptEpisodes.accountId, accountId), eq(scriptEpisodes.scriptId, scriptId), isNull(scriptEpisodes.deletedAt))).orderBy(asc(scriptEpisodes.number))
  }

  private async guard(db: MinaDbClient, accountId: string, scriptId: string) {
    const stages = await db.select({ id: scriptStageRuns.id, status: scriptStageRuns.status, cursorFrom: scriptStageRuns.cursorFrom }).from(scriptStageRuns)
      .where(and(eq(scriptStageRuns.accountId, accountId), eq(scriptStageRuns.scriptId, scriptId))).orderBy(asc(scriptStageRuns.id)).for('update')
    if (stages.some(stage => stage.cursorFrom && ['running', 'awaiting_checkpoint', 'blocked'].includes(stage.status))) throw busy()
    const [running] = stages.length ? await db.select({ id: scriptStepRuns.id }).from(scriptStepRuns)
      .where(and(inArray(scriptStepRuns.stageRunId, stages.map(stage => stage.id)), eq(scriptStepRuns.status, 'running'))).limit(1) : []
    if (running) throw busy()
  }

  /** One transaction: guard, apply the operation, renumber, and record it with its inverse on the writing timeline. */
  private async change<T extends { order: string[]; titledAs?: Map<string, number>; record: { kind: Recorded['kind']; note: string; undo: typeof scriptEpisodeChanges.$inferInsert['undo'] } }>(
    input: { accountId: string; scriptId: string; as?: Recorded | null | undefined },
    operation: (context: { tx: MinaDbClient; order: string[]; numbers: Map<string, number>; locale: ScriptLocale }) => Promise<T>) {
    const result = await this.db.transaction(async transaction => {
      const tx = transaction as unknown as MinaDbClient
      await this.guard(tx, input.accountId, input.scriptId)
      await lockScriptDocumentWrites(tx, input.accountId, input.scriptId)
      const [script] = await tx.select({ locale: scripts.locale, totalEpisodes: scripts.totalEpisodes }).from(scripts)
        .where(and(eq(scripts.id, input.scriptId), eq(scripts.accountId, input.accountId)))
      if (!script?.totalEpisodes) throw new HttpError(409, 'SCRIPT_TOTAL_EPISODES_REQUIRED', { fallbackMessage: 'Set the episode count before changing episodes.' })
      const locale = script.locale as ScriptLocale
      const current = await tx.select().from(scriptEpisodes).where(and(eq(scriptEpisodes.accountId, input.accountId), eq(scriptEpisodes.scriptId, input.scriptId),
        isNull(scriptEpisodes.deletedAt))).orderBy(asc(scriptEpisodes.number)).for('update')
      const numbers = new Map(current.map(episode => [episode.id, episode.number]))
      const outcome = await operation({ tx, order: current.map(episode => episode.id), numbers, locale })
      await this.renumber(tx, input.accountId, input.scriptId, locale, outcome.order, outcome.titledAs)
      // `as: null` is an undo, which marks its own change instead of adding one.
      if (input.as !== null) await tx.insert(scriptEpisodeChanges).values({ id: createId('script_episode_change'), accountId: input.accountId,
        scriptId: input.scriptId, kind: input.as?.kind ?? outcome.record.kind, summary: input.as?.note ?? outcome.record.note, undo: outcome.record.undo })
      return { outcome, locale }
    })
    return { ...result.outcome, locale: result.locale, episodes: await this.listEpisodes(input.accountId, input.scriptId) }
  }

  private async renumber(tx: MinaDbClient, accountId: string, scriptId: string, locale: ScriptLocale, order: string[], titledAs = new Map<string, number>()) {
    const rows = await tx.select().from(scriptEpisodes).where(and(eq(scriptEpisodes.accountId, accountId), inArray(scriptEpisodes.id, order)))
    if (rows.length !== order.length || rows.some(row => row.deletedAt)) throw new Error('SCRIPT_EPISODE_ORDER_INVALID')
    const before = new Map(rows.map(row => [row.id, row]))
    const at = new Date()
    // Park, then place: no two live episodes share a number at any statement.
    for (const [index, id] of order.entries()) await tx.update(scriptEpisodes).set({ number: -(index + 1) - PARKED }).where(eq(scriptEpisodes.id, id))
    for (const [index, id] of order.entries()) {
      const row = before.get(id)!, number = index + 1, previous = titledAs.get(id) ?? row.number
      await tx.update(scriptEpisodes).set({ number, updatedAt: at, ...(previous !== number && row.title === episodeTitle(locale, previous) ? { title: episodeTitle(locale, number) } : {}) })
        .where(eq(scriptEpisodes.id, id))
      if (previous === number) continue
      const documents = await tx.select({ id: scriptDocuments.id, title: scriptDocuments.title }).from(scriptDocuments)
        .where(and(eq(scriptDocuments.accountId, accountId), eq(scriptDocuments.episodeId, id)))
      for (const document of documents) {
        const title = renumberTitle(document.title, locale, previous, number)
        if (title !== document.title) await tx.update(scriptDocuments).set({ title }).where(eq(scriptDocuments.id, document.id))
      }
    }
    await tx.update(scripts).set({ totalEpisodes: order.length, updatedAt: at }).where(and(eq(scripts.id, scriptId), eq(scripts.accountId, accountId)))
  }

  private async listEpisodes(accountId: string, scriptId: string): Promise<Array<Pick<ScriptEpisode, 'id' | 'number' | 'title'>>> {
    return this.db.select({ id: scriptEpisodes.id, number: scriptEpisodes.number, title: scriptEpisodes.title }).from(scriptEpisodes)
      .where(and(eq(scriptEpisodes.accountId, accountId), eq(scriptEpisodes.scriptId, scriptId), isNull(scriptEpisodes.deletedAt))).orderBy(asc(scriptEpisodes.number))
  }
}
