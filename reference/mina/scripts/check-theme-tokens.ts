import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

/**
 * Both themes live in the tokens (`packages/ui/src/styles/globals.css`). A raw palette class or a
 * `dark:` variant is a colour that one theme never sees, which is how the dark theme decays.
 */
const rootDir = process.cwd()
const roots = ['apps/web/src', 'packages/ui/src', 'packages/editor/src']
const skipped = /(\.spec\.|\.test\.|\/test\/|\/test-harnesses\/|routeTree\.gen\.ts$)/

const listSourceFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = join(dir, entry.name)
  if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : listSourceFiles(path)
  return /\.(tsx?|css)$/.test(entry.name) && !skipped.test(path) ? [path] : []
})

const palette = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const rules = [
  {
    pattern: new RegExp(`\\b(?:bg|text|border|ring|fill|stroke|from|via|to|outline|divide|decoration|caret|accent|shadow)-(?:${palette})-\\d{2,3}\\b`),
    message: 'Raw Tailwind palette class; use a semantic token.',
  },
  { pattern: /(?<![\w-])dark:[\w[(!-]/, message: '`dark:` variant; a token carries both themes.' },
]

const violations = roots
  .flatMap((root) => listSourceFiles(join(rootDir, root)))
  .flatMap((file) => readFileSync(file, 'utf8').split('\n').flatMap((line, index) => rules
    .filter((rule) => rule.pattern.test(line))
    .map((rule) => `${relative(rootDir, file)}:${index + 1}: ${rule.message}`)))

if (violations.length > 0) {
  console.error('Theme token check failed:')
  for (const violation of violations) {
    console.error(`- ${violation}`)
  }
  process.exit(1)
}

console.log('Theme token check passed.')
