/**
 * The verify-cordis-config metadata contract: `disabled` is the one entry
 * metadata field whose `!!js` expression the Loader interpolates; every other
 * metadata field must stay static, and a disabled expression must parse.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  bundleManifestPaths,
  bundlePluginDependencyErrors,
  exclusivePlaneRowIds,
  metadataExpressionErrors,
  packageTestFixtureDependencyErrors,
  packageTestPluginDependencyErrors,
  resolvesToPackageSource,
  validateHuaProfileServiceProviders,
} from './verify-cordis-config.ts'

describe('source-plane resolution of configured packages', () => {
  const pkg = join(tmpdir(), 'packages', 'client', 'ui-slots')

  it.each([
    ['a TypeScript source under src', 'src/index.ts'],
    ['the host runtime under src', 'src/index.js'],
    ['a TypeScript source outside src', 'examples/demo/index.ts'],
  ])('accepts %s', (_label, path) => {
    expect(resolvesToPackageSource(pkg, join(pkg, path))).toBe(true)
  })

  it.each([
    ['built declarations', 'lib/types/index.d.ts'],
    ['a built runtime entry', 'lib/index.js'],
    ['a declaration file outside src', 'types/index.d.ts'],
  ])('rejects %s', (_label, path) => {
    expect(resolvesToPackageSource(pkg, join(pkg, path))).toBe(false)
  })

  it('rejects another package and an unresolved specifier', () => {
    expect(resolvesToPackageSource(pkg, join(tmpdir(), 'packages', 'client', 'other', 'src', 'index.ts'))).toBe(false)
    expect(resolvesToPackageSource(pkg, undefined)).toBe(false)
  })
})

describe('verify-cordis-config metadata expressions', () => {
  it('accepts a disabled !!js expression', () => {
    const problems = metadataExpressionErrors(
      { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: { __jsExpr: "process.platform === 'win32'" } },
      '[0]',
    )
    expect(problems).toEqual([])
  })

  it('rejects an expression in a static metadata field', () => {
    const problems = metadataExpressionErrors({ id: { __jsExpr: 'process.platform' }, name: 'pkg' }, '[0]')
    expect(problems).toContain('[0].id: !!js is not interpolated here')
  })

  it('rejects an expression nested below disabled (only the field itself interpolates)', () => {
    const problems = metadataExpressionErrors(
      { id: 'tool-bash', name: 'pkg', disabled: { when: { __jsExpr: 'process.platform' } } },
      '[0]',
    )
    expect(problems).toContain('[0].disabled.when: !!js is not interpolated here')
  })

  it('rejects a disabled expression that does not parse (the loader would fail the boot)', () => {
    const problems = metadataExpressionErrors(
      { id: 'tool-bash', name: 'pkg', disabled: { __jsExpr: 'process.platform ===' } },
      '[0]',
    )
    expect(problems.some(problem => problem.includes('[0].disabled: disabled expression does not parse'))).toBe(true)
  })
})

describe('workspace Bundle discovery and product dependency closures', () => {
  it('allows scoped executors on both planes while retaining other plugin rows', () => {
    expect([...exclusivePlaneRowIds([{ insert: [
      { id: 'native', name: '@deepseek-ai/dsh-tool-registry-native' },
      { id: 'ptc', name: '@deepseek-ai/dsh-tool-registry-ptc' },
      { id: 'tools', name: '@deepseek-ai/dsh-tools' },
      { id: 'group', name: 'cordis:group', group: true, config: [
        { id: 'tool-registry-ptc', name: '@deepseek-ai/dsh-tool-fs' },
      ] },
    ] }])]).toEqual(['tools', 'group', 'tool-registry-ptc'])
  })

  it('discovers a Bundle outside packages/bundle from its manifest declaration', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'dsh-bundle-discovery-'))
    try {
      const bundleDir = join(fixture, 'packages/subagent/example')
      const plainDir = join(fixture, 'packages/bundle/plain')
      mkdirSync(bundleDir, { recursive: true })
      mkdirSync(plainDir, { recursive: true })
      writeFileSync(join(bundleDir, 'package.json'), JSON.stringify({
        name: '@deepseek-ai/dsh-subagent-example',
        dsh: { bundle: { patch: './cordis.patch.yml' } },
      }))
      writeFileSync(join(plainDir, 'package.json'), JSON.stringify({
        name: '@deepseek-ai/dsh-plain',
      }))

      expect(bundleManifestPaths(fixture)).toEqual([
        'packages/subagent/example/package.json',
      ])
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  })

  it('allows a Bundle to mount itself but rejects an undeclared plugin package', () => {
    const manifestPath = 'packages/subagent/example/package.json'
    const file = 'packages/subagent/example/cordis.patch.yml'
    const manifest = {
      name: '@deepseek-ai/dsh-subagent-example',
      dependencies: {},
    }
    const self = { file, name: '@deepseek-ai/dsh-subagent-example' }
    expect(bundlePluginDependencyErrors(manifestPath, manifest, [self])).toEqual([])
    expect(bundlePluginDependencyErrors(manifestPath, {
      ...manifest, optionalDependencies: { '@deepseek-ai/dsh-platform-plugin': 'workspace:*' },
    }, [{ file, name: '@deepseek-ai/dsh-platform-plugin' }])).toEqual([])
    expect(bundlePluginDependencyErrors(manifestPath, manifest, [
      self,
      { file, name: '@deepseek-ai/dsh-missing-plugin' },
    ])).toEqual([
      `${file}: @deepseek-ai/dsh-missing-plugin must be declared in ${manifestPath} dependencies or optionalDependencies`,
    ])
  })
})

describe('package-owned Loader test dependency closures', () => {
  it('requires package test configs to declare each named plugin they load', () => {
    const manifestPath = 'packages/example/owner/package.json'
    const file = 'packages/example/owner/tests/fixtures/cordis.yml'
    const manifest = {
      name: '@deepseek-ai/dsh-owner',
      dependencies: {},
      devDependencies: {
        '@deepseek-ai/dsh-declared': 'workspace:^',
      },
    }
    expect(packageTestPluginDependencyErrors(manifestPath, manifest, [
      { file, name: '@deepseek-ai/dsh-owner' },
      { file, name: '@deepseek-ai/dsh-declared' },
      { file, name: '@deepseek-ai/dsh-missing' },
    ])).toEqual([
      `${file}: @deepseek-ai/dsh-missing must be declared in ${manifestPath} dependencies or devDependencies`,
    ])
  })

  it('requires executable package test fixtures to declare their bare imports', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'dsh-package-test-entrypoint-'))
    try {
      const packageDir = join(fixture, 'packages/example/owner')
      const driverDir = join(packageDir, 'tests/fixtures/loader')
      mkdirSync(driverDir, { recursive: true })
      writeFileSync(join(packageDir, 'package.json'), JSON.stringify({
        name: '@deepseek-ai/dsh-owner',
        devDependencies: {
          '@deepseek-ai/dsh-declared': 'workspace:^',
        },
      }))
      writeFileSync(join(driverDir, 'driver.ts'), [
        "import '@deepseek-ai/dsh-owner'",
        "import '@deepseek-ai/dsh-declared'",
        "import '@deepseek-ai/dsh-missing'",
      ].join('\n'))
      writeFileSync(join(driverDir, 'cordis.yml'), '[]\n')
      writeFileSync(join(driverDir, 'fixture.mjs'), "import '@deepseek-ai/dsh-declared'\n")
      const unrelatedDir = join(packageDir, 'tests/fixtures/unrelated')
      mkdirSync(unrelatedDir, { recursive: true })
      writeFileSync(join(unrelatedDir, 'driver.ts'), "import '@deepseek-ai/dsh-unrelated'\n")

      expect(packageTestFixtureDependencyErrors(fixture)).toEqual([
        'packages/example/owner/tests/fixtures/loader/driver.ts: '
        + '@deepseek-ai/dsh-missing must be declared in '
        + 'packages/example/owner/package.json dependencies or devDependencies',
      ])
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  })

  it('fails loud when package-owned Loader fixtures disappear from the scan', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'dsh-empty-package-test-entrypoint-'))
    try {
      expect(packageTestFixtureDependencyErrors(fixture)).toEqual([
        'package test fixture dependency scan found no package-owned Loader configs',
      ])
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  })
})

describe('Hua product profile service and Remote provider closure', () => {
  it('passes on the shipped Hua base profile', () => {
    expect(validateHuaProfileServiceProviders()).toEqual([])
  }, 20_000)

  it('fails when @hua/tool-* or @hua/ui-* waits on an unmounted Hua Host service or Remote namespace', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'hua-cordis-service-closure-'))
    try {
      const writeJson = (rel: string, value: unknown): void => {
        const full = join(fixture, rel)
        mkdirSync(join(full, '..'), { recursive: true })
        writeFileSync(full, JSON.stringify(value, null, 2))
      }
      const writeText = (rel: string, text: string): void => {
        const full = join(fixture, rel)
        mkdirSync(join(full, '..'), { recursive: true })
        writeFileSync(full, text)
      }

      // @hua/entitlement declares ctx.entitlements, is not mounted and has no waiter; must not cause a failure.
      writeJson('hua/packages/account/entitlement/package.json', { name: '@hua/entitlement' })
      writeText('hua/packages/account/entitlement/src/index.ts', [
        "declare module '@deepseek-ai/cordis' {",
        '  interface Context { entitlements: object }',
        '}',
        'export function apply() {}',
      ].join('\n'))

      // @hua/playbooks declares ctx.playbooks and PlaybooksController (remote.playbooks),
      // and exports PlaybooksController on index.ts, but is omitted from cordis.patch.yml below.
      writeJson('hua/packages/content/playbooks/package.json', { name: '@hua/playbooks' })
      writeText('hua/packages/content/playbooks/src/index.ts', [
        "import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'",
        "declare module '@deepseek-ai/cordis' {",
        '  interface Context { playbooks: object; playbooksRemote: PlaybooksController }',
        '}',
        'export class PlaybooksController extends TypertRemoteService {',
        '  constructor(ctx: object) {',
        "    super(ctx, 'playbooksRemote', { namespace: 'playbooks' })",
        '  }',
        '}',
        'export class PlaybookError extends Error {}',
        'export function apply(ctx: { provide: (k: string, v: object) => void }) {',
        "  ctx.provide('playbooks', {})",
        '  new PlaybooksController(ctx)',
        '}',
      ].join('\n'))

      // @hua/tool-playbooks waits on ctx.playbooks inside hua-preset-general. Its value import from the
      // provider package must not count as mounting that provider.
      writeJson('hua/packages/agent/tool-playbooks/package.json', { name: '@hua/tool-playbooks' })
      writeText('hua/packages/agent/tool-playbooks/src/index.ts', [
        "import { PlaybookError } from '@hua/playbooks'",
        'export function apply(ctx: { inject: (deps: string[], fn: () => void) => void }) {',
        "  ctx.inject(['playbooks'], () => { throw new PlaybookError() })",
        '}',
      ].join('\n'))

      // @hua/ui-playbooks waits on remote.playbooks on the Client face and uses slots.inject('main', ...).
      writeJson('hua/packages/client/ui-playbooks/package.json', {
        name: '@hua/ui-playbooks',
        dsh: { client: { platform: 'web' } },
      })
      writeText('hua/packages/client/ui-playbooks/src/index.ts', 'export function apply() {}\n')
      writeText('hua/packages/client/ui-playbooks/src/client/index.ts', [
        'export function apply(ctx: {',
        '  inject: (deps: string[], fn: () => void) => void',
        '  slots: { inject: (slot: string, fn: () => void) => void }',
        '}) {',
        "  ctx.inject(['remote.playbooks'], () => {})",
        "  ctx.slots.inject('main', () => {})",
        '}',
      ].join('\n'))

      writeText('hua/bundle/hua-base/cordis.patch.yml', [
        '- insert:',
        '    - id: hua-ui-playbooks',
        "      name: '@hua/ui-playbooks'",
        '    - id: hua-preset-general',
        "      name: '@hua/preset-general'",
        '      config:',
        '        plugins:',
        '          - id: hua-tool-playbooks',
        "            name: '@hua/tool-playbooks'",
      ].join('\n'))

      expect(validateHuaProfileServiceProviders(fixture)).toEqual([
        'hua/bundle/hua-base/cordis.patch.yml: @hua/tool-playbooks waits on Hua Host service "ctx.playbooks", which no mounted plugin provides',
        'hua/bundle/hua-base/cordis.patch.yml: @hua/ui-playbooks/client waits on Hua Remote "remote.playbooks", which no mounted plugin provides',
      ])

      // Mounting @hua/playbooks resolves both errors while @hua/entitlement stays unmounted.
      writeText('hua/bundle/hua-base/cordis.patch.yml', [
        '- insert:',
        '    - id: hua-playbooks',
        "      name: '@hua/playbooks'",
        '    - id: hua-ui-playbooks',
        "      name: '@hua/ui-playbooks'",
        '    - id: hua-preset-general',
        "      name: '@hua/preset-general'",
        '      config:',
        '        plugins:',
        '          - id: hua-tool-playbooks',
        "            name: '@hua/tool-playbooks'",
      ].join('\n'))

      expect(validateHuaProfileServiceProviders(fixture)).toEqual([])

      // Without a @hua/playbooks entry, a mounted plugin provides both only where it assembles that package.
      writeJson('hua/packages/agent/playbooks-host/package.json', { name: '@hua/playbooks-host' })
      writeText('hua/bundle/hua-base/cordis.patch.yml', [
        '- insert:',
        '    - id: hua-playbooks-host',
        "      name: '@hua/playbooks-host'",
        '    - id: hua-ui-playbooks',
        "      name: '@hua/ui-playbooks'",
      ].join('\n'))
      const remoteMissing = [
        'hua/bundle/hua-base/cordis.patch.yml: @hua/ui-playbooks/client waits on Hua Remote "remote.playbooks", which no mounted plugin provides',
      ]
      for (const [body, expected] of [
        ['ctx.plugin(playbooks)', []],
        ['new playbooks.PlaybooksController(ctx)', []],
        ['playbooks.apply(ctx)', []],
        ['void playbooks.PlaybooksController', remoteMissing],
        ['new playbooks.PlaybookError()', remoteMissing],
      ] as const) {
        writeText('hua/packages/agent/playbooks-host/src/index.ts', [
          "import * as playbooks from '@hua/playbooks'",
          `export function apply(ctx) { ${body} }`,
        ].join('\n'))
        expect(validateHuaProfileServiceProviders(fixture), body).toEqual(expected)
      }
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  })

  it('reports the Playbooks consumers when the shipped profile omits hua-playbooks', () => {
    const patchRel = 'hua/bundle/hua-base/cordis.patch.yml'
    const repoRoot = resolve(import.meta.dirname, '..')
    const shipped = readFileSync(join(repoRoot, patchRel), 'utf8')
    const omitted = shipped.replace("    - id: hua-playbooks\n      name: '@hua/playbooks'\n", '')
    expect(omitted).not.toBe(shipped)

    const fixture = mkdtempSync(join(tmpdir(), 'hua-cordis-shipped-closure-'))
    try {
      mkdirSync(join(fixture, patchRel, '..'), { recursive: true })
      symlinkSync(join(repoRoot, 'hua/packages'), join(fixture, 'hua/packages'), 'junction')
      writeFileSync(join(fixture, patchRel), omitted)
      expect(validateHuaProfileServiceProviders(fixture)).toEqual([
        `${patchRel}: @hua/tool-playbooks waits on Hua Host service "ctx.playbooks", which no mounted plugin provides`,
        `${patchRel}: @hua/ui-assets/client waits on Hua Remote "remote.playbooks", which no mounted plugin provides`,
        `${patchRel}: @hua/ui-playbooks/client waits on Hua Remote "remote.playbooks", which no mounted plugin provides`,
      ])
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  }, 20_000)
})
