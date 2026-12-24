/** Regression tests for Hua Client Remote namespace-service and duplicate-mount verification. */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createProbeDescriptor,
  findDuplicateClientRemoteMounts,
  findUndeclaredClientRemotes,
  loadBuiltHuaRemoteContributions,
  verifyRemoteContributions,
  verifySourceRemoteMethods,
} from '../hua/scripts/verify-client-remotes.ts'

describe('verify-client-remotes', () => {
  it('mounts every shipped Hua source @Remote declaration cleanly on ClientRemoteService', async () => {
    const methods = await verifySourceRemoteMethods()
    expect(methods.length).toBeGreaterThan(0)
    expect(methods.some(entry => entry.namespace === 'connections' && entry.method === 'removeConnection')).toBe(true)
    expect(methods.some(entry => entry.namespace === 'connections' && entry.method === 'remove')).toBe(false)
  })

  it('finds no duplicate ./remote mounts across shipped Hua client plugins', () => {
    expect(findDuplicateClientRemoteMounts()).toEqual([])
  })

  it('loads built remote contributions from fixture packages', async () => {
    const root = createBuiltRemoteFixture()
    try {
      await expect(loadBuiltHuaRemoteContributions(root)).resolves.toEqual([{
        package: '@hua/fixture',
        descriptors: [],
      }])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a missing built remote contribution', async () => {
    const root = createBuiltRemoteFixture()
    try {
      rmSync(join(root, 'hua', 'packages', 'client', 'fixture', 'lib'), { recursive: true, force: true })
      await expect(loadBuiltHuaRemoteContributions(root)).rejects.toThrow(
        'missing built remote descriptor hua/packages/client/fixture/lib/typert.remote-client.js',
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects an invalid built remote contribution export', async () => {
    const root = createBuiltRemoteFixture('export default { package: 1, descriptors: {} }')
    try {
      await expect(loadBuiltHuaRemoteContributions(root)).rejects.toThrow(
        'invalid remote descriptor export in hua/packages/client/fixture/lib/typert.remote-client.js',
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects connections/remove and other namespace-service method collisions', async () => {
    await expect(verifyRemoteContributions([{
      package: '@hua/connections',
      descriptors: [createProbeDescriptor('@hua/connections', 'connections', 'remove')],
    }])).rejects.toThrow('conflicts with its namespace service')

    await expect(verifyRemoteContributions([{
      package: '@hua/playbooks',
      descriptors: [createProbeDescriptor('@hua/playbooks', 'playbooks', 'methods')],
    }])).rejects.toThrow('conflicts with its namespace service')
  })

  it('rejects duplicate remote endpoints across contributions', async () => {
    const descriptor = createProbeDescriptor('@hua/canvas-yjs', 'canvas', 'snapshot')
    await expect(verifyRemoteContributions([
      { package: '@hua/ui-layout', descriptors: [descriptor] },
      { package: '@hua/ui-assets', descriptors: [{ ...descriptor, id: '@hua/ui-assets#canvas/snapshot' }] },
    ])).rejects.toThrow('direct method canvas/snapshot is already mounted')
  })

  it('reports duplicate ./remote mounts across shipped client plugins in a fixture tree', () => {
    const root = mkdtempSync(join(tmpdir(), 'hua-verify-client-remotes-'))
    try {
      mkdirSync(join(root, 'hua', 'bundle', 'hua-base'), { recursive: true })
      writeFileSync(join(root, 'hua', 'bundle', 'hua-base', 'cordis.patch.yml'), [
        '- insert:',
        '    - id: hua-ui-layout',
        "      name: '@hua/ui-layout'",
        '    - id: hua-ui-assets',
        "      name: '@hua/ui-assets'",
      ].join('\n'))
      for (const pkg of ['ui-layout', 'ui-assets']) {
        const dir = join(root, 'hua', 'packages', 'client', pkg)
        mkdirSync(join(dir, 'src', 'client'), { recursive: true })
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@hua/${pkg}` }))
        writeFileSync(
          join(dir, 'src', 'client', 'index.ts'),
          "import canvasRemote from '@hua/canvas-yjs/remote'\nexport async function apply(ctx: any) { await ctx.remote.$mount(canvasRemote) }\n",
        )
      }
      expect(findDuplicateClientRemoteMounts(root)).toEqual([{
        remoteSpecifier: '@hua/canvas-yjs/remote',
        packages: ['@hua/ui-assets', '@hua/ui-layout'],
      }])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('finds an inject declaration for every Remote namespace shipped Hua client plugins read', () => {
    expect(findUndeclaredClientRemotes()).toEqual([])
  })

  it.each([
    ['a namespace the plugin never declares', "ctx.remote.chains.watch('run')", ['chains']],
    ['a namespace declared only for a sibling scope', "ctx.inject(['remote.chains'], () => {}); ctx.remote.chains.watch('run')", ['chains']],
    ['a namespace read through a cast', "(ctx.remote as Partial<typeof ctx.remote>).chains?.watch('run')", ['chains']],
    ['a namespace read through an alias', "const remote = ctx.remote; remote.chains.watch('run')", ['chains']],
    ['a destructured namespace', 'const { chains } = ctx.remote', ['chains']],
    ['a namespace read by an imported helper', 'readChains(ctx)', ['chains']],
    ['a helper whose name matches a declared method', "ctx.inject(['remote.chains'], readChains); ({ readChains() {} }).readChains()", []],
    ['the entry inject export', 'ctx.remote.canvas.list()', []],
    ['an enclosing ctx.inject callback', "ctx.inject(['remote.chains'], scope => { scope.remote.chains.watch('run') })", []],
    ['a helper registered by ctx.inject', "ctx.inject(['remote.chains'], readChains)", []],
    ['Remote service members', 'ctx.remote.$mount(remote)', []],
    ['a store read without inject', "ctx.get('remote.chains')?.watch('run')", []],
  ])('checks %s', (_name, body, expected) => {
    const root = createClientFixture(body)
    try {
      expect(findUndeclaredClientRemotes(root).map(problem => problem.namespace)).toEqual(expected)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('checks reads in files the plugin entry does not reach against every package declaration', () => {
    const root = createClientFixture("ctx.inject(['remote.chains'], () => {})")
    try {
      writeFileSync(
        join(root, 'hua', 'packages', 'client', 'fixture', 'src', 'client', 'detached.ts'),
        'export class Detached {\n  run() {\n    this.ctx.remote.chains.list()\n    this.ctx.remote.documents.list()\n  }\n}\n',
      )
      expect(findUndeclaredClientRemotes(root)).toEqual([
        { file: 'hua/packages/client/fixture/src/client/detached.ts', line: 4, namespace: 'documents' },
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

/** Shipped client package whose `apply` runs `body` with `remote.canvas` declared by the entry. */
function createClientFixture(body: string): string {
  const root = mkdtempSync(join(tmpdir(), 'hua-verify-client-remotes-'))
  const clientDir = join(root, 'hua', 'packages', 'client', 'fixture', 'src', 'client')
  mkdirSync(join(root, 'hua', 'bundle', 'hua-base'), { recursive: true })
  mkdirSync(clientDir, { recursive: true })
  writeFileSync(join(root, 'hua', 'bundle', 'hua-base', 'cordis.patch.yml'), "- insert:\n    - id: hua-fixture\n      name: '@hua/fixture'\n")
  writeFileSync(join(root, 'hua', 'packages', 'client', 'fixture', 'package.json'), JSON.stringify({ name: '@hua/fixture' }))
  writeFileSync(join(clientDir, 'index.ts'), [
    "import { readChains } from './helper.ts'",
    "export const inject = ['remote', 'remote.canvas']",
    `export function apply(ctx) { ${body} }`,
    '',
  ].join('\n'))
  if (body.includes('readChains')) writeFileSync(join(clientDir, 'helper.ts'), "export function readChains(ctx) { ctx.remote.chains.watch('run') }\n")
  return root
}

function createBuiltRemoteFixture(
  remoteSource = 'export default { package: \'@hua/fixture\', descriptors: [] }',
): string {
  const root = mkdtempSync(join(tmpdir(), 'hua-verify-client-remotes-'))
  const packageDir = join(root, 'hua', 'packages', 'client', 'fixture')
  mkdirSync(join(root, 'hua', 'bundle', 'hua-base'), { recursive: true })
  mkdirSync(join(packageDir, 'lib'), { recursive: true })
  writeFileSync(join(root, 'hua', 'bundle', 'hua-base', 'cordis.patch.yml'), [
    '- insert:',
    '    - id: hua-fixture',
    "      name: '@hua/fixture'",
  ].join('\n'))
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({
    name: '@hua/fixture',
    type: 'module',
    exports: { './remote': './lib/typert.remote-client.js' },
  }))
  writeFileSync(join(packageDir, 'lib', 'typert.remote-client.js'), remoteSource)
  return root
}
