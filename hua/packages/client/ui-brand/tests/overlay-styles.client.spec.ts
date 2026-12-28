/** Hua overlays draw both their outline and their shadow through ui-theme. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { packageFiles, parseRules, varReferences } from '../../../../../packages/client/ui-theme/tests/stylesheet-scan.ts'

const overlay = /(?:menu|popover|popup|dropdown|tooltip|dialog|toolbar|panel|overlay|notice|hint|alert|breadcrumb|dock|guide|history|searchInput|selectionBar|statusBar|groupModes|outputStrip|\.entry)\b/i

function invalidShadows(css: string): string[] {
  return parseRules(css).flatMap(({ selectors, declarations }) => {
    const floating = selectors.some(selector => overlay.test(selector))
      || declarations.some(([name, value]) => (name === 'position' && value === 'fixed')
        || (name.startsWith('background') && varReferences(value).includes('--dsw-alias-bg-overlay')))
    return declarations.flatMap(([name, value]) => {
      if (name !== 'box-shadow') return []
      const photo = varReferences(value).includes('--dsw-alias-bg-mask-photo')
      const custom = floating && value !== 'none' && value !== 'var(--dsw-elevation-prominent)'
      return photo || custom ? [`${selectors.join(', ')}: ${value}`] : []
    })
  })
}

it('keeps photo masks out of shadows and uses themed elevation on Hua overlays', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const failures = packageFiles(name => name.endsWith('.css'), root)
    .flatMap(file => invalidShadows(readFileSync(file, 'utf8')).map(issue => `${file}: ${issue}`))
  expect(failures).toEqual([])
})

it.each([
  '.thumbnail { box-shadow: 0 2px 4px var(--dsw-alias-bg-mask-photo) }',
  '.contextMenu { box-shadow: 0 12px 32px #0003; }',
  '@media (hover: hover) { .popover:hover { box-shadow: 0 2px 4px rgba(0,0,0,.3); } }',
  '.floating { position: fixed; box-shadow: 0 1px 2px black; }',
])('rejects %s', css => {
  expect(invalidShadows(css)).toHaveLength(1)
})
