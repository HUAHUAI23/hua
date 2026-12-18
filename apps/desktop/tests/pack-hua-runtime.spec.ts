import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { selectHuaRuntimePackages } from '../scripts/pack-hua-runtime.ts'

const roots: string[] = []

function workspace(packages: Record<string, Record<string, unknown>>): string {
  const root = mkdtempSync(join(tmpdir(), 'desktop-hua-runtime-pack-'))
  roots.push(root)
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages:\n  - hua/packages/*/*\n  - hua/bundle/*\n')
  for (const [directory, manifest] of Object.entries(packages)) {
    const packageDirectory = join(root, directory)
    mkdirSync(packageDirectory, { recursive: true })
    writeFileSync(join(packageDirectory, 'package.json'), JSON.stringify(manifest))
  }
  return root
}

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('packs the bundle and transitive Hua runtime dependencies while excluding unrelated plugins', () => {
  const root = workspace({
    'hua/bundle/hua-base': { name: '@hua/hua-base', version: '0.1.0', dependencies: { '@hua/ui-layout': 'workspace:^' } },
    'hua/packages/ui/layout': { name: '@hua/ui-layout', version: '0.1.0', dependencies: { '@hua/canvas': 'workspace:^', react: '^19.0.0' } },
    'hua/packages/canvas/core': { name: '@hua/canvas', version: '0.1.0' },
    'hua/packages/unused/plugin': { name: '@hua/unused', version: '0.1.0' },
  })
  expect(selectHuaRuntimePackages(root).map(member => member.name)).toEqual([
    '@hua/canvas', '@hua/hua-base', '@hua/ui-layout',
  ])
})

it('fails when a Hua workspace dependency has no package manifest', () => {
  const root = workspace({
    'hua/bundle/hua-base': { name: '@hua/hua-base', version: '0.1.0', dependencies: { '@hua/missing': 'workspace:^' } },
  })
  expect(() => selectHuaRuntimePackages(root)).toThrow('workspace dependency @hua/missing is missing')
})
