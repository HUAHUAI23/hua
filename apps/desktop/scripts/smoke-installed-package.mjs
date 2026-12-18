/** Install the final platform package and verify the Hua canvas window. */

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { brand } from '../src/brand.ts'
import { smokeRenderer } from './smoke-renderer.mjs'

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

function installedApplication() {
  if (values.target.startsWith('mac-')) {
    run('hdiutil', ['attach', values.artifact, '-readonly', '-nobrowse', '-mountpoint', mount])
    mounted = true
    const appName = readdirSync(mount).find(name => name.endsWith('.app'))
    if (!appName) throw new Error('desktop acceptance: final DMG contains no .app')
    const appPath = join(installation, appName)
    cpSync(join(mount, appName), appPath, { recursive: true, dereference: false, preserveTimestamps: true })
    return {
      executable: join(appPath, 'Contents', 'MacOS', brand.productName),
      archive: join(appPath, 'Contents', 'Resources', 'app.asar'),
    }
  }
  if (values.target === 'win-x64') {
    run(values.artifact, ['/S', `/D=${installation}`])
    return { executable: join(installation, `${brand.productName}.exe`), archive: join(installation, 'resources', 'app.asar') }
  }
  throw new Error(`desktop acceptance: unsupported target ${values.target}`)
}

async function verifyHuaBundle(archivePath) {
  const archive = await readAsar(archivePath)
  let manifest
  try { manifest = await archive.readJson(join('node_modules', '@hua', 'hua-base', 'package.json')) }
  catch (error) { throw new Error(`desktop acceptance: final application archive omits @hua/hua-base: ${String(error)}`) }
  if (manifest.name !== '@hua/hua-base') throw new Error('desktop acceptance: final application archive has an invalid @hua/hua-base manifest')
  const patch = manifest.dsh?.bundle?.patch
  if (typeof patch !== 'string' || patch === '') throw new Error('desktop acceptance: final @hua/hua-base manifest has no profile patch')
  try { await archive.readFile(join('node_modules', '@hua', 'hua-base', patch)) }
  catch (error) { throw new Error(`desktop acceptance: final application archive omits the Hua profile patch: ${String(error)}`) }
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
    home: freshHome, screenshotPath: join(screenshotRoot, 'canvas-home.png'),
  })
  console.log(`desktop acceptance: ${values.target} final installer opened the Hua canvas home with a fresh HOME`)

  const previousHome = join(temporary, 'previous-profile-home')
  mkdirSync(previousHome)
  seedPreviousProfile(previousHome)
  await smokeRenderer(application.executable, { home: previousHome })
  console.log(`desktop acceptance: ${values.target} opened the Hua canvas home with the existing M1 profile HOME`)

  const missingBundleHome = join(temporary, 'missing-bundle-home')
  mkdirSync(missingBundleHome)
  const hideBundlePreload = join(temporary, 'hide-hua-bundle.cjs')
  writeFileSync(hideBundlePreload, `
const fs = require('node:fs')
const { syncBuiltinESMExports } = require('node:module')
const existsSync = fs.existsSync
fs.existsSync = function (path) {
  if (String(path).replaceAll('\\\\', '/').endsWith('/node_modules/@hua/hua-base/package.json')) return false
  return existsSync.call(this, path)
}
syncBuiltinESMExports()
`)
  const missingBundleScreenshot = join(screenshotRoot, 'missing-hua-base-startup-failure.png')
  try {
    await smokeRenderer(application.executable, {
      home: missingBundleHome, screenshotPath: missingBundleScreenshot, hideHuaBundlePreload,
    })
    throw new Error('desktop acceptance: missing @hua/hua-base unexpectedly passed the canvas check')
  } catch (error) {
    if (error?.code !== 'HUA_PROFILE_STARTUP_PAGE') throw error
    console.log(`desktop acceptance: missing @hua/hua-base was rejected with the startup failure page; screenshot ${missingBundleScreenshot}`)
  }
} finally {
  if (mounted) {
    try { run('hdiutil', ['detach', mount, '-quiet']) }
    catch (error) { console.warn(`desktop acceptance: DMG detach failed: ${String(error)}`) }
  }
  rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
