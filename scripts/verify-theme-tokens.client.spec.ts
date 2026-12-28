/** Regression tests for `hua/scripts/verify-theme-tokens.ts`. */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectDefinedThemeTokens,
  findUndefinedThemeTokenReferences,
} from '../hua/scripts/verify-theme-tokens.ts'

const tempDirs: string[] = []

function createFixtureRoot(themeCss: string, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'hua-verify-theme-tokens-'))
  tempDirs.push(root)
  const themeDir = join(root, 'packages', 'client', 'ui-theme', 'src', 'styles')
  mkdirSync(themeDir, { recursive: true })
  writeFileSync(join(themeDir, 'design-platform.css'), themeCss, 'utf8')
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(root, relPath)
    mkdirSync(join(fullPath, '..'), { recursive: true })
    writeFileSync(fullPath, content, 'utf8')
  }
  return root
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('verify-theme-tokens', () => {
  it('accepts all --ds* references in the repository hua/packages tree', () => {
    expect(findUndefinedThemeTokenReferences()).toEqual([])
  })

  it('accepts references whose tokens are defined in ui-theme and ignores block comments', () => {
    const root = createFixtureRoot(
      'body {\n  --dsw-alias-bg-base: #fff;\n  --dsw-alias-label-primary: #000;\n}\n',
      {
        'hua/packages/client/ui-sample/src/client/sample.module.css': [
          '/* Example: var(--dsw-alias-commented-out) */',
          '.root { background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); }',
        ].join('\n'),
      },
    )
    expect(collectDefinedThemeTokens(root)).toEqual(new Set(['--dsw-alias-bg-base', '--dsw-alias-label-primary']))
    expect(findUndefinedThemeTokenReferences(root)).toEqual([])
  })

  it.each(['--dsh-frame-top-clearance', '--dsh-frame-overlay-top'])('accepts %s from AppFrame without exposing its private variables', (token) => {
    const file = 'hua/packages/client/ui-sample/src/client/dialog.module.css'
    const root = createFixtureRoot(':root { --dsw-alias-bg-base: white; }', {
      'packages/client/ui-layout/src/client/AppFrame.module.css':
        `:global(html[data-windows-titlebar]) { ${token}: 20px; --dsh-private: 1px; }`,
      [file]: `.page { top: var(${token}, 0px); left: var(--dsh-private); }`,
    })
    expect(findUndefinedThemeTokenReferences(root)).toEqual([{ file, line: 1, token: '--dsh-private' }])
  })

  it.each(['--dsh-frame-top-clearance', '--dsh-frame-overlay-top'])('rejects %s when its declaration is commented out, even with a fallback', (token) => {
    const file = 'hua/packages/client/ui-sample/src/client/dialog.module.css'
    const root = createFixtureRoot(':root { --dsw-alias-bg-base: white; }', {
      'packages/client/ui-layout/src/client/AppFrame.module.css': `/* ${token}: 20px; */`,
      [file]: `.page { top: var(${token}, 0px); }`,
    })
    expect(findUndefinedThemeTokenReferences(root)).toEqual([{ file, line: 1, token }])
  })

  it.each([
    '--dsh-composer-height',
    '--dsh-composer-side-clearance',
    '--dsh-composer-card-max-width',
  ])('accepts %s only when declared by ConversationRoot', (token) => {
    const file = 'hua/packages/client/ui-sample/src/client/intro.module.css'
    const files = { [file]: `.intro { bottom: var(${token}, 152px); left: var(--dsh-private); }` }
    const theme = ':root { --dsw-alias-bg-base: white; }'
    const root = createFixtureRoot(theme, {
      ...files,
      'packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css':
        `.root { ${token}: initial; --dsh-private: 1px; }`,
    })
    expect(findUndefinedThemeTokenReferences(root)).toEqual([{ file, line: 1, token: '--dsh-private' }])
    expect(findUndefinedThemeTokenReferences(createFixtureRoot(theme, files))).toContainEqual({
      file, line: 1, token,
    })
  })

  it('accepts only public sidebar spacing declared by SidebarRoot', () => {
    const file = 'hua/packages/client/ui-sample/src/client/account.module.css'
    const root = createFixtureRoot(':root { --dsw-alias-bg-base: white; }', {
      'packages/client/ui-sidebar/src/client/SidebarRoot.module.css':
        '.root { --dsh-sidebar-label-gap: 6px; --dsh-sidebar-row-padding: 12px; --dsh-sidebar-private: 1px; }',
      [file]: [
        '.row { gap: var(--dsh-sidebar-label-gap); padding: var(--dsh-sidebar-row-padding);',
        '  border-width: var(--dsh-sidebar-paint-inset); margin: var(--dsh-sidebar-private); }',
      ].join('\n'),
    })
    expect(findUndefinedThemeTokenReferences(root)).toEqual([
      { file, line: 2, token: '--dsh-sidebar-paint-inset' },
      { file, line: 2, token: '--dsh-sidebar-private' },
    ])
  })

  it('rejects undefined --ds* references in CSS and TSX files', () => {
    const root = createFixtureRoot(
      'body {\n  --dsw-alias-bg-base: #fff;\n}\n',
      {
        'hua/packages/client/ui-sample/src/client/sample.module.css': [
          '.card {',
          '  background: var(--dsw-alias-bg-l1);',
          '  color: var(--dsw-alias-missing-text, #000);',
          '}',
        ].join('\n'),
        'hua/packages/client/ui-sample/src/client/sample.tsx': [
          'export const style = {',
          '  borderColor: "var(--dsh-undefined-border)",',
          '}',
        ].join('\n'),
      },
    )
    expect(findUndefinedThemeTokenReferences(root)).toEqual([
      {
        file: 'hua/packages/client/ui-sample/src/client/sample.module.css',
        line: 2,
        token: '--dsw-alias-bg-l1',
      },
      {
        file: 'hua/packages/client/ui-sample/src/client/sample.module.css',
        line: 3,
        token: '--dsw-alias-missing-text',
      },
      {
        file: 'hua/packages/client/ui-sample/src/client/sample.tsx',
        line: 2,
        token: '--dsh-undefined-border',
      },
    ])
  })

  it('reports the token line when a var() reference spans multiple lines', () => {
    const file = 'hua/packages/example.css'
    const root = createFixtureRoot('body { --dsw-alias-bg-base: #fff; }', {
      [file]: '.example {\n  color: var(\n    --dsw-alias-missing, red\n  );\n}',
    })
    expect(findUndefinedThemeTokenReferences(root)).toEqual([
      { file, line: 3, token: '--dsw-alias-missing' },
    ])
  })

  it('fails loudly when ui-theme defines no --ds* tokens', () => {
    const root = createFixtureRoot('body { color: black; }\n', {})
    expect(() => collectDefinedThemeTokens(root)).toThrow('no --ds* definitions found')
  })
})
