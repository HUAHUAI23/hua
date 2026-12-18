/** Check client activation in the assembled Electron application. */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'

// Use the same Playwright installation as the Hua desktop fixtures.
const { _electron } = createRequire(new URL('../../../hua/e2e/package.json', import.meta.url))('playwright')

/**
 * @param {string} executablePath Installed Electron executable.
 * @param {{ home?: string, screenshotPath?: string, hideHuaBundlePreload?: string }} [options] Isolated application data, screenshot destination, and optional missing-bundle fault injection.
 * @returns {Promise<void>} Resolves after the canvas home is visible; rejects if startup failure replaces it.
 */
export async function smokeRenderer(executablePath, options = {}) {
  const ownedHome = options.home === undefined
  const home = options.home ?? await mkdtemp(join(tmpdir(), 'desktop-renderer-smoke-'))
  let app
  let page
  let hostOutput = ''
  const rendererOutput = []
  try {
    const env = scrubWindowsSigningEnvironment(process.env)
    delete env.ELECTRON_RUN_AS_NODE
    delete env.HUA_MODEL_MODE
    const userData = join(home, 'electron')
    app = await _electron.launch({
      executablePath,
      args: ['--disable-gpu', '--disable-background-networking', '--user-data-dir=' + userData],
      env: {
        ...env, NODE_OPTIONS: options.hideHuaBundlePreload === undefined
          ? '' : `--require="${options.hideHuaBundlePreload.replaceAll('\\', '/').replaceAll('"', '\\"')}"`,
        HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
        HUA_HOME: home, DSH_HOME: join(home, 'dsh'), NARB_NATIVE_CACHE_DIR: join(home, 'native'),
        DSH_DESKTOP_USER_DATA_DIR: userData, DSH_DESKTOP_OPEN_DEVTOOLS: '0',
        // Keep real credentials out of the smoke process.
        DEEPSEEK_API_KEY: 'renderer-smoke-no-call',
      },
    })
    const childProcess = app.process?.()
    for (const stream of [childProcess?.stdout, childProcess?.stderr]) {
      stream?.on('data', chunk => {
        hostOutput = `${hostOutput}${String(chunk)}`.slice(-256 * 1024)
      })
    }
    try {
      page = await app.firstWindow({ timeout: 60_000 })
      const failure = Promise.withResolvers()
      const inspect = message => {
        const text = message.text()
        rendererOutput.push(text)
        if (rendererOutput.length > 2048) rendererOutput.shift()
        if (/\bentr(?:y|ies) did not activate\b/u.test(text)) failure.reject(new Error(text))
      }
      const inspectHistory = async () => {
        for (const message of await page.consoleMessages({ filter: 'all' })) inspect(message)
      }
      page.on('console', inspect)
      try {
        await Promise.race([
          failure.promise,
          (async () => {
            await inspectHistory()
            const failurePage = page.locator('[data-hua-startup-failure]')
            const applicationReady = (async () => {
                await page.waitForURL('dsh-app://app/**', { timeout: 60_000 })
                await page.locator('#root > :not([data-dsh-boot]):not([data-hua-startup-failure])').first()
                  .waitFor({ state: 'attached', timeout: 60_000 })
                return 'application'
              })()
            const startupFailure = failurePage.waitFor({ state: 'visible', timeout: 60_000 })
              .then(() => 'startup-failure')
            void applicationReady.catch(() => {})
            void startupFailure.catch(() => {})
            const outcome = await Promise.race([applicationReady, startupFailure])
            if (outcome === 'startup-failure') {
              if (options.screenshotPath !== undefined) await page.screenshot({ path: options.screenshotPath })
              const text = await page.locator('body').innerText()
              if (/DSH local build|DSH 本地构建/u.test(text)) {
                throw new Error('desktop runtime: baseline DSH page appeared after a Hua startup failure')
              }
              throw Object.assign(new Error('desktop runtime: Hua startup failure page replaced the canvas home'), {
                code: 'HUA_PROFILE_STARTUP_PAGE',
              })
            }
            if (page.isClosed?.()) throw new Error('desktop runtime: window closed before startup completed')
            await page.getByRole('heading', { name: /^(Your canvases|你的画布)$/u }).waitFor({ state: 'visible', timeout: 60_000 })
            await page.getByRole('button', { name: /^(New canvas|新建画布)$/u }).waitFor({ state: 'visible', timeout: 60_000 })
            const text = await page.locator('body').innerText()
            if (/DSH local build|DSH 本地构建/u.test(text)) {
              throw new Error('desktop runtime: baseline DSH page appeared instead of the Hua canvas home')
            }
            if (options.screenshotPath !== undefined) await page.screenshot({ path: options.screenshotPath })
            await inspectHistory()
          })(),
        ])
      } finally {
        page.off('console', inspect)
      }
    } catch (error) {
      await saveFailureEvidence({ app, page, home, screenshotPath: options.screenshotPath,
        diagnosticDirectory: options.diagnosticDirectory, hostOutput, rendererOutput })
      throw error
    } finally {
      await app.close()
    }
  } finally {
    if (app === undefined) {
      await saveFailureEvidence({ app, page, home, screenshotPath: options.screenshotPath,
        diagnosticDirectory: options.diagnosticDirectory, hostOutput, rendererOutput })
    }
    if (ownedHome) await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

async function saveFailureEvidence({ app, page, home, screenshotPath, diagnosticDirectory, hostOutput, rendererOutput }) {
  const directory = diagnosticDirectory ?? (screenshotPath === undefined ? home : dirname(screenshotPath))
  try {
    await mkdir(directory, { recursive: true })
    if (page !== undefined && !page.isClosed?.()) {
      await page.screenshot({ path: screenshotPath ?? join(directory, 'failure.png') })
    }
    await writeFile(join(directory, 'host-process.log'), hostOutput || '(no Host process output captured)\n')
    const consoleHistory = page === undefined ? [] : await page.consoleMessages({ filter: 'all' })
    for (const message of consoleHistory) rendererOutput.push(message.text())
    await writeFile(join(directory, 'renderer-console.log'), rendererOutput.join('\n') || '(no renderer console output captured)')
    if (app !== undefined && app.evaluate !== undefined) {
      const hostLogDirectory = await app.evaluate(({ app: electronApp }) => electronApp.getPath('logs')).catch(() => undefined)
      if (hostLogDirectory !== undefined) {
        for (const name of await readdir(hostLogDirectory).catch(() => [])) {
          const source = join(hostLogDirectory, name)
          try { await writeFile(join(directory, `host-${basename(name)}`), await readFile(source)) }
          catch (error) { if (error.code !== 'EISDIR') throw error }
        }
      }
    }
  } catch (evidenceError) {
    console.error(`desktop acceptance: failed to save startup diagnostics: ${String(evidenceError)}`)
  }
}
