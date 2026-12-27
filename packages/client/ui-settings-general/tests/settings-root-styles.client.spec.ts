/** Settings carrier geometry is independent of contributed launcher markup. */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('../src/client/SettingsRoot.module.css', import.meta.url), 'utf8')

it('keeps the indicator carrier full-width without inspecting account state', () => {
  expect(css).toMatch(/\.triggerRow\s*\{[^}]*width: 100%;[^}]*margin: 4px 0;/)
  expect(css).not.toContain('data-signed-out')
  expect(css).toMatch(/\.triggerRow\.railRow\s*\{[^}]*width: 36px;/)
})

it('extends only the macOS page title into the reserved window area', () => {
  const title = css.split(":global(html[data-platform='darwin']) .page .navTitle {")[1]?.split('}')[0]
  expect(title).toContain('margin-top: calc(-1 * var(--dsh-frame-top-clearance, 0px))')
  expect(title).toContain('padding-top: calc(18px + var(--dsh-frame-top-clearance, 0px))')
})
