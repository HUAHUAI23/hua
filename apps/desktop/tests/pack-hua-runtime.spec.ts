import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  assertPackedRuntimeFiles,
  requiredRuntimePackageFiles,
  selectHuaRuntimePackages,
} from '../scripts/pack-hua-runtime.ts'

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

it('packs both bundles and transitive Hua runtime dependencies while excluding unrelated plugins', () => {
  const root = workspace({
    'hua/bundle/hua-base': { name: '@hua/hua-base', version: '0.1.0', dependencies: { '@hua/ui-layout': 'workspace:^' } },
    'hua/bundle/hua-run': { name: '@hua/hua-run', version: '0.1.0', dependencies: { '@hua/cli-run': 'workspace:^' } },
    'hua/packages/agent/cli-run': { name: '@hua/cli-run', version: '0.1.0' },
    'hua/packages/ui/layout': { name: '@hua/ui-layout', version: '0.1.0', dependencies: { '@hua/canvas': 'workspace:^', react: '^19.0.0' } },
    'hua/packages/canvas/core': { name: '@hua/canvas', version: '0.1.0' },
    'hua/packages/unused/plugin': { name: '@hua/unused', version: '0.1.0' },
  })
  expect(selectHuaRuntimePackages(root).map(member => member.name)).toEqual([
    '@hua/canvas', '@hua/cli-run', '@hua/hua-base', '@hua/hua-run', '@hua/ui-layout',
  ])
})

it('fails when a Hua workspace dependency has no package manifest', () => {
  const root = workspace({
    'hua/bundle/hua-base': { name: '@hua/hua-base', version: '0.1.0', dependencies: { '@hua/missing': 'workspace:^' } },
  })
  expect(() => selectHuaRuntimePackages(root)).toThrow('workspace dependency @hua/missing is missing')
})

it('collects runtime export and bundle patch targets while ignoring declaration-only targets', () => {
  expect(requiredRuntimePackageFiles({
    name: '@hua/sample',
    exports: {
      '.': { types: './lib/types/index.d.ts', default: './lib/index.js' },
      './client': { types: './lib/types/client/index.d.ts', default: './lib/client.js' },
      './package.json': './package.json',
    },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  })).toEqual(['cordis.patch.yml', 'lib/client.js', 'lib/index.js', 'package.json'])
})

it('rejects a packed tarball that omits compiled lib exports', () => {
  expect(() => {
    assertPackedRuntimeFiles('@hua/db', {
      exports: { '.': { types: './lib/types/index.d.ts', default: './lib/index.js' }, './package.json': './package.json' },
    }, ['package/package.json', 'package/src/index.ts'])
  }).toThrow(
    'desktop Hua pack: @hua/db tarball omits declared runtime file(s): lib/index.js',
  )
})

it('requires every workspace Hua runtime package to declare an explicit files list', () => {
  const repositoryRoot = resolve(import.meta.dirname, '..', '..', '..')
  const members = selectHuaRuntimePackages(repositoryRoot)
  const missingFiles = members.filter(member => !Array.isArray(member.manifest.files)).map(member => member.name)
  expect(missingFiles).toEqual([])
})
