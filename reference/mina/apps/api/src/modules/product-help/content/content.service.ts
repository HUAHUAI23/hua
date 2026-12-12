/**
 * Help content administration: articles are revised per locale, settings are
 * revised, and publishing freezes both into an immutable release that one
 * pointer selects. Rolling back moves the pointer; nothing is rewritten.
 */
import { createHash } from 'node:crypto'
import type {
  AdminHelpArticle, AdminHelpFeedbackView, AdminHelpReleasesView, AdminHelpSettings, HelpLocale, HelpReleaseChange,
  HelpSectionRef, SaveHelpArticleRevision, SaveHelpSettings,
} from '@mina/contracts/modules/product-help'

import type { AuthActor } from '../../accounts/auth-context'
import { assertAdmin, assertOperator } from '../../accounts/authorization'
import { revisionContentHash } from '../domain/sections'
import { helpErrors } from '../help-errors'
import type { HelpRepository, RevisionRow } from '../help.repository'
import type { HelpModelAccess } from '../ports'
import type { HelpIndexService } from '../retrieval/index.service'
import { sectionsOf, type HelpContentStore } from './snapshot'

const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll('-', '')}`
const iso = (date: Date) => date.toISOString()

const revisionView = (row: RevisionRow) => ({
  id: row.id, articleId: row.articleId, locale: row.locale, version: row.version, title: row.title,
  summary: row.summary, body: row.body, areas: row.areas, createdAt: iso(row.createdAt),
})

export class HelpContentService {
  constructor(
    private readonly repository: HelpRepository,
    private readonly store: HelpContentStore,
    private readonly index: HelpIndexService,
    private readonly models: Pick<HelpModelAccess, 'platformModels'>,
  ) {}

  /* ---------- articles (operators) ---------- */

  async listArticles(actor: AuthActor): Promise<AdminHelpArticle[]> {
    assertOperator(actor)
    const [rows, active] = await Promise.all([this.repository.listArticles(), this.store.active()])
    const published = new Map<string, Set<string>>()
    // What the active release holds for each article, by locale, as revision ids.
    if (active) {
      const release = await this.repository.findRelease(active.releaseId!)
      const revisions = await this.repository.revisions(release?.manifest.articleRevisionIds ?? [])
      for (const revision of revisions) published.set(revision.articleId, new Set([...published.get(revision.articleId) ?? [], revision.id]))
    }
    return rows.map(({ article, latest }) => {
      const inRelease = published.get(article.id) ?? new Set<string>()
      const unpublishedLocales = article.archivedAt
        ? (inRelease.size ? latest.map(revision => revision.locale) : [])
        : latest.filter(revision => !inRelease.has(revision.id)).map(revision => revision.locale)
      return {
        id: article.id, key: article.key, archived: Boolean(article.archivedAt),
        revisions: latest.map(revisionView), unpublishedLocales: [...new Set(unpublishedLocales)], createdAt: iso(article.createdAt),
      }
    })
  }

  async createArticle(actor: AuthActor, key: string): Promise<AdminHelpArticle> {
    assertOperator(actor)
    const id = newId('help_article')
    if (!await this.repository.createArticle({ id, key, createdBy: actor.userId })) throw helpErrors.articleKeyTaken()
    return this.article(actor, id)
  }

  async article(actor: AuthActor, id: string): Promise<AdminHelpArticle> {
    const found = (await this.listArticles(actor)).find(article => article.id === id)
    if (!found) throw helpErrors.notFound()
    return found
  }

  async saveRevision(actor: AuthActor, articleId: string, input: SaveHelpArticleRevision): Promise<AdminHelpArticle> {
    assertOperator(actor)
    if (!await this.repository.findArticle(articleId)) throw helpErrors.notFound()
    const latest = await this.repository.latestRevision(articleId, input.locale)
    if ((latest?.version ?? 0) !== input.baseVersion) throw helpErrors.staleEdit()
    const areas = [...new Set(input.areas)]
    const contentHash = revisionContentHash({ ...input, areas })
    // Saving what is already there is not a new version.
    if (!latest || latest.contentHash !== contentHash) {
      const inserted = await this.repository.insertRevision({
        id: newId('help_rev'), articleId, locale: input.locale, version: input.baseVersion + 1,
        title: input.title, summary: input.summary, body: input.body, areas, contentHash, createdBy: actor.userId,
      })
      if (!inserted) throw helpErrors.staleEdit()
    }
    return this.article(actor, articleId)
  }

  async setArchived(actor: AuthActor, articleId: string, archived: boolean): Promise<AdminHelpArticle> {
    assertOperator(actor)
    if (!await this.repository.findArticle(articleId)) throw helpErrors.notFound()
    await this.repository.setArchived(articleId, archived)
    return this.article(actor, articleId)
  }

  /* ---------- settings (administrators) ---------- */

  async settings(actor: AuthActor): Promise<AdminHelpSettings> {
    assertAdmin(actor)
    const [latest, active] = await Promise.all([this.repository.latestSettings(), this.store.active()])
    return {
      prompts: latest?.prompts ?? {},
      ...(latest?.recommendedModel ? { recommendedModel: latest.recommendedModel } : {}),
      suggestions: latest?.suggestions ?? {},
      version: latest?.version ?? 0,
      published: (active?.settings.version ?? 0) === (latest?.version ?? 0),
    }
  }

  async saveSettings(actor: AuthActor, input: SaveHelpSettings): Promise<AdminHelpSettings> {
    assertAdmin(actor)
    const latest = await this.repository.latestSettings()
    if ((latest?.version ?? 0) !== input.baseVersion) throw helpErrors.staleEdit()
    if (input.recommendedModel && !(await this.models.platformModels()).includes(input.recommendedModel)) throw helpErrors.recommendedModelUnavailable()
    const suggestions = Object.fromEntries(Object.entries(input.suggestions).filter(([, items]) => items.length))
    const inserted = await this.repository.insertSettings({
      id: newId('help_settings'), version: input.baseVersion + 1, prompts: input.prompts,
      recommendedModel: input.recommendedModel || null, suggestions, createdBy: actor.userId,
    })
    if (!inserted) throw helpErrors.staleEdit()
    return this.settings(actor)
  }

  /* ---------- releases (operators) ---------- */

  async releases(actor: AuthActor): Promise<AdminHelpReleasesView> {
    assertOperator(actor)
    const [releases, active, drafts, latestSettings] = await Promise.all([
      this.repository.listReleases(), this.repository.active(), this.repository.draftRevisions(), this.repository.latestSettings(),
    ])
    const activeRelease = releases.find(release => release.id === active?.releaseId) ?? (active ? await this.repository.findRelease(active.releaseId) : undefined)
    const current = await this.repository.revisionsWithKeys(activeRelease?.manifest.articleRevisionIds ?? [])
    const settingsVersions = new Map((await Promise.all(releases.map(release => release.manifest.settingsRevisionId
      ? this.repository.findSettings(release.manifest.settingsRevisionId) : Promise.resolve(undefined))))
      .flatMap((row, index) => row ? [[releases[index]!.id, row.version] as const] : []))
    return {
      releases: releases.map(release => ({
        id: release.id, sequence: release.sequence, articleCount: release.manifest.articleRevisionIds.length,
        settingsVersion: settingsVersions.get(release.id) ?? 0, active: release.id === active?.releaseId, createdAt: iso(release.createdAt),
      })),
      activeRevision: active?.revision ?? 0,
      pending: changes(current, drafts),
      settingsChanged: (latestSettings?.id ?? null) !== (activeRelease?.manifest.settingsRevisionId ?? null),
    }
  }

  async publish(actor: AuthActor, expectedActiveRevision: number): Promise<AdminHelpReleasesView> {
    assertOperator(actor)
    const [drafts, settings] = await Promise.all([this.repository.draftRevisions(), this.repository.latestSettings()])
    if (!drafts.length) throw helpErrors.nothingToPublish()
    const releaseId = newId('help_release')
    const articleRevisionIds = drafts.map(draft => draft.revision.id).sort()
    const manifest = { articleRevisionIds, settingsRevisionId: settings?.id ?? null }
    const sections = drafts.flatMap(({ key, revision }) => sectionsOf(key, revision, `hs_${releaseId.slice(-12)}_`).map((section, position) => ({
      id: section.sectionId, releaseId, articleRevisionId: revision.id, articleKey: key, locale: section.locale, title: section.title,
      headingPath: section.headingPath, body: section.body, areas: section.areas, position, contentHash: section.contentHash,
    })))
    const published = await this.repository.publish({
      release: { id: releaseId, manifest, manifestHash: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'), createdBy: actor.userId },
      sections,
      expectedRevision: expectedActiveRevision,
    })
    if (!published) throw helpErrors.releaseConflict()
    await this.index.releaseActivated(releaseId)
    return this.releases(actor)
  }

  async activate(actor: AuthActor, releaseId: string, expectedActiveRevision: number): Promise<AdminHelpReleasesView> {
    assertOperator(actor)
    if (!await this.repository.findRelease(releaseId)) throw helpErrors.notFound()
    if (!await this.repository.activate(releaseId, expectedActiveRevision)) throw helpErrors.releaseConflict()
    await this.index.releaseActivated(releaseId)
    return this.releases(actor)
  }

  /* ---------- feedback (operators) ---------- */

  async feedback(actor: AuthActor, rating: 'up' | 'down'): Promise<AdminHelpFeedbackView> {
    assertOperator(actor)
    const [rows, counts] = await Promise.all([
      this.repository.feedback(rating),
      this.repository.retrievalCounts(new Date(Date.now() - 30 * 86_400_000)),
    ])
    const lexical: Record<string, number> = {}
    let hybrid = 0, search = 0
    for (const row of counts) {
      if (row.mode === 'search') search += row.n
      else if (row.retrievalMode === 'hybrid') hybrid += row.n
      else lexical[row.reason ?? 'unknown'] = (lexical[row.reason ?? 'unknown'] ?? 0) + row.n
    }
    return {
      items: rows.map(({ feedback, answer, question }) => ({
        messageId: answer.id, conversationId: answer.conversationId, rating: feedback.rating,
        ...(feedback.note ? { note: feedback.note } : {}),
        question: (question?.parts ?? []).flatMap(part => part.type === 'text' && 'text' in part ? [part.text] : []).join('\n'),
        answer: answer.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join(''),
        ...(question?.context ? { context: question.context } : {}),
        ...(answer.retrieval ? { retrieval: answer.retrieval } : {}),
        sources: answer.parts.flatMap((part): HelpSectionRef[] => part.type === 'source' ? [part.section] : []),
        createdAt: iso(feedback.updatedAt),
      })),
      retrieval: { hybrid, lexical, search },
    }
  }
}

/** What publishing the drafts would change against the active release, per article and locale. */
function changes(current: ReadonlyArray<{ key: string; revision: RevisionRow }>, drafts: ReadonlyArray<{ key: string; revision: RevisionRow }>): HelpReleaseChange[] {
  const at = (key: string, locale: HelpLocale) => `${key}\u0000${locale}`
  const before = new Map(current.map(entry => [at(entry.key, entry.revision.locale), entry]))
  const after = new Map(drafts.map(entry => [at(entry.key, entry.revision.locale), entry]))
  const result: HelpReleaseChange[] = []
  for (const [slot, entry] of after) {
    const previous = before.get(slot)
    if (!previous) result.push({ articleKey: entry.key, locale: entry.revision.locale, title: entry.revision.title, change: 'added' })
    else if (previous.revision.id !== entry.revision.id) result.push({ articleKey: entry.key, locale: entry.revision.locale, title: entry.revision.title, change: 'changed' })
  }
  for (const [slot, entry] of before) {
    if (!after.has(slot)) result.push({ articleKey: entry.key, locale: entry.revision.locale, title: entry.revision.title, change: 'removed' })
  }
  return result.sort((a, b) => a.articleKey.localeCompare(b.articleKey) || a.locale.localeCompare(b.locale))
}
