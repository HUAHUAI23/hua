/** Check Hua CSS references against ui-theme and public layout variables. */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** A source location referencing an undefined `--ds*` CSS custom property. */
export interface ThemeTokenViolation {
  readonly file: string
  readonly line: number
  readonly token: string
}

const DEFAULT_ROOT = resolve(import.meta.dirname, '../..')
const THEME_STYLES_RELATIVE_DIR = join('packages', 'client', 'ui-theme', 'src', 'styles')
const FRAME_STYLES = 'ui-layout/src/client/AppFrame.module.css'
const CONVERSATION_STYLES = 'ui-conversation/src/client/skeleton/ConversationRoot.module.css'
const SIDEBAR_STYLES = 'ui-sidebar/src/client/SidebarRoot.module.css'
const LAYOUT_TOKENS = [
  [FRAME_STYLES, '--dsh-frame-top-clearance'],
  [FRAME_STYLES, '--dsh-frame-overlay-top'],
  [CONVERSATION_STYLES, '--dsh-composer-height'],
  [CONVERSATION_STYLES, '--dsh-composer-side-clearance'],
  [CONVERSATION_STYLES, '--dsh-composer-card-max-width'],
  [SIDEBAR_STYLES, '--dsh-sidebar-label-gap'],
  [SIDEBAR_STYLES, '--dsh-sidebar-row-padding'],
  [SIDEBAR_STYLES, '--dsh-sidebar-paint-inset'],
] as const
const HUA_PACKAGES_RELATIVE_DIR = join('hua', 'packages')
const SKIP_DIRS = new Set(['node_modules', 'dist', 'lib', '__screenshots__'])
const SOURCE_EXTENSIONS = new Set(['.css', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.html', '.svg'])
const TOKEN_DEFINITION_PATTERN = /(--ds[a-zA-Z0-9_-]*)\s*:/gu
const TOKEN_REFERENCE_PATTERN = /var\(\s*(--ds[a-zA-Z0-9_-]*)/gu

function walkFiles(directory: string, extensions: ReadonlySet<string>): string[] {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (SKIP_DIRS.has(entry.name)) return []
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) return walkFiles(fullPath, extensions)
    const dot = entry.name.lastIndexOf('.')
    const ext = dot >= 0 ? entry.name.slice(dot) : ''
    return extensions.has(ext) ? [fullPath] : []
  })
}

function stripBlockCommentsPreservingLines(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, match => match.replace(/[^\n]/gu, ' '))
}

function* definedTokens(file: string): Iterable<string> {
  const content = stripBlockCommentsPreservingLines(readFileSync(file, 'utf8'))
  for (const match of content.matchAll(TOKEN_DEFINITION_PATTERN)) {
    if (match[1]) yield match[1]
  }
}

/**
 * Collect ui-theme declarations and public layout variables declared by their owners.
 * @param sourceRoot - Repository root directory.
 * @returns Set of defined `--ds*` token names.
 */
export function collectDefinedThemeTokens(sourceRoot = DEFAULT_ROOT): Set<string> {
  const stylesDir = join(sourceRoot, THEME_STYLES_RELATIVE_DIR)
  const cssFiles = walkFiles(stylesDir, new Set(['.css']))
  const tokens = new Set<string>()
  for (const file of cssFiles) {
    for (const name of definedTokens(file)) tokens.add(name)
  }
  if (tokens.size === 0) {
    throw new Error(`verify-theme-tokens: no --ds* definitions found under ${THEME_STYLES_RELATIVE_DIR}`)
  }
  for (const [path, token] of LAYOUT_TOKENS) {
    const file = join(sourceRoot, 'packages', 'client', path)
    if (existsSync(file) && [...definedTokens(file)].includes(token)) tokens.add(token)
  }
  return tokens
}

/**
 * Find every `var(--ds*)` reference in `hua/packages` without a matching public declaration.
 * @param sourceRoot - Repository root directory.
 * @returns List of undefined token references with repository-relative paths and 1-based lines.
 */
export function findUndefinedThemeTokenReferences(sourceRoot = DEFAULT_ROOT): ThemeTokenViolation[] {
  const defined = collectDefinedThemeTokens(sourceRoot)
  const packagesDir = join(sourceRoot, HUA_PACKAGES_RELATIVE_DIR)
  const files = walkFiles(packagesDir, SOURCE_EXTENSIONS)
  const violations: ThemeTokenViolation[] = []

  for (const file of files) {
    const raw = readFileSync(file, 'utf8')
    const content = stripBlockCommentsPreservingLines(raw)
    for (const match of content.matchAll(TOKEN_REFERENCE_PATTERN)) {
      const token = match[1]
      if (!token || defined.has(token)) continue
      const tokenStart = match.index + match[0].length - token.length
      violations.push({
        file: relative(sourceRoot, file).replaceAll('\\', '/'),
        line: content.slice(0, tokenStart).split('\n').length,
        token,
      })
    }
  }

  return violations
}

function verifyThemeTokens(): void {
  const defined = collectDefinedThemeTokens()
  const violations = findUndefinedThemeTokenReferences()
  if (violations.length > 0) {
    console.error(`verify-theme-tokens: found ${String(violations.length)} undefined --ds* reference(s):`)
    for (const violation of violations) {
      console.error(`  ${violation.file}:${String(violation.line)}: ${violation.token}`)
    }
    process.exitCode = 1
    return
  }
  console.log(`verify-theme-tokens: all --ds* references in hua/packages match ${String(defined.size)} public definitions`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyThemeTokens()
}
