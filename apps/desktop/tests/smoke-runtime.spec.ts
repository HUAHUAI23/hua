/** Packaged runtime HTTP authentication and Office skill probe results. */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import * as DesktopAuthentication from '@deepseek-ai/dsh-host-authentication-desktop'
import { load } from 'js-yaml'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { assertOfficeSkillsLoadable, smokeDesktopRuntime } from '../scripts/smoke-runtime.ts'
import { DesktopHostFatalError, type DesktopHostProcessOptions } from '../src/host-process.ts'
import { runtimeFixture } from './runtime-fixture.ts'

const boundary = vi.hoisted(() => ({
  configure: vi.fn<(options: DesktopHostProcessOptions) => void>(),
  start: vi.fn<() => Promise<{ url: string; injections: []; authenticationCookie: string }>>(),
  stop: vi.fn(async () => {}),
  run: vi.fn<(_executable: string, _args: string[], _options: { cwd?: string }) => Promise<{ stdout: string; stderr: string }>>(),
}))
vi.mock('../src/host-process.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../src/host-process.ts')>(),
  DesktopHostProcess: class {
    constructor(_node: string, _root: string, _profile: string, options: DesktopHostProcessOptions) {
      boundary.configure(options)
    }
    start = boundary.start
    stop = boundary.stop
  },
}))
vi.mock('node:child_process', async (importOriginal) => {
  const { promisify } = await import('node:util')
  return { ...await importOriginal<typeof import('node:child_process')>(),
    execFile: Object.assign(vi.fn(), { [promisify.custom]: boundary.run }) }
})
afterEach(() => {
  boundary.configure.mockClear()
  boundary.start.mockReset()
  boundary.stop.mockClear()
  boundary.run.mockReset()
  vi.restoreAllMocks()
})

const loadedSkills = [
  { name: 'office', bytes: 1317 },
]

it.each([
  ['darwin', 'x64', 'CI', '1', true],
  ['darwin', 'arm64', 'CI', '1', false],
  ['win32', 'x64', 'CI', '1', false],
  ['darwin', 'x64', 'CI', '0', false],
  ['darwin', 'x64', 'local', '1', false],
] as const)('sets the Office deadline and authenticates all probes on %s-%s (role %s, unsigned %s)', async (platform, arch, role, unsigned, extendOffice) => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-smoke-auth-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    if (!isAbsolute(root) || dirname(root) !== resolve(tmpdir()) || !basename(root).startsWith('dsh-smoke-auth-')) {
      throw new Error(`refusing unexpected fixture cleanup path: ${root}`)
    }
    await rm(root, { recursive: true, force: true })
  })
  const runtime = runtimeFixture(join(root, 'payload'))
  const resources = join(root, 'runtime')
  const primary = join(resources, 'primary-runtime')
  mkdirSync(primary, { recursive: true })
  writeFileSync(join(primary, 'runtime.json'), JSON.stringify({
    desktopVersion: '1.0.0', platform: process.platform, arch: process.arch,
    python: '3.12.0', pythonPackages: {},
  }))
  const secret = Buffer.alloc(32, 7).toString('base64url')
  const cookie = `dsh-desktop-session=${secret}`
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }).await()
  await ctx.plugin(Connection).await()
  await ctx.plugin(DesktopAuthentication, { readSecret: () => secret }).await()
  const requests: { path: string | undefined; cookie: string | undefined }[] = []
  ctx.on('webserver/request', async (request, _response, next) => {
    requests.push({ path: request.url, cookie: request.headers.cookie })
    await next()
  })
  let recalculation: 'success' | 'timeout' | 'invalid' = 'success'
  ctx.effect(() => ctx.webServer.registerFallback({
    handler(request, response) {
      const path = request.url
      if (path === '/') response.end('<html>packaged fixture</html>')
      else if (path === '/desktop-smoke') response.end('plugin route ready')
      else if (path === '/desktop-smoke-hua') response.end(JSON.stringify({ canvases: 0, accountTypert: true }))
      else if (path === '/desktop-smoke-install') response.end('{}')
      else if (path === '/desktop-smoke-installed') response.end('installed plugin ready')
      else if (path === '/desktop-smoke-skills') response.end(JSON.stringify(loadedSkills))
      else if (path?.endsWith('/pdf')) response.end('%PDF-1.7\nfixture\n%%EOF')
      else if (path?.endsWith('/images')) response.end(JSON.stringify(['89504e470d0a1a0a']))
      else if (path?.endsWith('/convert')) response.end('504b0304')
      else if (path?.endsWith('/recalculate')) {
        if (recalculation === 'timeout') response.writeHead(500).end('LibreOffice conversion timed out.')
        else response.end(recalculation === 'success' ? '504b0304' : '')
      }
      else response.writeHead(404).end()
    },
  }))
  let smokeHome: string | undefined
  boundary.start.mockImplementation(async () => {
    const patch = load(readFileSync(join(smokeHome!, 'profiles', 'hua', 'cordis.patch.yml'), 'utf8'))
    expect(patch).toEqual([
      { id: 'webserver', config: { host: '127.0.0.1', port: 0 } },
      ...(extendOffice ? [{ id: 'office-kit', config: { timeoutMs: 240_000 } }] : []),
    ])
    return { url: ctx.webServer.getOrigin(), injections: [], authenticationCookie: cookie }
  })
  // Subprocesses are substituted. HTTP admission is real.
  boundary.run.mockImplementation(async (_executable, args, options) => {
    if (args.some(arg => arg.endsWith('client-activation.mjs'))) {
      expect(options).toMatchObject({ env: { HUA_SMOKE_URL: ctx.webServer.getOrigin(), HUA_SMOKE_COOKIE: cookie } })
    } else if (options.cwd === undefined) {
      const home = args.at(-1)!
      for (const extension of ['docx', 'xlsx', 'pptx']) writeFileSync(join(home, `input.${extension}`), 'fixture')
    } else {
      const home = options.cwd
      smokeHome = home
      const installed = join(home, 'profiles', 'desktop', 'node_modules', 'desktop-installed-smoke-plugin')
      if (args.includes('add')) cpSync(join(home, 'desktop-installed-smoke-plugin'), installed, { recursive: true })
      else {
        if (!args.includes('remove') || !isAbsolute(home) || dirname(home) !== resolve(tmpdir())
          || !basename(home).startsWith('dsh-desktop-smoke-')) throw new Error('unexpected package-manager fixture operation')
        expect(readFileSync(join(installed, 'index.js'), 'utf8')).toContain('installed plugin ready')
        rmSync(installed, { recursive: true })
      }
    }
    return { stdout: '', stderr: '' }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const deadlines = vi.spyOn(AbortSignal, 'timeout')
  const smoke = () => smokeDesktopRuntime(join(root, 'payload'), process.execPath, { ...runtime, platform, arch },
    { HUA_ROLE: role, DSH_DESKTOP_UNSIGNED: unsigned, DSH_CLIENT_VERSION: 'stale' }, resources)
  await smoke()
  expect(boundary.configure.mock.calls[0]![0].environment).toMatchObject({
    DSH_CLIENT_VERSION: runtime.release.version, DSH_DESKTOP_HOST_STDERR: '0',
  })
  expect(boundary.run).toHaveBeenCalledWith(expect.any(String),
    expect.arrayContaining([expect.stringContaining('client-activation.mjs')]), expect.any(Object))
  expect(requests.map(request => request.path)).toEqual([
    '/', '/desktop-smoke', '/desktop-smoke-hua', '/desktop-smoke-install', '/desktop-smoke-installed', '/desktop-smoke-skills',
    '/desktop-smoke-office/docx/pdf', '/desktop-smoke-office/xlsx/pdf', '/desktop-smoke-office/pptx/pdf',
    '/desktop-smoke-office/docx/images', '/desktop-smoke-office/docx/convert',
    '/desktop-smoke-office/xlsx/images', '/desktop-smoke-office/xlsx/convert', '/desktop-smoke-office/xlsx/recalculate',
    '/desktop-smoke-office/pptx/images', '/desktop-smoke-office/pptx/convert',
  ])
  expect(deadlines.mock.calls.slice(-10).map(([ms]) => ms)).toEqual(Array(10).fill(extendOffice ? 270_000 : 120_000))
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/^desktop runtime: xlsx recalculate passed in \d+ ms$/u))
  expect(requests.every(request => request.cookie === cookie)).toBe(true)
  expect(boundary.stop).toHaveBeenCalledOnce()
  expect(smokeHome).toBeDefined()
  expect(existsSync(smokeHome!)).toBe(false)

  if (extendOffice) {
    recalculation = 'timeout'
    await expect(smoke()).rejects.toThrow('xlsx recalculate failed: LibreOffice conversion timed out.')
    expect(requests.at(-1)?.path).toBe('/desktop-smoke-office/xlsx/recalculate')
    recalculation = 'invalid'
    await expect(smoke()).rejects.toThrow('invalid xlsx recalculate output')
    expect(boundary.stop).toHaveBeenCalledTimes(3)
    expect(existsSync(smokeHome!)).toBe(false)
  }

  boundary.start.mockRejectedValueOnce(new DesktopHostFatalError('Hua database startup failed',
    'Error: Missing Desktop client version\nTOKEN=private', { failureKind: 'hua-data', code: 'HUA_DB_OPEN_FAILED' }))
  await expect(smoke()).rejects.toThrow(
    /^desktop runtime: Hua database startup failed \[HUA_DB_OPEN_FAILED\] Missing Desktop client version \(DSH_CLIENT_VERSION\)$/u,
  )
  boundary.start.mockRejectedValueOnce(new DesktopHostFatalError('Hua database startup failed',
    'Error: TOKEN=private', { failureKind: 'hua-data', code: 'HUA_DB_MIGRATION_FAILED' }))
  await expect(smoke()).rejects.toThrow(
    /^desktop runtime: Hua database startup failed \[HUA_DB_MIGRATION_FAILED\] database migration failed$/u,
  )
  expect(existsSync(smokeHome!)).toBe(false)
})

describe('assertOfficeSkillsLoadable', () => {
  it('accepts the office skill with a nonempty body and no path', () => {
    expect(() => { assertOfficeSkillsLoadable(loadedSkills) }).not.toThrow()
  })

  it('rejects an empty office skill and reports every result', () => {
    const results = [...loadedSkills.map(skill => ({ ...skill, bytes: 0 })), { name: 'other', bytes: 10 }]
    expect(() => { assertOfficeSkillsLoadable(results) }).toThrow(
      `desktop runtime: packaged Office skills are not loadable: ${JSON.stringify(results)}`,
    )
  })

  it('rejects results missing the office skill', () => {
    const results = [{ name: 'office-docx', bytes: 4543 }]
    expect(() => { assertOfficeSkillsLoadable(results) }).toThrow(
      `desktop runtime: packaged Office skills are not loadable: ${JSON.stringify(results)}`,
    )
  })

  it('ignores empty results for skills other than office', () => {
    expect(() => { assertOfficeSkillsLoadable([...loadedSkills, { name: 'other', bytes: 0 }]) }).not.toThrow()
  })
})
