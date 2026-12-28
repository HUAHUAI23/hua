/** Boot the materialized target runtime without access to a user's Harness profile. */

import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { dump } from 'js-yaml'
import { readPrimaryRuntime, workspaceDependencyPaths } from '../../../packages/skill/tool-workspace-dependencies/src/index.ts'
import { createSafeStorageChannel } from '../src/safe-storage-channel.ts'
import { DesktopHostFatalError, DesktopHostProcess } from '../src/host-process.ts'
import { createPluginProfile } from '../src/project-manager.ts'
import type { DesktopRuntimeDescriptor } from '../src/runtime-tree.ts'

const OFFICE_SKILLS = ['office']

// Host diagnostics can contain paths, credentials and arbitrary plugin output.
const databaseReasons = new Map([
  ['HUA_DB_OPEN_FAILED', 'could not open the database'],
  ['HUA_DB_CORRUPT', 'database integrity check failed'],
  ['HUA_DB_MODULE_TOO_NEW', 'database schema is newer than this build'],
  ['HUA_DB_MIGRATION_INVALID', 'invalid migration definition'],
  ['HUA_DB_MIGRATION_FAILED', 'database migration failed'],
  ['HUA_DB_BACKUP_FAILED', 'pre-update backup failed'],
  ['HUA_DB_RESTORE_FAILED', 'database restore failed'],
  ['HUA_DB_NESTED_TRANSACTION', 'nested database transaction'],
  ['HUA_DB_TRANSACTION_ENDED', 'transaction already ended'],
  ['HUA_DB_ASYNC_CALLBACK', 'asynchronous database callback'],
  ['HUA_DB_TABLE_NOT_SYNCABLE', 'table is unavailable for backup writes'],
  ['HUA_DB_SYNCABLE_FIELD_MANAGED', 'write to a managed field'],
  ['HUA_DB_ROW_NOT_FOUND', 'missing database row'],
  ['HUA_DB_READ_ONLY', 'write attempted in a read-only transaction'],
  ['HUA_DB_ROLLBACK_FAILED', 'database rollback failed'],
])

function reportStartupFailure(error: unknown): never {
  if (!(error instanceof DesktopHostFatalError) || !error.dataFailure) throw error
  const { code } = error.dataFailure
  const reason = error.diagnostic?.includes('Missing Desktop client version')
    ? 'Missing Desktop client version (DSH_CLIENT_VERSION)'
    : databaseReasons.get(code) ?? 'database initialization failed'
  const safeCode = databaseReasons.has(code) ? code : 'HUA_DB_UNKNOWN'
  throw new Error(`desktop runtime: Hua database startup failed [${safeCode}] ${reason}`)
}

/**
 * Require the bundled `office` skill to be listed and loaded with a nonempty body.
 * @param results - Host probe results; `bytes` is the loaded body length, 0 when unlisted or not loaded.
 * @throws Error listing every result when the bundled `office` skill is missing or empty.
 */
export function assertOfficeSkillsLoadable(results: ReadonlyArray<{ readonly name: string; readonly bytes: number }>): void {
  if (!OFFICE_SKILLS.every(name => results.some(skill => skill.name === name && skill.bytes > 0))) {
    throw new Error(`desktop runtime: packaged Office skills are not loadable: ${JSON.stringify(results)}`)
  }
}

/**
 * Check CLI package operations, Hua Host startup, renderer plugin activation, external plugins, Office skill loading,
 * and real Office rendering, conversion, and recalculation.
 * The verified release supplies the Host client version. Database failures report only recognized codes and reasons.
 * @param root - Materialized dsh resources.
 * @param node - Prepared target Electron executable.
 * @param runtime - Verified resource descriptor.
 * @param environment - Credential-scrubbed build environment and private native cache.
 * @param resourcesRuntime - Bundled interpreters outside the application archive.
 * @returns Resolves after checks and teardown; rejects on a check or teardown failure.
 */
export async function smokeDesktopRuntime(
  root: string, node: string, runtime: DesktopRuntimeDescriptor, environment: NodeJS.ProcessEnv, resourcesRuntime: string,
): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'dsh-desktop-smoke-'))
  const cliProfile = join(home, 'profiles', 'desktop')
  const profile = join(home, 'profiles', 'hua')
  const hostEnvironment = {
    ...Object.fromEntries(Object.entries(environment).filter(([name]) => !/^(?:npm|pnpm|corepack)_/iu.test(name))),
    HUA_HOME: home, DSH_HOME: home, HOME: home, USERPROFILE: home,
    XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home,
    APPDATA: home, LOCALAPPDATA: home,
    npm_config_userconfig: join(home, 'npmrc'), npm_config_globalconfig: join(home, 'npmrc'),
    npm_config_store_dir: join(home, 'store'), npm_config_enable_global_virtual_store: 'false',
  }
  let safeStorageRequests = 0
  const host = new DesktopHostProcess(node, root, profile, {
    // A fresh Hua profile asks Main for a refresh token before the renderer starts.
    channels: [{
      attach(child, control) {
        return (message) => {
          if (typeof message !== 'object' || message === null
            || !('type' in message) || message.type !== 'hua-account-platform'
            || !('op' in message) || message.op !== 'read'
            || !('requestId' in message) || typeof message.requestId !== 'number') return false
          child.send({ type: message.type, requestId: message.requestId, ok: true, value: null }, (error) => {
            if (error !== null) control.fail(error)
          })
          return true
        }
      },
    }, createSafeStorageChannel({
      // Every channel request checks availability first.
      isAsyncEncryptionAvailable: async () => { safeStorageRequests += 1; return false },
      getSelectedStorageBackend: () => 'unknown',
      encryptStringAsync: () => Promise.reject(new Error('Smoke profile has no keychain')),
      decryptStringAsync: () => Promise.reject(new Error('Smoke profile has no keychain')),
    }, process.platform)],
    environment: { ...hostEnvironment, DSH_CLIENT_VERSION: runtime.release.version, DSH_DESKTOP_HOST_STDERR: '0' },
    primaryRuntime: join(resourcesRuntime, 'primary-runtime'),
    packageManager: { pnpm: join(resourcesRuntime, 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'), nodeBin: join(resourcesRuntime, 'bin') },
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    writeFileSync(join(home, 'npmrc'), '')
    const pluginName = 'desktop-runtime-smoke-plugin'
    const plugin = join(home, pluginName)
    mkdirSync(plugin, { recursive: true })
    const installedName = 'desktop-installed-smoke-plugin'
    const installedPlugin = join(home, installedName)
    mkdirSync(installedPlugin)
    writeFileSync(join(installedPlugin, 'package.json'), JSON.stringify({
      name: installedName, version: '1.0.0', type: 'module', exports: './index.js', dsh: { bundle: { patch: './bundle.yml' } },
    }))
    writeFileSync(join(installedPlugin, 'index.js'), `
export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-installed',
    handler(_request, response) { response.end('installed plugin ready') } }))
}
`)
    writeFileSync(join(installedPlugin, 'bundle.yml'), `- insert:\n    - id: ${installedName}\n      name: ${installedName}\n      inject: [webServer]\n`)
    for (const dir of [cliProfile, profile]) {
      createPluginProfile(dir)
      appendFileSync(join(dir, 'pnpm-workspace.yaml'), 'offline: true\nupdateNotifier: false\n')
    }
    const cli = join(root, 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js')
    const runCli = (args: string[]) => promisify(execFile)(node,
      ['--expose-internals', cli, 'plugin', '--profile', 'desktop', ...args],
      { cwd: home, env: { ...hostEnvironment, ELECTRON_RUN_AS_NODE: '1' }, timeout: 120_000, windowsHide: true })
    await runCli(['add', `file:${installedPlugin}`, '--offline', '--ignore-scripts'])
    const installedEntry = join(cliProfile, 'node_modules', installedName, 'index.js')
    if (readFileSync(installedEntry, 'utf8') !== readFileSync(join(installedPlugin, 'index.js'), 'utf8')) {
      throw new Error('desktop runtime: CLI did not install the local plugin')
    }
    await runCli(['remove', installedName])
    if (existsSync(installedEntry)) throw new Error('desktop runtime: CLI did not remove the local plugin')
    console.log('desktop runtime: CLI offline plugin installation and removal passed')
    const primary = join(resourcesRuntime, 'primary-runtime')
    const dependencies = workspaceDependencyPaths(primary, await readPrimaryRuntime(primary))
    await promisify(execFile)(dependencies.python, ['-I', '-B',
      fileURLToPath(new URL('../tests/fixtures/office-conversion-inputs.py', import.meta.url)), home],
    { env: environment, timeout: 120_000, windowsHide: true })
    const inputs = ['docx', 'xlsx', 'pptx'].map(extension => ({ extension,
      bytes: readFileSync(join(home, `input.${extension}`)).toString('base64') }))
    const cordis = runtime.sharedPackages.find(entry => entry.name === '@deepseek-ai/cordis')
    if (cordis === undefined) throw new Error('desktop runtime: missing shared Cordis package')
    writeFileSync(join(plugin, 'package.json'), JSON.stringify({
      name: pluginName, version: '1.0.0', type: 'module', exports: './index.js',
      peerDependencies: { '@deepseek-ai/cordis': cordis.version }, dsh: { bundle: { patch: './bundle.yml' } },
    }))
    writeFileSync(join(plugin, 'index.js'), `
import { Context } from '@deepseek-ai/cordis'
import { inspect } from 'node:util'
import { readFile } from 'node:fs/promises'
export function apply(ctx) {
  if (!(ctx instanceof Context)) throw new Error('desktop runtime: external plugin loaded another Cordis instance')
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke',
    handler(_request, response) { response.end('plugin route ready') } }))
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-install',
    async handler(_request, response) {
      try {
        response.end(JSON.stringify(await ctx.pluginManager.installBundle(${JSON.stringify(installedPlugin)})))
      } catch (error) {
        response.statusCode = 500
        response.end(inspect(error, { depth: 5 }))
      }
    } }))
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-hua',
    handler(_request, response) {
      try {
        const accountTypert = ctx.typert.getPackage('@hua/account', 'host')
        response.end(JSON.stringify({ canvases: ctx.canvas.list().length, accountTypert: accountTypert !== undefined }))
      } catch (error) {
        response.statusCode = 500
        response.end(inspect(error, { depth: 5 }))
      }
    } }))
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-skills',
    async handler(_request, response) {
      try {
        const names = ${JSON.stringify(OFFICE_SKILLS)}
        const listed = new Set((await ctx.skills.list()).map(skill => skill.name))
        const loaded = await Promise.all(names.map(async name => {
          const skill = listed.has(name) ? await ctx.skills.get(name) : undefined
          return { name, bytes: skill?.content.length ?? 0 }
        }))
        response.end(JSON.stringify(loaded))
      } catch (error) {
        response.statusCode = 500
        response.end(inspect(error, { depth: 5 }))
      }
    } }))
  for (const input of ${JSON.stringify(inputs)}) {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-office/' + input.extension,
      async handler(_request, response) {
        try {
          const bytes = Buffer.from(input.bytes, 'base64')
          const result = await ctx.officeKit.convert({ extension: input.extension, priority: 'foreground',
            source: { key: 'desktop-smoke-' + input.extension, version: 'fixture', bytes: bytes.length,
              async read() { return { bytes, version: 'fixture' } } } })
          response.end(Buffer.from(result.pdf))
        } catch (error) {
          response.statusCode = 500
          response.end(inspect(error, { depth: 5 }))
        }
      } }))
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/desktop-smoke-office-operations/' + input.extension,
      async handler(_request, response) {
        try {
          const bytes = Buffer.from(input.bytes, 'base64')
          const source = (operation) => ({ key: 'desktop-smoke-' + operation + '-' + input.extension, version: 'fixture', bytes: bytes.length,
            async read() { return { bytes, version: 'fixture' } } })
          const rendered = await ctx.officeKit.renderImages({ extension: input.extension, source: source('images'),
            maxImages: 4, maxPixels: 16777216, maxDimension: 8192, maxBytes: 64 * 1024 * 1024 })
          const format = { docx: 'odt', xlsx: 'ods', pptx: 'odp' }[input.extension]
          const converted = await ctx.officeKit.convertTo({ extension: input.extension, format,
            source: source('convert'), output: { owner: 'desktop-smoke', name: 'converted.' + format } })
          const recalculated = input.extension === 'xlsx'
            ? await ctx.officeKit.recalculate({ extension: 'xlsx', format: 'xlsx', source: source('recalculate'),
              output: { owner: 'desktop-smoke', name: 'recalculated.xlsx' } })
            : undefined
          response.end(JSON.stringify({
            images: rendered.images.map(image => Buffer.from(image.png.subarray(0, 8)).toString('hex')),
            converted: (await readFile(converted.path)).subarray(0, 4).toString('hex'),
            recalculated: recalculated === undefined ? null : (await readFile(recalculated.path)).subarray(0, 4).toString('hex'),
          }))
        } catch (error) {
          response.statusCode = 500
          response.end(inspect(error, { depth: 5 }))
        }
      } }))
  }
}
`)
    writeFileSync(join(plugin, 'bundle.yml'), '- insert:\n    - id: desktop-runtime-smoke-plugin\n      name: desktop-runtime-smoke-plugin\n      inject: [webServer, officeKit, pluginManager, skills, canvas, typert]\n')
    cpSync(plugin, join(profile, 'node_modules', pluginName), { recursive: true })
    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    manifest.dependencies = { ...manifest.dependencies, [pluginName]: `file:${plugin}` }
    manifest.dsh.profile.bundles.push(pluginName)
    writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest))
    // XLSX conversion on Intel macOS runners can exceed LibreOffice Kit's 120 s deadline.
    const intelMacCI = runtime.platform === 'darwin' && runtime.arch === 'x64'
      && environment.HUA_ROLE === 'CI' && environment.DSH_DESKTOP_UNSIGNED === '1'
    const intelOfficeTimeoutMs = 180_000
    // Each request runs its Office operations serially. Allow another minute for HTTP and file I/O.
    const officeDeadline = (operations: number, defaultMs: number) =>
      AbortSignal.timeout(intelMacCI ? operations * intelOfficeTimeoutMs + 60_000 : defaultMs)
    writeFileSync(join(profile, 'cordis.patch.yml'), dump([
      { id: 'webserver', config: { host: '127.0.0.1', port: 0 } },
      ...(intelMacCI ? [{ id: 'office-kit', config: { timeoutMs: intelOfficeTimeoutMs } }] : []),
    ]))
    const ready = await Promise.race([host.start().catch(reportStartupFailure), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new Error('desktop runtime: Host readiness exceeded 120 seconds')) }, 120_000)
    })])
    clearTimeout(timer)
    const cookie = ready.authenticationCookie
    const response = await fetch(new URL('/', ready.url), { headers: { cookie } })
    if (response.status !== 200 || !(await response.text()).includes('<html')) {
      throw new Error('desktop runtime: packaged frontend smoke failed')
    }
    // The packaged executable always starts its own shell. Use the workspace Electron
    // to exercise the packaged Host's actual frontend and Hua plugin roster.
    const electron: string = createRequire(import.meta.url)('electron')
    await promisify(execFile)(electron, [
      '--disable-gpu', '--disable-background-networking', '--user-data-dir=' + join(home, 'renderer'),
      fileURLToPath(new URL('../tests/fixtures/client-activation.mjs', import.meta.url)),
    ], {
      cwd: home, timeout: 60_000, windowsHide: true,
      env: { ...hostEnvironment, ELECTRON_RUN_AS_NODE: undefined, HUA_SMOKE_URL: ready.url, HUA_SMOKE_COOKIE: cookie },
    })
    const pluginResponse = await fetch(new URL('/desktop-smoke', ready.url), { headers: { cookie } })
    if (await pluginResponse.text() !== 'plugin route ready') throw new Error('desktop runtime: plugin HTTP route failed')
    const huaResponse = await fetch(new URL('/desktop-smoke-hua', ready.url), { headers: { cookie } })
    if (!huaResponse.ok) throw new Error(`desktop runtime: Hua canvas Host service failed: ${await huaResponse.text()}`)
    const huaSummary = await huaResponse.json() as { canvases?: unknown; accountTypert?: unknown }
    if (typeof huaSummary.canvases !== 'number') throw new Error(`desktop runtime: unexpected Hua canvas summary: ${JSON.stringify(huaSummary)}`)
    if (huaSummary.accountTypert !== true) throw new Error('desktop runtime: @hua/account Host Typert manifest was not registered')
    if (safeStorageRequests !== 0) {
      throw new Error(`desktop runtime: fresh Hua Host startup sent ${String(safeStorageRequests)} safeStorage requests before anything was saved`)
    }
    console.log('desktop runtime: fresh Hua Host startup sent no safeStorage requests')
    const installation = await fetch(new URL('/desktop-smoke-install', ready.url), {
      headers: { cookie }, signal: AbortSignal.timeout(120_000),
    })
    const installationResult = await installation.text()
    const installed = await fetch(new URL('/desktop-smoke-installed', ready.url), { headers: { cookie } })
    if (!installation.ok || !installed.ok || await installed.text() !== 'installed plugin ready') {
      throw new Error(`desktop runtime: bundled pnpm plugin installation failed: ${installationResult}`)
    }
    const skills = await fetch(new URL('/desktop-smoke-skills', ready.url), { headers: { cookie }, signal: AbortSignal.timeout(120_000) })
    if (!skills.ok) throw new Error(`desktop runtime: Office skill loading failed: ${await skills.text()}`)
    const loadedSkills = await skills.json() as { name: string; bytes: number }[]
    assertOfficeSkillsLoadable(loadedSkills)
    console.log('desktop runtime: packaged Office skills listed and loaded')
    for (const { extension } of inputs) {
      const converted = await fetch(new URL(`/desktop-smoke-office/${extension}`, ready.url), {
        headers: { cookie }, signal: officeDeadline(1, 120_000),
      })
      if (!converted.ok) throw new Error(`desktop runtime: ${extension} conversion failed: ${await converted.text()}`)
      const pdf = Buffer.from(await converted.arrayBuffer())
      if (!/^%PDF-\d\.\d/u.test(pdf.subarray(0, 8).toString())
        || !pdf.subarray(-1024).toString().trimEnd().endsWith('%%EOF')) {
        throw new Error(`desktop runtime: invalid ${extension} PDF output`)
      }
    }
    for (const { extension } of inputs) {
      const operations = await fetch(new URL(`/desktop-smoke-office-operations/${extension}`, ready.url), {
        headers: { cookie }, signal: officeDeadline(extension === 'xlsx' ? 3 : 2, 240_000),
      })
      if (!operations.ok) throw new Error(`desktop runtime: ${extension} Office operations failed: ${await operations.text()}`)
      const result = await operations.json() as { images: string[]; converted: string; recalculated: string | null }
      // PNG images, then ZIP containers for OpenDocument and XLSX outputs.
      if (result.images.length === 0 || result.images.some(signature => signature !== '89504e470d0a1a0a')
        || result.converted !== '504b0304' || (extension === 'xlsx' ? result.recalculated !== '504b0304' : result.recalculated !== null)) {
        throw new Error(`desktop runtime: invalid ${extension} Office operation output: ${JSON.stringify(result)}`)
      }
    }
    console.log('desktop runtime: DOCX, XLSX, PPTX to PDF, image rendering, conversion, and recalculation passed')
  } finally {
    clearTimeout(timer)
    try { await host.stop() } finally {
      await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    }
  }
}
