import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { PromptPackChainKeySchema, type PromptPackChainKey } from '@mina/contracts/modules/agent/chain'
import { minaLocales, type MinaLocale } from '@mina/i18n'

import type { DefaultPromptModule } from '../../core/chain-module'

/**
 * Build-time reader for the authored markdown pack. Runtime code must
 * not import this module: chains read the compiled `generated.ts`, so
 * the server bundle never touches the filesystem for prompts.
 */
export const promptPackDir = import.meta.dir

/** Mirror of `ReplacePromptModulesRequestSchema`'s upper bound. */
const maxModulesPerScope = 50
const maxNameLength = 160
const maxContentLength = 50_000

const headingPattern = /^##\s+(.+?)\s*$/
const fencePattern = /^\s*(`{3,}|~{3,})/
const disabledMarkerPattern = /^<!--\s*enabled:\s*false\s*-->$/i

export interface PromptPackSection {
  body: string
  isEnabled: boolean
  name: string
}

export interface PromptPackScope {
  chainKey: PromptPackChainKey
  items: DefaultPromptModule[]
  locale: MinaLocale
}

export interface PromptPack {
  description: string
  name: string
  scopes: PromptPackScope[]
}

/**
 * Split a markdown file into `## ` sections. Headings inside fenced
 * code blocks stay content, so a prompt module may embed markdown
 * examples without breaking the file into pieces.
 */
export const parsePromptPackSections = (source: string): PromptPackSection[] => {
  const sections: PromptPackSection[] = []
  let current: { isEnabled: boolean; lines: string[]; name: string } | undefined
  let fenceChar: string | undefined

  const flush = (): void => {
    if (!current) {
      return
    }
    sections.push({ body: current.lines.join('\n').trim(), isEnabled: current.isEnabled, name: current.name })
    current = undefined
  }

  for (const line of source.split(/\r?\n/)) {
    const fence = fencePattern.exec(line)
    if (fence?.[1]) {
      const marker = fence[1][0]
      if (!fenceChar) {
        fenceChar = marker
      } else if (fenceChar === marker) {
        fenceChar = undefined
      }
    }

    const heading = fenceChar ? undefined : headingPattern.exec(line)
    if (heading?.[1]) {
      flush()
      current = { isEnabled: true, lines: [], name: heading[1] }
      continue
    }
    if (!current) {
      continue
    }
    if (!fenceChar && disabledMarkerPattern.test(line.trim())) {
      current.isEnabled = false
      continue
    }
    current.lines.push(line)
  }

  flush()
  return sections
}

const parseModuleFile = (source: string, label: string): DefaultPromptModule[] => {
  const sections = parsePromptPackSections(source).filter((section) => section.body.length > 0)
  if (sections.length === 0) {
    throw new Error(`Prompt pack file ${label} has no "## <module name>" sections with content.`)
  }
  if (sections.length > maxModulesPerScope) {
    throw new Error(`Prompt pack file ${label} declares ${sections.length} modules; the API accepts at most ${maxModulesPerScope}.`)
  }

  const seen = new Set<string>()
  return sections.map((section) => {
    if (section.name.length > maxNameLength) {
      throw new Error(`Prompt pack module name in ${label} exceeds ${maxNameLength} characters: "${section.name}".`)
    }
    if (section.body.length > maxContentLength) {
      throw new Error(`Prompt pack module "${section.name}" in ${label} exceeds ${maxContentLength} characters.`)
    }
    if (seen.has(section.name)) {
      throw new Error(`Prompt pack file ${label} declares "${section.name}" twice.`)
    }
    seen.add(section.name)
    return { content: section.body, isEnabled: section.isEnabled, name: section.name }
  })
}

const readPackFile = (dir: string, relativePath: string): string => {
  try {
    return readFileSync(join(dir, relativePath), 'utf8')
  } catch {
    throw new Error(`Prompt pack file is missing: ${relativePath}. Every chain key needs one file per locale.`)
  }
}

const requireSection = (sections: PromptPackSection[], name: string, label: string): string => {
  const section = sections.find((entry) => entry.name.toLowerCase() === name)
  if (!section || section.body.length === 0) {
    throw new Error(`Prompt pack file ${label} is missing a non-empty "## ${name}" section.`)
  }
  return section.body
}

/**
 * Read the authored pack from disk. Scopes are derived from the chain
 * key enum, so adding a chain fails the compile until its prompt files
 * exist instead of silently shipping an empty scope.
 */
export const loadPromptPack = (dir: string = promptPackDir): PromptPack => {
  const packSections = parsePromptPackSections(readPackFile(dir, 'pack.md'))
  const scopes: PromptPackScope[] = []

  for (const locale of minaLocales) {
    for (const chainKey of PromptPackChainKeySchema.options) {
      const relativePath = join(locale, `${chainKey}.md`)
      scopes.push({
        chainKey,
        items: parseModuleFile(readPackFile(dir, relativePath), relativePath),
        locale,
      })
    }
  }

  return {
    description: requireSection(packSections, 'description', 'pack.md'),
    name: requireSection(packSections, 'name', 'pack.md'),
    scopes,
  }
}
