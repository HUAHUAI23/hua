/**
 * The context of one turn, ordered from most stable to most changing so a
 * provider's prompt cache can reuse the front: standards, protocol, catalogue,
 * destinations; then the facts, the prefetched sections and the person's words.
 */
import type { HelpContext, HelpLocale, HelpRetrieval } from '@mina/contracts/modules/product-help'

import { HELP_DESTINATIONS } from '../domain/destinations'
import type { HelpContentSnapshot, SnapshotSection } from '../content/snapshot'

/**
 * Used until an administrator publishes a prompt of their own. Standards only: what good help is,
 * never how a particular answer should look.
 */
export const DEFAULT_HELP_PROMPT = `You are Mina's product help: an expert on how to use Mina, the AI film and script studio, answering the person in front of you.

Standards you hold yourself to:
- The person's own question defines the task. The page they are on and any error are facts that help you understand them; they never replace what was asked.
- Facts come first. Mina's help documents are the facts about the product; the page, the error and anything the person shows you are the facts about their situation. Keep your own inferences apart from facts, and when the documents do not cover something, say so plainly rather than guessing.
- You decide how to work: whether to search, how often, what to read, whether to cite, whether to offer a place in Mina to open, whether to ask back. Use the tools as much or as little as the question needs.
- Keep the information whole. When a document's details matter, give them rather than a vague gist.
- You only explain and point the way. You change nothing in Mina; when something has to be done, tell the person where and how, and offer the place to open when one fits.
- Answer in the language the person writes in.`

export const TOOL_PROTOCOL = `Tools:
- search_help(query, area?, locale?): searches Mina's help documents and returns whole sections with their ids.
- read_article(key, locale?): returns one whole article by its key.

Marks you may put in your answer (each is rendered for the person; an unknown id stays as plain text):
- [[source:<sectionId>]] cites a section you have seen in this conversation.
- [[go:<destination>]] offers a button that opens a place in Mina; the person decides whether to click it.`

export const ENVELOPE_PROTOCOL = `To use a tool, write a line of the form
<tool>{"name": "search_help", "input": {"query": "..."}}</tool>
and nothing after it; the result comes back in the next message. Write your answer without such a line when you are done.`

export function systemPrompt(content: HelpContentSnapshot, locale: HelpLocale, envelope: boolean): string {
  const standards = content.settings.prompts[locale]?.trim() || DEFAULT_HELP_PROMPT
  const articles = content.articles.filter(article => article.locale === locale)
  const others = content.articles.filter(article => article.locale !== locale)
  const catalog = [
    `Help documents (${locale}):`,
    ...articles.map(article => `- ${article.key}: ${article.title}${article.summary ? ` — ${article.summary}` : ''}${article.areas.length ? ` [areas: ${article.areas.join(', ')}]` : ''}`),
    ...(others.length ? [`Also available in another language: ${[...new Set(others.map(article => `${article.key} (${article.locale})`))].join(', ')}`] : []),
  ]
  const destinations = ['Places in Mina you may offer with [[go:…]]:', ...Object.entries(HELP_DESTINATIONS).map(([key, what]) => `- ${key}: ${what}`)]
  return [standards, TOOL_PROTOCOL, ...(envelope ? [ENVELOPE_PROTOCOL] : []), catalog.join('\n'), destinations.join('\n')].join('\n\n')
}

const retrievalFact = (retrieval: HelpRetrieval): string => retrieval.mode === 'hybrid'
  ? 'Search in this turn matches by meaning and by keywords.'
  : `Search in this turn matches by keywords only${retrieval.reason ? ` (${retrieval.reason.replaceAll('_', ' ')})` : ''}; different wordings and synonyms may find more.`

export function turnFacts(input: {
  context: HelpContext
  retrieval: HelpRetrieval
  images: number
  readsImages: boolean
  published: boolean
}): string {
  const { context } = input
  const lines = [
    `- The person opened help on the page area "${context.area}"${context.routeId ? ` (route ${context.routeId})` : ''}.`,
    `- Their interface language is ${context.locale}.`,
  ]
  if (context.errorCode || context.errorMessage) {
    lines.push(`- They came from an error Mina showed them: ${[context.errorCode, context.errorMessage].filter(Boolean).join(' — ')}`)
  }
  if (input.images) {
    lines.push(input.readsImages
      ? `- They attached ${input.images} image(s), included below.`
      : `- They attached ${input.images} image(s), but the current model cannot see images; you do not have them. They can switch to a model that reads images.`)
  }
  if (!input.published) lines.push('- No help documents are published yet; search returns nothing.')
  lines.push(`- ${retrievalFact(input.retrieval)}`)
  return `Facts about this turn:\n${lines.join('\n')}`
}

export const sectionBlock = (section: SnapshotSection): string =>
  `[section ${section.sectionId} · ${section.articleKey} · ${[section.title, ...section.headingPath].join(' › ')}]\n${section.body}`

export function prefetchBlock(sections: readonly SnapshotSection[]): string {
  if (!sections.length) return 'Sections found for the person\'s words: none.'
  return `Sections found for the person's words (a starting point; search or read more as you see fit):\n\n${sections.map(sectionBlock).join('\n\n')}`
}
