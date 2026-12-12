/**
 * Cuts an article into sections at its headings. A section is the unit of
 * retrieval and citation, so it is never cut inside: a long section stays
 * whole, and text inside a code fence is never mistaken for a heading.
 */
import { createHash } from 'node:crypto'

export interface ArticleSectionInput {
  title: string
  body: string
}

export interface CutSection {
  headingPath: string[]
  body: string
  position: number
}

const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const fence = /^\s*(```|~~~)/

export function cutSections(article: ArticleSectionInput): CutSection[] {
  const sections: CutSection[] = []
  const path: Array<{ level: number; text: string }> = []
  let lines: string[] = []
  let currentPath: string[] = []
  let inFence = false
  const flush = () => {
    const body = lines.join('\n').trim()
    if (body) sections.push({ headingPath: currentPath, body, position: sections.length })
    lines = []
  }
  for (const line of article.body.split(/\r?\n/)) {
    if (fence.test(line)) inFence = !inFence
    const match = inFence ? null : heading.exec(line)
    if (!match) { lines.push(line); continue }
    flush()
    const level = match[1]!.length
    while (path.length && path[path.length - 1]!.level >= level) path.pop()
    path.push({ level, text: match[2]! })
    currentPath = path.map(entry => entry.text)
    // The heading stays in the section: it is part of what the section says.
    lines.push(line)
  }
  flush()
  // A section that is only a heading (its content lives in sub-sections) still says something;
  // an article with no text at all has no sections.
  return sections
}

export const sectionContentHash = (input: { title: string; headingPath: readonly string[]; body: string }): string =>
  createHash('sha256').update(JSON.stringify([input.title, input.headingPath, input.body])).digest('hex')

export const revisionContentHash = (input: { title: string; summary: string; body: string; areas: readonly string[] }): string =>
  createHash('sha256').update(JSON.stringify([input.title, input.summary, input.body, [...input.areas].sort()])).digest('hex')
