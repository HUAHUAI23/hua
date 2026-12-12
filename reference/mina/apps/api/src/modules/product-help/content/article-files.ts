/**
 * Help articles kept as files (docs/help/<locale>/<key>.md): frontmatter with key, title, summary
 * and areas, then the Markdown body. Importing saves them as drafts; publishing stays a person's act.
 */
import { HelpAreaSchema, HelpArticleKeySchema, type HelpArea, type HelpLocale } from '@mina/contracts/modules/product-help'

import type { AuthActor } from '../../accounts/auth-context'
import type { HelpContentService } from './content.service'

export interface HelpArticleFile { key: string; locale: HelpLocale; title: string; summary: string; areas: HelpArea[]; body: string }

const unquote = (value: string) => value.trim().replace(/^"(.*)"$/s, '$1').replace(/^'(.*)'$/s, '$1')

export const parseHelpArticleFile = (text: string, locale: HelpLocale, path: string): HelpArticleFile => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!match) throw new Error(`${path}: frontmatter is missing`)
  const fields = new Map<string, string>()
  for (const line of match[1]!.split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at > 0) fields.set(line.slice(0, at).trim(), unquote(line.slice(at + 1)))
  }
  const key = HelpArticleKeySchema.safeParse(fields.get('key') ?? '')
  if (!key.success) throw new Error(`${path}: key must be lowercase letters, digits and dashes`)
  const title = fields.get('title')?.trim()
  if (!title) throw new Error(`${path}: title is missing`)
  const areas: HelpArea[] = []
  for (const area of (fields.get('areas') ?? '').split(',').map(entry => entry.trim()).filter(Boolean)) {
    const parsed = HelpAreaSchema.safeParse(area)
    if (!parsed.success) throw new Error(`${path}: unknown area ${area}`)
    areas.push(parsed.data)
  }
  return { key: key.data, locale, title, summary: fields.get('summary')?.trim() ?? '', areas, body: match[2]!.trim() }
}

/** Saves each file as its article's latest revision in its locale; unchanged ones make no new version. */
export const importHelpArticles = async (content: HelpContentService, actor: AuthActor, files: readonly HelpArticleFile[]) => {
  const result = { created: 0, saved: 0, unchanged: 0 }
  let articles = await content.listArticles(actor)
  for (const file of files) {
    let article = articles.find(item => item.key === file.key)
    if (!article) {
      article = await content.createArticle(actor, file.key)
      result.created += 1
    }
    const current = article.revisions.find(revision => revision.locale === file.locale)
    const next = await content.saveRevision(actor, article.id, {
      locale: file.locale, title: file.title, summary: file.summary, body: file.body, areas: file.areas, baseVersion: current?.version ?? 0,
    })
    const version = next.revisions.find(revision => revision.locale === file.locale)?.version
    if (version === current?.version) result.unchanged += 1
    else result.saved += 1
    articles = [...articles.filter(item => item.id !== next.id), next]
  }
  return result
}
