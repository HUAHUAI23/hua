/** Install the final platform package and verify Hua canvas home, canvas creation, and startup failure handling. */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { brand } from '../src/brand.ts'
import { removePackageFromAsar } from './asar-bundle-utils.mjs'
import { requiredRuntimePackageFiles } from './pack-hua-runtime.ts'
import { smokeRenderer } from './smoke-renderer.mjs'

const SCENARIO_TIMEOUT_MS = 240_000
const MACOS_ENTITLEMENTS = fileURLToPath(new URL('./macos-entitlements.plist', import.meta.url))

const { values } = parseArgs({ options: {
  target: { type: 'string' }, artifact: { type: 'string' }, screenshots: { type: 'string' },
}, allowPositionals: false })
if (!values.target || !values.artifact || !values.screenshots) {
  throw new Error('desktop acceptance: --target, --artifact, and --screenshots are required')
}

const temporary = mkdtempSync(join(tmpdir(), 'hua-installed-package-'))
const mount = join(temporary, 'mounted')
const installation = join(temporary, 'installed')
const screenshotRoot = join(values.screenshots, `hua-acceptance-screenshots-${values.target}`)
mkdirSync(mount)
mkdirSync(installation)
mkdirSync(screenshotRoot, { recursive: true })
let mounted = false

function run(file, args) {
  execFileSync(file, args, { stdio: 'inherit', timeout: 120_000, windowsHide: true })
}

function verifyInstalledElectronResources(target, root) {
  if (target.startsWith('mac-')) {
    const icu = join(root, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Resources', 'icudtl.dat')
    if (!existsSync(icu)) {
      throw new Error(`desktop acceptance: copied macOS app bundle is missing Electron ICU resource: ${icu}`)
    }
    console.log(`desktop acceptance: ${target} Electron Framework resources verified (${icu})`)
    return
  }
  if (target === 'win-x64') {
    for (const file of ['icudtl.dat', 'resources.pak']) {
      const fullPath = join(root, file)
      if (!existsSync(fullPath)) {
        throw new Error(`desktop acceptance: installed Windows app is missing Electron resource: ${fullPath}`)
      }
    }
    const localesDir = join(root, 'locales')
    if (!existsSync(localesDir) || !readdirSync(localesDir).some(name => name.endsWith('.pak'))) {
      throw new Error(`desktop acceptance: installed Windows app is missing Electron locales in ${localesDir}`)
    }
    console.log(`desktop acceptance: ${target} Electron resources (icudtl.dat, resources.pak, locales/) verified`)
  }
}

function installedApplication() {
  if (values.target.startsWith('mac-')) {
    run('hdiutil', ['attach', values.artifact, '-readonly', '-nobrowse', '-mountpoint', mount])
    mounted = true
    const appName = readdirSync(mount).find(name => name.endsWith('.app'))
    if (!appName) throw new Error('desktop acceptance: final DMG contains no .app')
    const appPath = join(installation, appName)
    // Preserve macOS .framework symlinks (Versions/Current, Resources) identically to Finder install.
    run('ditto', [join(mount, appName), appPath])
    verifyInstalledElectronResources(values.target, appPath)
    return {
      appPath,
      executable: join(appPath, 'Contents', 'MacOS', brand.productName),
      archive: join(appPath, 'Contents', 'Resources', 'app.asar'),
    }
  }
  if (values.target === 'win-x64') {
    run(values.artifact, ['/S', `/D=${installation}`])
    verifyInstalledElectronResources(values.target, installation)
    return {
      appPath: installation,
      executable: join(installation, `${brand.productName}.exe`),
      archive: join(installation, 'resources', 'app.asar'),
    }
  }
  throw new Error(`desktop acceptance: unsupported target ${values.target}`)
}

async function verifyHuaBundle(archivePath) {
  const archive = await readAsar(archivePath)
  const packagePath = name => join('dsh', 'node_modules', ...name.split('/'), 'package.json')
  const runtimeManifest = await archive.readJson(join('dsh', 'package.json'))
  const runtimeDependencies = runtimeManifest.dependencies
  if (!runtimeDependencies || typeof runtimeDependencies !== 'object' || Array.isArray(runtimeDependencies)) {
    throw new Error('desktop acceptance: final dsh runtime has no dependency manifest')
  }
  const runtimePackageNames = new Set(Object.keys(runtimeDependencies))
  let manifest
  try { manifest = await archive.readJson(packagePath('@hua/hua-base')) }
  catch (error) { throw new Error(`desktop acceptance: final application archive dsh runtime omits @hua/hua-base: ${String(error)}`) }
  if (manifest.name !== '@hua/hua-base') throw new Error('desktop acceptance: final application archive has an invalid @hua/hua-base manifest')
  const patch = manifest.dsh?.bundle?.patch
  if (typeof patch !== 'string' || patch === '') throw new Error('desktop acceptance: final @hua/hua-base manifest has no profile patch')
  try { await archive.readFile(join('dsh', 'node_modules', '@hua', 'hua-base', patch)) }
  catch (error) { throw new Error(`desktop acceptance: final application archive omits the Hua profile patch: ${String(error)}`) }

  let verifiedFiles = 0
  const visited = new Set()
  const visit = async name => {
    if (!name.startsWith('@hua/') || visited.has(name)) return
    if (!runtimePackageNames.has(name)) {
      throw new Error(`desktop acceptance: final dsh runtime manifest omits required package ${name}`)
    }
    visited.add(name)
    let current
    try { current = await archive.readJson(packagePath(name)) }
    catch (error) { throw new Error(`desktop acceptance: final dsh runtime omits required Hua package ${name}: ${String(error)}`) }
    if (current.name !== name) throw new Error(`desktop acceptance: final dsh runtime has an invalid ${name} manifest`)
    for (const target of requiredRuntimePackageFiles(current)) {
      const archiveEntry = join('dsh', 'node_modules', ...name.split('/'), ...target.split('/'))
      try { await archive.readFile(archiveEntry) }
      catch (error) {
        throw new Error(`desktop acceptance: final dsh runtime omits declared export ${target} for ${name}: ${String(error)}`)
      }
      verifiedFiles += 1
    }
    for (const section of ['dependencies', 'peerDependencies']) {
      const dependencies = current[section] ?? {}
      if (typeof dependencies !== 'object' || Array.isArray(dependencies)) {
        throw new Error(`desktop acceptance: ${name} has invalid ${section}`)
      }
      for (const dependency of Object.keys(dependencies)) await visit(dependency)
    }
    const optional = current.optionalDependencies ?? {}
    if (typeof optional !== 'object' || Array.isArray(optional)) {
      throw new Error(`desktop acceptance: ${name} has invalid optionalDependencies`)
    }
    for (const dependency of Object.keys(optional)) {
      if (dependency.startsWith('@hua/') && runtimePackageNames.has(dependency)) await visit(dependency)
    }
  }
  await visit('@hua/hua-base')
  console.log(
    `desktop acceptance: final application archive contains ${String(visited.size)} Hua runtime packages and ${String(verifiedFiles)} declared runtime files`,
  )
}

function seedPreviousProfile(home) {
  const profile = join(home, 'profiles', 'hua')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-hua', private: true, dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@hua/hua-base'] } },
  }, null, 2)}\n`)
  writeFileSync(join(profile, 'cordis.patch.yml'), '[]\n')
}

try {
  const application = installedApplication()
  await verifyHuaBundle(application.archive)
  console.log(`desktop acceptance: ${values.target} final application archive contains @hua/hua-base`)

  const freshHome = join(temporary, 'fresh-home')
  mkdirSync(freshHome)
  await smokeRenderer(application.executable, {
    home: freshHome,
    screenshotPath: join(screenshotRoot, 'canvas-home.png'),
    editorScreenshotPath: join(screenshotRoot, 'canvas-editor.png'),
    diagnosticDirectory: join(screenshotRoot, 'diagnostics', 'fresh-home'),
    timeoutMs: SCENARIO_TIMEOUT_MS,
  })
  console.log(`desktop acceptance: ${values.target} final installer opened the Hua canvas home and created a canvas with a fresh HOME`)

  const previousHome = join(temporary, 'previous-profile-home')
  mkdirSync(previousHome)
  seedPreviousProfile(previousHome)
  await smokeRenderer(application.executable, {
    home: previousHome,
    screenshotPath: join(screenshotRoot, 'canvas-home-existing-m1-profile.png'),
    editorScreenshotPath: join(screenshotRoot, 'canvas-editor-existing-m1-profile.png'),
    diagnosticDirectory: join(screenshotRoot, 'diagnostics', 'existing-m1-profile'),
    timeoutMs: SCENARIO_TIMEOUT_MS,
  })
  console.log(`desktop acceptance: ${values.target} opened the Hua canvas home and created a canvas with the existing M1 profile HOME`)

  const missingBundleHome = join(temporary, 'missing-bundle-home')
  mkdirSync(missingBundleHome)
  const removedEntries = await removePackageFromAsar(application.archive, '@hua/hua-base')
  if (values.target.startsWith('mac-')) {
    run('codesign', ['--force', '--sign', '-', '--entitlements', MACOS_ENTITLEMENTS, application.appPath])
  }
  const mutatedArchive = await readAsar(application.archive)
  let bundleStillPresent = false
  try {
    await mutatedArchive.readJson(join('dsh', 'node_modules', '@hua', 'hua-base', 'package.json'))
    bundleStillPresent = true
  } catch (_missingExpected) {
    // Expected after physically removing @hua/hua-base from the disposable archive.
  }
  if (bundleStillPresent) {
    throw new Error('desktop acceptance: @hua/hua-base remained present after removing it from app.asar')
  }
  console.log(`desktop acceptance: removed @hua/hua-base (${String(removedEntries)} ASAR entry) for negative startup-failure verification`)

  const missingBundleScreenshot = join(screenshotRoot, 'missing-hua-base-startup-failure.png')
  try {
    await smokeRenderer(application.executable, {
      home: missingBundleHome,
      screenshotPath: missingBundleScreenshot,
      diagnosticDirectory: join(screenshotRoot, 'diagnostics', 'missing-hua-base'),
      timeoutMs: SCENARIO_TIMEOUT_MS,
    })
    throw new Error('desktop acceptance: missing @hua/hua-base unexpectedly passed the canvas check')
  } catch (error) {
    if (error?.code !== 'HUA_PROFILE_STARTUP_PAGE') throw error
    console.log(`desktop acceptance: missing @hua/hua-base was rejected with the startup failure page; screenshot ${missingBundleScreenshot}`)
  }
} catch (error) {
  writeFileSync(join(screenshotRoot, 'acceptance-error.txt'), `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`)
  throw error
} finally {
  if (mounted) {
    try { run('hdiutil', ['detach', mount, '-quiet']) }
    catch (error) { console.warn(`desktop acceptance: DMG detach failed: ${String(error)}`) }
  }
  rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
