/** Regression tests for Hua Client Remote namespace-service and duplicate-mount verification. */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  createProbeDescriptor,
  findDuplicateClientRemoteMounts,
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

  it('mounts every built shipped Hua ./remote bundle together when artifacts are present', async () => {
    const contributions = await loadBuiltHuaRemoteContributions(undefined, { requireBuilt: false })
    if (contributions.length === 0) return
    await expect(verifyRemoteContributions(contributions)).resolves.toBeUndefined()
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
})
