/** Check client activation in the assembled Electron application. */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'

// Use the same Playwright installation as the Hua desktop fixtures.
const { _electron } = createRequire(new URL('../../../hua/e2e/package.json', import.meta.url))('playwright')

const DEFAULT_SCENARIO_TIMEOUT_MS = 240_000
const SCREENSHOT_TIMEOUT_MS = 10_000
const DIAGNOSTIC_TIMEOUT_MS = 5_000
const CLOSE_TIMEOUT_MS = 10_000

/**
 * Bound an async operation so hung Electron IPC or Chromium screenshot calls never stall CI.
 * @template T
 * @param {Promise<T>} promise Operation to bound.
 * @param {number} timeoutMs Maximum duration in milliseconds.
 * @param {string} message Timeout error message.
 * @returns {Promise<T>} The settled operation value before the deadline.
 */
async function withTimeout(promise, timeoutMs, message) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { reject(new Error(message)) }, timeoutMs)
    timer.unref?.()
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * Capture a PNG screenshot using Playwright first and falling back to Electron's native capturePage.
 * @param {{ app: any, page: any, path: string, timeoutMs?: number }} options Capture targets and deadline.
 * @returns {Promise<'playwright' | 'electron-capturePage'>} Which capture backend produced the screenshot.
 */
async function captureScreenshot({ app, page, path, timeoutMs = SCREENSHOT_TIMEOUT_MS }) {
  let playwrightError
  if (page !== undefined && !page.isClosed?.() && typeof page.screenshot === 'function') {
    try {
      await withTimeout(
        page.screenshot({ path, animations: 'disabled', timeout: timeoutMs }),
        timeoutMs + 2_000,
        `page.screenshot timed out after ${String(timeoutMs)}ms`,
      )
      return 'playwright'
    } catch (error) {
      playwrightError = error
    }
  }
  if (app !== undefined && typeof app.evaluate === 'function') {
    const pngBase64 = await withTimeout(app.evaluate(async ({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows().filter(win => !win.isDestroyed())
      const target = windows.find(win => win.isVisible()) ?? windows[0]
      if (!target) return null
      const image = await target.webContents.capturePage()
      return image.toPNG().toString('base64')
    }), timeoutMs, `BrowserWindow.webContents.capturePage timed out after ${String(timeoutMs)}ms`)
    if (typeof pngBase64 === 'string' && pngBase64.length > 0) {
      await writeFile(path, Buffer.from(pngBase64, 'base64'))
      return 'electron-capturePage'
    }
  }
  throw playwrightError ?? new Error('desktop acceptance: no open window available for screenshot')
}

/**
 * Close an Electron application cleanly within a bounded deadline, force-killing on hang.
 * @param {any} app Playwright ElectronApplication handle.
 * @returns {Promise<void>} Resolves once closed or forcefully terminated.
 */
async function closeElectronApp(app) {
  if (app === undefined) return
  try {
    await withTimeout(app.close(), CLOSE_TIMEOUT_MS, `Electron app.close timed out after ${String(CLOSE_TIMEOUT_MS)}ms`)
  } catch (error) {
    console.warn(`desktop acceptance: forcing Electron exit after close failure: ${String(error)}`)
    try { app.process?.()?.kill('SIGKILL') }
    catch (_killError) { /* The child may already have exited before SIGKILL ran. */ }
  }
}

/**
 * Dismiss the native BYOK welcome window when a fresh HOME has no stored keychain credential.
 * @param {any} app Playwright ElectronApplication handle.
 * @param {any} mainPage Main workspace page to keep untouched.
 * @returns {{ settle: () => Promise<void>, dispose: () => void }} Controls for awaiting and detaching the watcher.
 */
function watchWelcomeWindow(app, mainPage) {
  const attempted = new WeakSet()
  const pending = new Set()
  const inspectWindow = win => {
    if (win === undefined || win === mainPage || attempted.has(win)) return
    attempted.add(win)
    const task = (async () => {
      try {
        if (win.isClosed?.()) return
        if (typeof win.waitForLoadState === 'function') {
          await win.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => undefined)
        }
        const url = typeof win.url === 'function' ? win.url() : ''
        if (!/welcome\.html(?:[?#]|$)/u.test(url)) return
        const skipButton = win.locator('#skip-key')
        await skipButton.waitFor({ state: 'visible', timeout: 30_000 })
        const closed = typeof win.waitForEvent === 'function'
          ? win.waitForEvent('close', { timeout: 15_000 }).catch(() => undefined)
          : Promise.resolve()
        await skipButton.click({ timeout: 15_000 })
        await closed
      } catch (_welcomeError) {
        // Welcome window may close on its own or never appear on startup-failure runs.
      }
    })().finally(() => { pending.delete(task) })
    pending.add(task)
  }
  const scan = () => {
    if (typeof app.windows !== 'function') return
    for (const win of app.windows()) inspectWindow(win)
  }
  if (typeof app.on === 'function') app.on('window', inspectWindow)
  scan()
  return {
    async settle() {
      scan()
      if (pending.size === 0) return
      await withTimeout(Promise.allSettled([...pending]), 30_000, 'welcome window dismissal timed out').catch(() => undefined)
    },
    dispose() {
      if (typeof app.off === 'function') app.off('window', inspectWindow)
    },
  }
}

/**
 * @param {string} executablePath Installed Electron executable.
 * @param {{ home?: string, screenshotPath?: string, diagnosticDirectory?: string, hideHuaBundlePreload?: string, timeoutMs?: number }} [options] Isolated application data, screenshot destination, and optional missing-bundle fault injection.
 * @returns {Promise<void>} Resolves after the canvas home is visible; rejects if startup failure replaces it.
 */
export async function smokeRenderer(executablePath, options = {}) {
  const ownedHome = options.home === undefined
  const home = options.home ?? await mkdtemp(join(tmpdir(), 'desktop-renderer-smoke-'))
  const scenarioTimeoutMs = options.timeoutMs ?? DEFAULT_SCENARIO_TIMEOUT_MS
  let app
  let page
  let hostOutput = ''
  let screenshotCaptured = false
  const rendererOutput = []
  const seenConsoleEntries = new Set()
  const recordRenderer = entry => {
    if (seenConsoleEntries.has(entry)) return
    seenConsoleEntries.add(entry)
    rendererOutput.push(entry)
    if (rendererOutput.length > 2048) rendererOutput.shift()
  }
  try {
    const env = scrubWindowsSigningEnvironment(process.env)
    delete env.ELECTRON_RUN_AS_NODE
    delete env.HUA_MODEL_MODE
    const userData = join(home, 'electron')
    app = await withTimeout(_electron.launch({
      executablePath,
      args: ['--disable-gpu', '--disable-background-networking', '--user-data-dir=' + userData],
      env: {
        ...env, NODE_OPTIONS: options.hideHuaBundlePreload === undefined
          ? '' : `--require="${options.hideHuaBundlePreload.replaceAll('\\', '/').replaceAll('"', '\\"')}"`,
        HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
        HUA_HOME: home, DSH_HOME: join(home, 'dsh'), NARB_NATIVE_CACHE_DIR: join(home, 'native'),
        DSH_DESKTOP_USER_DATA_DIR: userData, DSH_DESKTOP_OPEN_DEVTOOLS: '0',
        DSH_DESKTOP_HOST_STDERR: '1',
        // Keep real credentials out of the smoke process.
        DEEPSEEK_API_KEY: 'renderer-smoke-no-call',
      },
    }), 60_000, 'desktop acceptance: Electron launch timed out')
    const childProcess = app.process?.()
    for (const stream of [childProcess?.stdout, childProcess?.stderr]) {
      stream?.on('data', chunk => {
        hostOutput = `${hostOutput}${String(chunk)}`.slice(-256 * 1024)
      })
    }
    try {
      await withTimeout((async () => {
        page = await app.firstWindow({ timeout: 60_000 })
        const welcomeWatcher = watchWelcomeWindow(app, page)
        const failure = Promise.withResolvers()
        const inspect = message => {
          const text = message.text()
          const level = typeof message.type === 'function' ? message.type() : undefined
          recordRenderer(level === undefined ? text : `[${level}] ${text}`)
          if (/\bentr(?:y|ies) did not activate\b/u.test(text)) failure.reject(new Error(text))
        }
        const onPageError = error => {
          recordRenderer(`[pageerror] ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
        }
        const onRequestFailed = request => {
          const method = typeof request.method === 'function' ? request.method() : 'GET'
          const url = typeof request.url === 'function' ? request.url() : ''
          const reason = typeof request.failure === 'function' ? request.failure()?.errorText ?? '' : ''
          recordRenderer(`[requestfailed] ${method} ${url} ${reason}`.trim())
        }
        const inspectHistory = async () => {
          for (const message of await page.consoleMessages({ filter: 'all' })) inspect(message)
        }
        page.on('console', inspect)
        page.on('pageerror', onPageError)
        page.on('requestfailed', onRequestFailed)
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
                if (options.screenshotPath !== undefined) {
                  await captureScreenshot({ app, page, path: options.screenshotPath })
                  screenshotCaptured = true
                }
                const text = await page.locator('body').innerText()
                if (/DSH local build|DSH 本地构建/u.test(text)) {
                  throw new Error('desktop runtime: baseline DSH page appeared after a Hua startup failure')
                }
                throw Object.assign(new Error('desktop runtime: Hua startup failure page replaced the canvas home'), {
                  code: 'HUA_PROFILE_STARTUP_PAGE',
                })
              }
              await welcomeWatcher.settle()
              if (page.isClosed?.()) throw new Error('desktop runtime: window closed before startup completed')
              const canvasHeading = page.getByRole('heading', { name: /^(Your canvases|你的画布)$/u })
              const canvasNav = page.getByRole('button', { name: /^(Canvas|画布)$/u })
              const headingReady = canvasHeading.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'heading')
              const navReady = canvasNav.waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'nav')
              void headingReady.catch(() => {})
              void navReady.catch(() => {})
              const landing = await Promise.race([headingReady, navReady])
              if (landing === 'nav') {
                await canvasNav.click({ timeout: 15_000 })
                await canvasHeading.waitFor({ state: 'visible', timeout: 60_000 })
              }
              await page.getByRole('button', { name: /^(New canvas|新建画布)$/u }).waitFor({ state: 'visible', timeout: 60_000 })
              const text = await page.locator('body').innerText()
              if (/DSH local build|DSH 本地构建/u.test(text)) {
                throw new Error('desktop runtime: baseline DSH page appeared instead of the Hua canvas home')
              }
              if (options.screenshotPath !== undefined) {
                await captureScreenshot({ app, page, path: options.screenshotPath })
                screenshotCaptured = true
              }
              await inspectHistory()
            })(),
          ])
        } finally {
          welcomeWatcher.dispose()
          page.off('console', inspect)
          page.off('pageerror', onPageError)
          page.off('requestfailed', onRequestFailed)
        }
      })(), scenarioTimeoutMs, `desktop acceptance: scenario timed out after ${String(scenarioTimeoutMs)}ms`)
    } catch (error) {
      await saveFailureEvidence({
        app, page, home, error, screenshotPath: options.screenshotPath,
        diagnosticDirectory: options.diagnosticDirectory, hostOutput, rendererOutput,
        recordRenderer, screenshotCaptured,
      })
      throw error
    } finally {
      await closeElectronApp(app)
    }
  } finally {
    if (app === undefined) {
      await saveFailureEvidence({
        app, page, home, error: new Error('Electron failed to launch'), screenshotPath: options.screenshotPath,
        diagnosticDirectory: options.diagnosticDirectory, hostOutput, rendererOutput,
        recordRenderer, screenshotCaptured,
      })
    }
    if (ownedHome) await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

async function saveFailureEvidence({
  app, page, home, error, screenshotPath, diagnosticDirectory, hostOutput, rendererOutput, recordRenderer, screenshotCaptured,
}) {
  const directory = diagnosticDirectory ?? (screenshotPath === undefined ? home : dirname(screenshotPath))
  const diagnosticErrors = []
  try {
    await mkdir(directory, { recursive: true })
  } catch (mkdirError) {
    console.error(`desktop acceptance: failed to create diagnostic directory: ${String(mkdirError)}`)
    return
  }

  try {
    await writeFile(join(directory, 'host-process.log'), hostOutput || '(no Host process output captured)\n')
  } catch (writeError) {
    diagnosticErrors.push(`host-process.log: ${String(writeError)}`)
  }

  try {
    if (page !== undefined && typeof page.consoleMessages === 'function' && !page.isClosed?.()) {
      const consoleHistory = await withTimeout(
        page.consoleMessages({ filter: 'all' }),
        DIAGNOSTIC_TIMEOUT_MS,
        'page.consoleMessages timed out',
      )
      for (const message of consoleHistory) {
        const level = typeof message.type === 'function' ? message.type() : undefined
        recordRenderer(level === undefined ? message.text() : `[${level}] ${message.text()}`)
      }
    }
  } catch (consoleError) {
    diagnosticErrors.push(`consoleMessages: ${String(consoleError)}`)
  }

  try {
    await writeFile(
      join(directory, 'renderer-console.log'),
      rendererOutput.length > 0 ? `${rendererOutput.join('\n')}\n` : '(no renderer console output captured)\n',
    )
  } catch (writeError) {
    diagnosticErrors.push(`renderer-console.log: ${String(writeError)}`)
  }

  let screenshotOutcome = screenshotCaptured ? 'already-captured' : 'not-attempted'
  if (!screenshotCaptured) {
    const targetPath = screenshotPath ?? join(directory, 'failure.png')
    try {
      screenshotOutcome = await captureScreenshot({ app, page, path: targetPath, timeoutMs: SCREENSHOT_TIMEOUT_MS })
    } catch (captureError) {
      screenshotOutcome = `failed: ${String(captureError)}`
      diagnosticErrors.push(`screenshot: ${String(captureError)}`)
    }
  }

  const windowState = {
    error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    mainPageUrl: null,
    mainPageClosed: null,
    windows: null,
    document: null,
    screenshot: screenshotOutcome,
    diagnosticErrors,
  }
  try {
    if (page !== undefined) {
      windowState.mainPageClosed = typeof page.isClosed === 'function' ? page.isClosed() : false
      if (typeof page.url === 'function') windowState.mainPageUrl = page.url()
    }
  } catch (urlError) {
    diagnosticErrors.push(`mainPageUrl: ${String(urlError)}`)
  }
  try {
    if (app !== undefined && typeof app.evaluate === 'function') {
      windowState.windows = await withTimeout(app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map(win => ({
          id: win.id,
          destroyed: win.isDestroyed(),
          visible: win.isDestroyed() ? false : win.isVisible(),
          title: win.isDestroyed() ? null : win.getTitle(),
          url: win.isDestroyed() ? null : win.webContents.getURL(),
        })),
      ), DIAGNOSTIC_TIMEOUT_MS, 'BrowserWindow inspection timed out')
    }
  } catch (windowsError) {
    diagnosticErrors.push(`windows: ${String(windowsError)}`)
  }
  try {
    if (page !== undefined && !page.isClosed?.() && typeof page.evaluate === 'function') {
      windowState.document = await withTimeout(page.evaluate(() => ({
        url: globalThis.location?.href ?? null,
        readyState: globalThis.document?.readyState ?? null,
        title: globalThis.document?.title ?? null,
        bodyText: (globalThis.document?.body?.innerText ?? '').slice(0, 4000),
        rootHtml: (globalThis.document?.getElementById('root')?.innerHTML ?? '').slice(0, 4000),
      })), DIAGNOSTIC_TIMEOUT_MS, 'document inspection timed out')
    }
  } catch (documentError) {
    diagnosticErrors.push(`document: ${String(documentError)}`)
  }
  try {
    await writeFile(join(directory, 'window-state.json'), `${JSON.stringify(windowState, null, 2)}\n`)
  } catch (writeError) {
    diagnosticErrors.push(`window-state.json: ${String(writeError)}`)
  }

  let hostLogDirectory
  try {
    if (app !== undefined && typeof app.evaluate === 'function') {
      hostLogDirectory = await withTimeout(
        app.evaluate(({ app: electronApp }) => electronApp.getPath('logs')),
        DIAGNOSTIC_TIMEOUT_MS,
        'electronApp.getPath(logs) timed out',
      )
    }
  } catch (logsPathError) {
    diagnosticErrors.push(`electronLogsPath: ${String(logsPathError)}`)
  }
  hostLogDirectory ??= join(home, 'electron', 'logs')
  try {
    for (const name of await readdir(hostLogDirectory).catch(() => [])) {
      const source = join(hostLogDirectory, name)
      try { await writeFile(join(directory, `host-${basename(name)}`), await readFile(source)) }
      catch (copyError) { if (copyError?.code !== 'EISDIR') diagnosticErrors.push(`hostLog(${name}): ${String(copyError)}`) }
    }
  } catch (logsError) {
    diagnosticErrors.push(`electronLogs: ${String(logsError)}`)
  }

  if (diagnosticErrors.length > 0) {
    console.error(`desktop acceptance: diagnostic warnings: ${diagnosticErrors.join('; ')}`)
  }
}
