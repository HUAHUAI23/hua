/**
 * The content one turn answers from: a release (immutable, cached per process)
 * or, in the trial console, the current drafts. Everything the agent may read
 * is here in full.
 */
import type { HelpArea, HelpLocale, HelpSection } from '@mina/contracts/modules/product-help'

import { buildLexicalIndex, type LexicalIndex } from '../domain/ranking'
import { cutSections, sectionContentHash } from '../domain/sections'
import type { HelpRepository, RevisionRow, SettingsRow } from '../help.repository'

export interface SnapshotSection extends HelpSection {
  locale: HelpLocale
  contentHash: string
}

export interface SnapshotArticle {
  key: string
  locale: HelpLocale
  title: string
  summary: string
  body: string
  areas: HelpArea[]
}

export interface HelpSettingsView {
  prompts: Partial<Record<HelpLocale, string>>
  recommendedModel: string | undefined
  suggestions: Record<string, string[]>
  version: number
}

export interface HelpContentSnapshot {
  /** Undefined for drafts: nothing is indexed for them. */
  releaseId: string | undefined
  settings: HelpSettingsView
  articles: SnapshotArticle[]
  sections: Map<string, SnapshotSection>
  lexical: LexicalIndex
}

const settingsView = (row: SettingsRow | undefined): HelpSettingsView => ({
  prompts: row?.prompts ?? {},
  recommendedModel: row?.recommendedModel ?? undefined,
  suggestions: row?.suggestions ?? {},
  version: row?.version ?? 0,
})

const assemble = (releaseId: string | undefined, settings: HelpSettingsView, articles: SnapshotArticle[], sections: SnapshotSection[]): HelpContentSnapshot => ({
  releaseId,
  settings,
  articles,
  sections: new Map(sections.map(section => [section.sectionId, section])),
  lexical: buildLexicalIndex(sections.map(section => ({ ...section, id: section.sectionId }))),
})

/** Cuts revisions into sections the way publishing does; ids derive from the revision and position. */
export function sectionsOf(key: string, revision: Pick<RevisionRow, 'id' | 'locale' | 'title' | 'body' | 'areas'>, idPrefix: string): SnapshotSection[] {
  return cutSections({ title: revision.title, body: revision.body }).map(section => ({
    sectionId: `${idPrefix}${revision.id.replace(/^help_rev_/, '')}_${section.position}`,
    articleKey: key,
    title: revision.title,
    headingPath: section.headingPath,
    body: section.body,
    areas: revision.areas,
    locale: revision.locale,
    contentHash: sectionContentHash({ title: revision.title, headingPath: section.headingPath, body: section.body }),
  }))
}

export class HelpContentStore {
  readonly #releases = new Map<string, Promise<HelpContentSnapshot>>()

  constructor(private readonly repository: HelpRepository) {}

  /** The active release, or undefined before anything is published. */
  async active(): Promise<HelpContentSnapshot | undefined> {
    const active = await this.repository.active()
    return active ? this.release(active.releaseId) : undefined
  }

  release(releaseId: string): Promise<HelpContentSnapshot> {
    let loading = this.#releases.get(releaseId)
    if (!loading) {
      loading = this.load(releaseId)
      loading.catch(() => this.#releases.delete(releaseId))
      // A handful of releases are ever in use at once; older ones are dropped.
      if (this.#releases.size >= 8) this.#releases.delete(this.#releases.keys().next().value!)
      this.#releases.set(releaseId, loading)
    }
    return loading
  }

  /** The drafts as they would be published now, for the trial console. */
  async drafts(): Promise<HelpContentSnapshot> {
    const [drafts, settings] = await Promise.all([this.repository.draftRevisions(), this.repository.latestSettings()])
    const articles = drafts.map(({ key, revision }) => articleOf(key, revision))
    const sections = drafts.flatMap(({ key, revision }) => sectionsOf(key, revision, 'draft_'))
    return assemble(undefined, settingsView(settings), articles, sections)
  }

  private async load(releaseId: string): Promise<HelpContentSnapshot> {
    const release = await this.repository.findRelease(releaseId)
    if (!release) throw new Error(`Help release ${releaseId} is missing.`)
    const [revisions, rows, settings] = await Promise.all([
      this.repository.revisionsWithKeys(release.manifest.articleRevisionIds),
      this.repository.sections(releaseId),
      release.manifest.settingsRevisionId ? this.repository.findSettings(release.manifest.settingsRevisionId) : Promise.resolve(undefined),
    ])
    const articles = revisions.map(({ key, revision }) => articleOf(key, revision))
    const sections = rows.map((row): SnapshotSection => ({
      sectionId: row.id, articleKey: row.articleKey, title: row.title, headingPath: row.headingPath,
      body: row.body, areas: row.areas, locale: row.locale, contentHash: row.contentHash,
    }))
    return assemble(releaseId, settingsView(settings), articles, sections)
  }
}

const articleOf = (key: string, revision: RevisionRow): SnapshotArticle => ({
  key, locale: revision.locale, title: revision.title, summary: revision.summary, body: revision.body, areas: revision.areas,
})

export { settingsView }
