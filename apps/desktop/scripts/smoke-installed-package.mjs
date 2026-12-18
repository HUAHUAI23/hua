/** Install the final platform package and verify the Hua canvas window. */

import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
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

function installedApplicationPath() {
  if (values.target.startsWith('mac-')) {
    run('hdiutil', ['attach', values.artifact, '-readonly', '-nobrowse', '-mountpoint', mount])
    mounted = true
    const appName = readdirSync(mount).find(name => name.endsWith('.app'))
    if (!appName) throw new Error('desktop acceptance: final DMG contains no .app')
    const appPath = join(installation, appName)
    cpSync(join(mount, appName), appPath, { recursive: true, dereference: false, preserveTimestamps: true })
    return join(appPath, 'Contents', 'MacOS', brand.productName)
  }
  if (values.target === 'win-x64') {
    run(values.artifact, ['/S', `/D=${installation}`])
    return join(installation, `${brand.productName}.exe`)
  }
  throw new Error(`desktop acceptance: unsupported target ${values.target}`)
}

function seedPreviousProfile(home) {
  const profile = join(home, 'profiles', 'hua')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'package.json'), `${JSON.stringify({
    name: 'dsh-profile-hua', private: true, dependencies: {},
    dsh: { profile: { bundles: ['@hua/hua-base'] } },
  }, null, 2)}\n`)
  writeFileSync(join(profile, 'cordis.patch.yml'), '# Previous Hua profile patch\n')
}

try {
  const executable = installedApplicationPath()
  const freshHome = join(temporary, 'fresh-home')
  mkdirSync(freshHome)
  await smokeRenderer(executable, {
    home: freshHome, screenshotPath: join(screenshotRoot, 'canvas-home.png'),
  })
  console.log(`desktop acceptance: ${values.target} final installer opened the Hua canvas home with a fresh HOME`)

  if (values.target === 'mac-arm64') {
    const previousHome = join(temporary, 'previous-profile-home')
    mkdirSync(previousHome)
    seedPreviousProfile(previousHome)
    await smokeRenderer(executable, { home: previousHome })
    console.log('desktop acceptance: existing M1 Hua profile opened the Hua canvas home')
  }
} finally {
  if (mounted) {
    try { run('hdiutil', ['detach', mount, '-quiet']) }
    catch (error) { console.warn(`desktop acceptance: DMG detach failed: ${String(error)}`) }
  }
  rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
