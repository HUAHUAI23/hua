/** Install the final platform package and verify Hua canvas home, canvas creation, and startup failure handling. */

import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { configureByok, generatedThumbnail } from '../../../hua/e2e/fixtures.ts'
import {
  addAssistantConnection, closeConnectionResult, connectionCard, generateImage, openSettings,
} from '../../../hua/e2e/helpers/product-ui.ts'
import { brand } from '../src/brand.ts'
import { readPackagedCloud } from '../src/cloud-environment.ts'
import { verifyFfmpegResources } from '../src/ffmpeg-resources.ts'
import { removePackageFromAsar } from './asar-bundle-utils.mjs'
import { requiredRuntimePackageFiles } from './pack-hua-runtime.ts'
import { generateThroughRelay, startRelayVendor } from './smoke-relay.mjs'
import { packagedMacOSCua } from './prepare-macos-cua.ts'
import { verifyWindowsCuaHelper } from './verify-windows-cua-helper.ts'
import { startCredentialAcceptance } from './smoke-cli-credentials.ts'
import { captureCredentialFiles, smokeRenderer } from './smoke-renderer.mjs'
import { verifyReinstallation } from './smoke-reinstall.mjs'
import { checkWindowsProcesses, installWindowsPackage } from './smoke-windows-install.ts'
import { VIDEO_ACCEPTANCE_PATCH, verifyVideoWorkspace } from './smoke-video.mjs'

const SCENARIO_TIMEOUT_MS = 240_000
const MACOS_ENTITLEMENTS = fileURLToPath(new URL('./macos-entitlements.plist', import.meta.url))

const { values } = parseArgs({ options: {
  target: { type: 'string' }, artifact: { type: 'string' }, screenshots: { type: 'string' },
  // The unsigned package scripts select `none`.
  cloud: { type: 'string', default: 'none' },
}, allowPositionals: false })
if (!values.target || !values.artifact || !values.screenshots) {
  throw new Error('desktop acceptance: --target, --artifact, and --screenshots are required')
}

// Windows TEMP can include an 8.3 alias. Launch every installed process under the same name as /D.
const temporary = realpathSync.native(mkdtempSync(join(tmpdir(), 'hua-installed-package-')))
const mount = join(temporary, 'mounted')
const installation = join(temporary, 'installed')
const reinstallHome = join(temporary, 'reinstall-home')
const screenshotRoot = join(values.screenshots, `hua-acceptance-screenshots-${values.target}`)
mkdirSync(mount)
mkdirSync(installation)
mkdirSync(screenshotRoot, { recursive: true })
let mounted = false

function run(file, args) {
  execFileSync(file, args, { stdio: 'inherit', timeout: 120_000, windowsHide: true })
}

function verifyInstalledComputerUse(archive) {
  const root = join(archive + '.unpacked', 'dsh')
  if (values.target === 'win-x64') {
    const script = fileURLToPath(new URL('./smoke-windows-cua.ps1', import.meta.url))
    run('pwsh', ['-NoProfile', '-NonInteractive', '-File', script, '-Executable', verifyWindowsCuaHelper(root, 'x64')])
  } else {
    const script = fileURLToPath(new URL('../../../scripts/cua-helper/smoke.py', import.meta.url))
    run('python3', ['-B', script, packagedMacOSCua(root, values.target === 'mac-arm64' ? 'arm64' : 'x64')])
  }
  console.log(`desktop acceptance: ${values.target} installed Computer Use helper returned permission status and exited`)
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

function installedApplication(replace = false) {
  if (values.target.startsWith('mac-')) {
    if (!mounted) {
      run('hdiutil', ['attach', values.artifact, '-readonly', '-nobrowse', '-mountpoint', mount])
      mounted = true
    }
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
    installWindowsPackage(values.artifact, installation, reinstallHome, replace)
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
  await visit('@hua/hua-run')
  console.log(
    `desktop acceptance: final application archive contains ${String(visited.size)} Hua runtime packages and ${String(verifiedFiles)} declared runtime files`,
  )
}

const HOST_STARTED = 'dsh desktop host: profile startup completed'
const REAL_MODE = /^desktop: model mode real$/mu
const KEYCHAIN_ACCESS = /^(?:hua keychain: safe-storage|desktop secure storage: safeStorage|desktop account storage: (?:safeStorage|account token))/mu

/**
 * Require startup output from the Host, and no system keychain access from Main or Host.
 * @param {string} output Main and Host stderr collected by the scenario.
 * @param {string} scenario Scenario label for failures.
 */
function assertNoKeychainAccess(output, scenario) {
  if (!output.includes(HOST_STARTED)) throw new Error(`desktop acceptance: ${scenario} produced no Desktop Host startup diagnostics`)
  const access = KEYCHAIN_ACCESS.exec(output)
  if (access !== null) throw new Error(`desktop acceptance: ${scenario} accessed the system keychain before anything was saved: ${access[0]}`)
}

const ACCEPTANCE_UPSTREAM = 'Hua acceptance'

const ACCOUNT_SECTION = /^(Account|账号)$/u
const ACCOUNT_REGION = /^(hua account|hua 账号)$/u
const NOT_CONNECTED = /This version is not connected to the cloud|当前版本未接入云端/u
const SIGN_IN = /^(Sign in|登录)$/u

/**
 * Require the installed resources to name the expected cloud environment.
 * @param {string} archive Installed `app.asar`, whose directory is the resources directory.
 * @returns {Promise<string>} Packaged environment name.
 */
async function verifyInstalledCloud(archive) {
  const { environment } = await readPackagedCloud(join(archive, '..'))
  if (environment !== values.cloud) {
    throw new Error(`desktop acceptance: the installed application ships cloud environment ${environment}, expected ${values.cloud}`)
  }
  console.log(`desktop acceptance: ${values.target} ships cloud environment ${environment}`)
  return environment
}

/**
 * Open Settings > Account and require the state that belongs to the packaged cloud environment.
 * @param {any} page Playwright page of the main workspace.
 * @param {string} environment Packaged environment name.
 */
async function verifyAccountPage(page, environment) {
  const dialog = await openSettings(page)
  await dialog.getByRole('button', { name: ACCOUNT_SECTION }).click({ timeout: 15_000 })
  const account = dialog.getByRole('region', { name: ACCOUNT_REGION })
  const signIn = account.getByRole('button', { name: SIGN_IN })
  if (environment === 'none') {
    await account.getByText(NOT_CONNECTED).waitFor({ state: 'visible', timeout: 60_000 })
    if (await account.getByRole('button').count() > 0) {
      throw new Error('desktop acceptance: the account page of a build without cloud access offers cloud actions')
    }
  } else {
    await signIn.waitFor({ state: 'visible', timeout: 60_000 })
  }
  await page.screenshot({ path: join(screenshotRoot, 'account.png') })
}

/**
 * Require the Host to have used the packaged cloud environment.
 * @param {string} output Main and Host stderr collected by the scenario.
 * @param {string} environment Packaged environment name.
 */
function assertHostCloud(output, environment) {
  const used = /^hua account: cloud environment (\S+)/mu.exec(output)?.[1]
  if (used !== environment) throw new Error(`desktop acceptance: the Host used cloud environment ${String(used)}, expected ${environment}`)
  if (environment === 'none' && output.includes('hua account: account restore started')) {
    throw new Error('desktop acceptance: a build without cloud access tried to restore an account')
  }
}

async function assistantSettings(page) {
  const settings = await openSettings(page)
  await settings.getByRole('button', { name: /^(Assistant models|助手模型)$/u }).click()
  return settings
}

async function setCliAccess(settings, enabled) {
  const name = /^(Allow the command line to use saved keys|允许命令行使用已保存的密钥)$/u
  await settings.getByRole('switch', { name, checked: !enabled, disabled: false }).click()
  await settings.getByRole('switch', { name, checked: enabled, disabled: false }).waitFor({ timeout: 60_000 })
}

async function saveAssistant(page, apiKey, cli) {
  const dialog = await addAssistantConnection(page, {
    kind: 'compatible', baseUrl: cli.baseUrl, model: cli.model, apiKey, name: ACCEPTANCE_UPSTREAM,
  })
  await closeConnectionResult(dialog)
}

/**
 * Require the acceptance connection card to show the saved key's mask, which the Host only reports for a key that
 * its keychain document holds.
 * @param {any} page Playwright page showing AI services.
 * @param {string} apiKey Saved key.
 */
async function assertConnectionKeyConfigured(page, apiKey) {
  const card = connectionCard(page, ACCEPTANCE_UPSTREAM)
  await card.waitFor({ state: 'visible', timeout: 60_000 })
  if (!(await card.innerText()).includes(`••••${apiKey.slice(-4)}`)) {
    throw new Error('desktop acceptance: the acceptance connection reports no saved key')
  }
}

/**
 * Give a disposable HOME the runner's keychain search list and default keychain.
 * macOS Security reads the user keychain preferences from `$HOME/Library/Preferences`, so an app launched with a
 * disposable HOME has no default keychain, and its first keychain write waits on a "keychain not found" dialog that
 * nobody answers. In CI the runner's list holds only the disposable keychain the workflow created.
 * @param {string} home Disposable HOME of the saved-key scenario.
 */
function shareUserKeychains(home) {
  const security = (args, env) => execFileSync('security', args, { encoding: 'utf8', env, timeout: 30_000 })
  const quoted = text => [...text.matchAll(/"([^"]+)"/gu)].map(match => match[1])
  const keychainHome = { ...process.env, HOME: home }
  const keychains = quoted(security(['list-keychains', '-d', 'user'], process.env))
  const [defaultKeychain] = quoted(security(['default-keychain', '-d', 'user'], process.env))
  if (keychains.length === 0 || defaultKeychain === undefined) {
    throw new Error('desktop acceptance: the runner has no user keychain search list or default keychain')
  }
  let before
  try {
    before = security(['default-keychain', '-d', 'user'], keychainHome).trim()
  } catch (error) {
    before = `none (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`
  }
  console.log(`desktop acceptance: disposable HOME default keychain before setup: ${before}`)
  mkdirSync(join(home, 'Library', 'Preferences'), { recursive: true })
  security(['list-keychains', '-d', 'user', '-s', ...keychains], keychainHome)
  security(['default-keychain', '-d', 'user', '-s', defaultKeychain], keychainHome)
  const after = security(['default-keychain', '-d', 'user'], keychainHome).trim()
  if (!after.includes(defaultKeychain)) throw new Error(`desktop acceptance: disposable HOME default keychain is ${after}, expected ${defaultKeychain}`)
  // A lookup that waits on a dialog is killed; 44 means the search answered "not found" without one.
  try {
    execFileSync('security', ['find-generic-password', '-s', 'hua-acceptance-keychain-probe'], { env: keychainHome, stdio: 'ignore', timeout: 20_000 })
  } catch (error) {
    const status = typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
    if (status !== 44) throw new Error(`desktop acceptance: keychain lookup under the disposable HOME did not answer without a dialog (status ${String(status)})`)
  }
  console.log(`desktop acceptance: disposable HOME uses the runner keychains (default ${after})`)
}

async function verifyFirstSavedKey({ executable, archive }, home) {
  const apiKey = `sk-hua-acceptance-${randomBytes(16).toString('hex')}`
  const cli = await startCredentialAcceptance(dirname(archive), home, apiKey)
  const grant = join(home, 'cli-credentials.grant')
  const desktop = (scenario, workspaceAction) => smokeRenderer(executable, {
    home, requireNormalExit: true, workspaceAction,
    screenshotPath: join(screenshotRoot, `canvas-home-${scenario}.png`),
    diagnosticDirectory: join(screenshotRoot, 'diagnostics', scenario),
    timeoutMs: SCENARIO_TIMEOUT_MS,
  })
  try {
    let checkFiles
    const saved = await desktop('saved-key', async (page) => {
      const settings = await assistantSettings(page)
      await saveAssistant(page, apiKey, cli)
      await assertConnectionKeyConfigured(page, apiKey)
      await setCliAccess(settings, true)
      if (!statSync(grant).size) throw new Error('desktop acceptance: empty CLI grant')
      checkFiles = await captureCredentialFiles(home, apiKey)
    })
    if (!saved.hostOutput.includes('hua keychain: safe-storage encrypt request completed')) {
      throw new Error('desktop acceptance: saving the API key did not complete a keychain encryption')
    }
    await checkFiles()
    await cli.check('authorized')
    await checkFiles()
    console.log(`desktop acceptance: ${values.target} installed dsh hua-run authenticated one task via the credential process after desktop exit`)

    const reopened = await desktop('reopened-saved-key', async (page) => {
      const settings = await assistantSettings(page)
      await assertConnectionKeyConfigured(page, apiKey)
      await setCliAccess(settings, false)
      if (existsSync(grant)) throw new Error('desktop acceptance: revocation left the CLI grant in place')
      await cli.check('busy')
      await checkFiles()
      console.log(`desktop acceptance: ${values.target} desktop Host authenticated one task with CLI access off and no credential process`)
    })
    if (!reopened.hostOutput.includes('hua keychain: safe-storage decrypt request completed')) {
      throw new Error('desktop acceptance: relaunch did not read the saved API key back from the keychain')
    }
    await checkFiles()
    await cli.check('revoked')
    await checkFiles()
    console.log(`desktop acceptance: ${values.target} revoked CLI access with guidance and no request, ciphertext and profile key unchanged`)
  } finally {
    await cli.close()
  }
}

const RESOLVED_HUA_BASE = /^dsh desktop host: resolvedBundles=.*?@hua\/hua-base=>([^,\]\r\n]+)/mu

/**
 * Require the Host to have loaded @hua/hua-base from the installed application archive.
 * @param {string} output Main and Host stderr collected by the scenario.
 * @param {string} scenario Scenario label for failures.
 */
function assertHuaBaseFromApplication(output, scenario) {
  const resolved = RESOLVED_HUA_BASE.exec(output)?.[1]?.trim()
  if (resolved === undefined) throw new Error(`desktop acceptance: ${scenario} reported no @hua/hua-base resolution`)
  if (!/[\\/]app\.asar[\\/]dsh[\\/]node_modules[\\/]@hua[\\/]hua-base$/u.test(resolved)) {
    throw new Error(`desktop acceptance: ${scenario} resolved @hua/hua-base outside the installed application: ${resolved}`)
  }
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

/** Verify the installed Host can ingest a replayed image and derive its thumbnail without a system Node override.
 * @param {string} executable Installed Electron executable.
 */
async function verifyGeneratedImage(executable) {
  const home = join(temporary, 'image-home')
  mkdirSync(home)
  const replay = await configureByok(home)
  try {
    await smokeRenderer(executable, {
      home,
      imageReplayEnv: replay.env,
      diagnosticDirectory: join(screenshotRoot, 'diagnostics', 'generated-image'),
      timeoutMs: SCENARIO_TIMEOUT_MS,
      workspaceAction: async page => {
        const node = await generateImage(page, '画一只猫')
        const image = node.getByRole('img')
        await image.waitFor({ state: 'visible', timeout: 60_000 })
        const bytes = await generatedThumbnail(image)
        writeFileSync(join(screenshotRoot, 'generated-thumbnail.webp'), Buffer.from(bytes))
        await page.screenshot({ path: join(screenshotRoot, 'generated-image.png') })
      },
    })
    if (replay.requests.length !== 1) throw new Error('Expected one image generation request')
    console.log(`desktop acceptance: ${values.target} decoded the generated image and its WebP thumbnail`)
  } finally {
    await replay.close()
  }
}

/**
 * Run the installed application without `HUA_MODEL_MODE`, as a user starts it: a new relay connection must be tested and
 * used for generation and a reference image edit through requests that reach the relay with the entered key.
 * @param {string} executable Installed Electron executable.
 */
async function verifyRealModeRelay(executable) {
  const home = join(temporary, 'relay-home')
  mkdirSync(home)
  if (values.target.startsWith('mac-')) shareUserKeychains(home)
  const relay = await startRelayVendor(temporary)
  try {
    const apiKey = `sk-hua-acceptance-${randomBytes(16).toString('hex')}`
    const { hostOutput } = await smokeRenderer(executable, {
      home,
      imageReplayEnv: relay.env,
      diagnosticDirectory: join(screenshotRoot, 'diagnostics', 'relay'),
      timeoutMs: SCENARIO_TIMEOUT_MS,
      workspaceAction: async page => {
        await generateThroughRelay(page, relay, apiKey)
        await page.screenshot({ path: join(screenshotRoot, 'relay-generated-image.png') })
      },
    })
    if (!REAL_MODE.test(hostOutput)) throw new Error('desktop acceptance: the installed application did not start in real model mode')
    console.log(`desktop acceptance: ${values.target} without HUA_MODEL_MODE tested a relay connection and generated an image through it, then edited with a reference image`)
  } finally {
    await relay.close()
  }
}

/**
 * Verify the FFmpeg files of the installed application and report how much space they add.
 * @param {string} archive Installed `app.asar`, whose directory is the resources directory.
 * @returns {Promise<string>} Real path of the FFmpeg payload for this target.
 */
async function verifyInstalledFfmpeg(archive) {
  const root = realpathSync.native(join(archive, '..', 'ffmpeg', `${process.platform}-${values.target.endsWith('arm64') ? 'arm64' : 'x64'}`))
  await verifyFfmpegResources(root, process.platform)
  const bytes = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).reduce((sum, entry) => sum + statSync(join(entry.parentPath, entry.name)).size, 0)
  const megabytes = size => (size / 1e6).toFixed(1)
  const summary = `${values.target}: installer ${megabytes(statSync(values.artifact).size)} MB; installed FFmpeg and caption font ${megabytes(bytes)} MB`
  console.log(`desktop acceptance: ${summary}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`)
  return root
}

/**
 * Import a video with its cover, take its tail frame, and compose and play a captioned short in the installed
 * application, without any FFmpeg configuration in its environment.
 * @param {string} executable Installed Electron executable.
 * @param {string} ffmpegRoot Installed FFmpeg payload the Host must use.
 */
async function verifyInstalledVideo(executable, ffmpegRoot) {
  const home = join(temporary, 'video-home')
  mkdirSync(home)
  const replay = await configureByok(home, { patch: VIDEO_ACCEPTANCE_PATCH })
  try {
    let used
    await smokeRenderer(executable, {
      home,
      imageReplayEnv: replay.env,
      diagnosticDirectory: join(screenshotRoot, 'diagnostics', 'video'),
      timeoutMs: SCENARIO_TIMEOUT_MS + 120_000,
      workspaceAction: async page => { used = await verifyVideoWorkspace(page, home, screenshotRoot) },
    })
    if (relative(ffmpegRoot, realpathSync.native(used.ffmpeg)) !== join('bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')) {
      throw new Error(`desktop acceptance: the Host used FFmpeg outside the installed application: ${used.ffmpeg}`)
    }
    console.log(`desktop acceptance: ${values.target} imported a video with a cover, derived its tail frame, and played a composition with a Chinese caption using FFmpeg ${used.version}`)
  } finally {
    await replay.close()
  }
}

try {
  if (values.target === 'win-x64') checkWindowsProcesses(temporary, 'probe')
  const application = installedApplication()
  verifyInstalledComputerUse(application.archive)
  await verifyHuaBundle(application.archive)
  const cloudEnvironment = await verifyInstalledCloud(application.archive)
  const ffmpegRoot = await verifyInstalledFfmpeg(application.archive)
  console.log(`desktop acceptance: ${values.target} final application archive contains @hua/hua-base`)

  const freshHome = join(temporary, 'fresh-home')
  mkdirSync(freshHome)
  const fresh = await smokeRenderer(application.executable, {
    home: freshHome,
    brandScreenshotDirectory: screenshotRoot,
    screenshotPath: join(screenshotRoot, 'canvas-home.png'),
    editorScreenshotPath: join(screenshotRoot, 'canvas-editor.png'),
    diagnosticDirectory: join(screenshotRoot, 'diagnostics', 'fresh-home'),
    timeoutMs: SCENARIO_TIMEOUT_MS,
    workspaceAction: page => verifyAccountPage(page, cloudEnvironment),
  })
  console.log(`desktop acceptance: ${values.target} final installer opened the Hua canvas home and created a canvas with a fresh HOME`)
  assertHostCloud(fresh.hostOutput, cloudEnvironment)
  console.log(`desktop acceptance: ${values.target} account page matches cloud environment ${cloudEnvironment} without configuration from the caller`)
  assertNoKeychainAccess(fresh.hostOutput, 'fresh HOME startup')
  assertHuaBaseFromApplication(fresh.hostOutput, 'fresh HOME startup')
  console.log(`desktop acceptance: ${values.target} fresh HOME reached the canvas editor without system keychain access`)

  await verifyReinstallation(application.executable, reinstallHome, screenshotRoot, () => installedApplication(true))

  const keyHome = join(temporary, 'saved-key-home')
  mkdirSync(keyHome)
  if (values.target.startsWith('mac-')) shareUserKeychains(keyHome)
  await verifyFirstSavedKey(application, keyHome)

  await verifyRealModeRelay(application.executable)
  await verifyGeneratedImage(application.executable)
  await verifyInstalledVideo(application.executable, ffmpegRoot)

  const previousHome = join(temporary, 'previous-profile-home')
  mkdirSync(previousHome)
  seedPreviousProfile(previousHome)
  const previous = await smokeRenderer(application.executable, {
    home: previousHome,
    screenshotPath: join(screenshotRoot, 'canvas-home-existing-m1-profile.png'),
    editorScreenshotPath: join(screenshotRoot, 'canvas-editor-existing-m1-profile.png'),
    diagnosticDirectory: join(screenshotRoot, 'diagnostics', 'existing-m1-profile'),
    timeoutMs: SCENARIO_TIMEOUT_MS,
  })
  assertHuaBaseFromApplication(previous.hostOutput, 'existing M1 profile startup')
  console.log(`desktop acceptance: ${values.target} opened the Hua canvas home and created a canvas with the existing M1 profile HOME`)

  const missingBundleHome = join(temporary, 'missing-bundle-home')
  mkdirSync(missingBundleHome)
  const removedEntries = await removePackageFromAsar(application.archive, '@hua/hua-base')
  if (values.target.startsWith('mac-')) {
    // The unsigned x64 build has unsigned helper apps, which a shallow re-sign of the outer bundle rejects.
    run('codesign', ['--force', '--deep', '--sign', '-', '--entitlements', MACOS_ENTITLEMENTS, application.appPath])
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
  if (values.target === 'win-x64') {
    try { checkWindowsProcesses(temporary, 'cleanup') }
    catch (error) { console.warn(`desktop acceptance: cleanup process check failed: ${String(error)}`) }
  }
  const cleanupStart = Date.now()
  console.log('desktop acceptance: removing temporary installation and profiles')
  // Node's asynchronous remover handles Windows EPERM on individual read-only files.
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  console.log(`desktop acceptance: removed temporary installation and profiles in ${Date.now() - cleanupStart}ms`)
}
