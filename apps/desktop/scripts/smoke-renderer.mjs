/** Check client activation, canvas home loading, and canvas creation in the installed Electron application. */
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
const WORKSPACE_VISIBLE_TIMEOUT_MS = 60_000
const BASELINE_DSH_PATTERN = /deepseek|\bDSH\b|深度求索/iu
const CANVAS_LOAD_ERROR_PATTERN = /Could not load canvases|无法加载画布/iu
const CANVAS_CREATE_ERROR_PATTERN = /Could not create canvas|无法新建画布/iu
const CANVAS_EMPTY_PATTERN = /^(Create a canvas to begin\.|新建画布以开始创作。)/u
const CANVAS_EDITOR_HEADING_PATTERN = /^(Untitled canvas|未命名画布)\s+\d+$/u
const CANVAS_SURFACE_READY_PATTERN = /Add an image or text node to begin|添加生图或文本节点以开始创作/u
const EDITOR_RAIL_TIMEOUT_MS = 15_000
const GLOBAL_PANELS_LABEL = '^(Global panels|全局面板)$'
const SETTINGS_LABEL = '^(Settings|设置)$'

/**
 * Wait until the canvas editor's navigation rail has settled after the sidebar collapse: the frame marks a visible
 * rail, and Settings plus every global panel entry are fully opaque, have no running animation on themselves or an
 * ancestor, and are the topmost element under their own centres. A capture during the collapse fade shows an empty
 * column, because screenshots finish CSS transitions at their end state.
 * @param {any} page Playwright page of the main workspace.
 */
async function waitForEditorRail(page) {
  try {
    await page.waitForFunction(({ panelsLabel, settingsLabel }) => {
      const frame = document.querySelector('[data-sidebar-rail]')
      if (frame === null) return false
      const labelled = (selector, pattern) => [...frame.querySelectorAll(selector)]
        .filter(element => new RegExp(pattern, 'u').test(element.getAttribute('aria-label') ?? ''))
      const [panels] = labelled('nav', panelsLabel)
      const settings = labelled('button', settingsLabel)
      if (panels === undefined || settings.length === 0) return false
      const entries = [...panels.querySelectorAll('button'), ...settings]
      return entries.every((entry) => {
        const box = entry.getBoundingClientRect()
        if (box.width === 0 || box.height === 0 || box.right > window.innerWidth || box.bottom > window.innerHeight) return false
        if (!entry.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) return false
        for (let element = entry; element !== null; element = element.parentElement) {
          const style = getComputedStyle(element)
          if (style.opacity !== '1' || style.visibility !== 'visible') return false
          if (element.getAnimations().some(animation => animation.playState === 'running')) return false
        }
        return true
      })
    }, { panelsLabel: GLOBAL_PANELS_LABEL, settingsLabel: SETTINGS_LABEL }, { timeout: EDITOR_RAIL_TIMEOUT_MS })
  } catch (error) {
    throw new Error('desktop runtime: the canvas editor navigation rail did not settle with visible, uncovered Settings and panel entries', { cause: error })
  }
}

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
      const windows = BrowserWindow.getAllWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())
      const isAppWindow = win => win.webContents.getURL().startsWith('dsh-app://app/')
      const isWelcomeWindow = win => /welcome\.html(?:[?#]|$)/u.test(win.webContents.getURL())
      const target = windows.find(win => win.isVisible() && isAppWindow(win))
        ?? windows.find(isAppWindow)
        ?? windows.find(win => win.isVisible() && !isWelcomeWindow(win))
        ?? windows[0]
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
 * Leave the native BYOK welcome window whenever a fresh HOME has no stored keychain credential.
 * @param {any} app Playwright ElectronApplication handle.
 * @param {any} mainPage Main workspace page to keep untouched.
 * @returns {{ scan: () => void, settle: () => Promise<void>, actions: () => string[], dispose: () => void }} Controls for scanning,
 * awaiting, reporting completed welcome actions, and detaching.
 */
function watchWelcomeWindow(app, mainPage) {
  const attempted = new WeakSet()
  const pending = new Set()
  const failures = []
  const actions = []
  const inspectWindow = win => {
    if (win === undefined || win === mainPage || attempted.has(win) || win.isClosed?.()) return
    // A new BrowserWindow reports about:blank until loadFile commits welcome.html; later scans revisit it.
    const url = typeof win.url === 'function' ? win.url() : ''
    if (!/welcome\.html(?:[?#]|$)/u.test(url)) return
    attempted.add(win)
    const task = (async () => {
      try {
        if (typeof win.waitForLoadState === 'function') {
          await win.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => undefined)
        }
        const skipButton = win.locator('#skip-key')
        const apiKeyButton = win.locator('#api-key')
        if (typeof apiKeyButton.isVisible === 'function' && await apiKeyButton.isVisible()) {
          await apiKeyButton.click({ timeout: 15_000 })
        }
        await skipButton.waitFor({ state: 'visible', timeout: 30_000 })
        const closed = typeof win.waitForEvent === 'function'
          ? win.waitForEvent('close', { timeout: 15_000 }).catch(() => undefined)
          : Promise.resolve()
        await skipButton.click({ timeout: 15_000 })
        await closed
        actions.push('skipped')
      } catch (welcomeError) {
        if (win.isClosed?.()) return
        throw new Error(`desktop acceptance: could not enter workspace from welcome window: ${String(welcomeError)}`, { cause: welcomeError })
      }
    })().catch((error) => { failures.push(error) }).finally(() => { pending.delete(task) })
    pending.add(task)
  }
  const scan = () => {
    if (typeof app.windows !== 'function') return
    for (const win of app.windows()) inspectWindow(win)
  }
  if (typeof app.on === 'function') app.on('window', inspectWindow)
  scan()
  return {
    scan,
    async settle() {
      scan()
      if (pending.size !== 0) await withTimeout(Promise.all([...pending]), 90_000, 'welcome window handling timed out')
      if (failures.length !== 0) throw failures[0]
    },
    actions: () => [...actions],
    dispose() {
      if (typeof app.off === 'function') app.off('window', inspectWindow)
    },
  }
}

/** Find the workspace page when Electron creates the welcome window first. */
async function findWorkspacePage(app, firstPage) {
  if (typeof app.windows !== 'function') return firstPage
  const deadline = Date.now() + WORKSPACE_VISIBLE_TIMEOUT_MS
  while (Date.now() < deadline) {
    const page = app.windows().find(candidate => {
      return typeof candidate.url === 'function' && candidate.url().startsWith('dsh-app://app/')
    })
    if (page) return page
    await new Promise(resolve => { setTimeout(resolve, 200) })
  }
  throw new Error('desktop runtime: workspace page did not open')
}

/**
 * Wait until the main workspace window is visible and any native welcome window has closed.
 * @param {any} app Playwright ElectronApplication handle.
 * @param {{ scan: () => void, settle: () => Promise<void>, actions: () => string[] }} welcomeWatcher Active welcome window watcher.
 * @returns {Promise<void>} Resolves once the workspace window is visible.
 */
async function waitForWorkspaceVisible(app, welcomeWatcher) {
  await welcomeWatcher.settle()
  if (typeof app.evaluate !== 'function') return
  const deadline = Date.now() + WORKSPACE_VISIBLE_TIMEOUT_MS
  while (Date.now() < deadline) {
    welcomeWatcher.scan()
    await welcomeWatcher.settle()
    const state = await withTimeout(app.evaluate(({ BrowserWindow }) => {
      // A closing welcome window can outlive its WebContents.
      const windows = BrowserWindow.getAllWindows().filter(win => !win.isDestroyed() && !win.webContents.isDestroyed())
      const welcomeOpen = windows.some(win => win.isVisible() && /welcome\.html(?:[?#]|$)/u.test(win.webContents.getURL()))
      const mainVisible = windows.some(win => win.webContents.getURL().startsWith('dsh-app://app/') && win.isVisible())
      return { welcomeOpen, mainVisible }
    }), DIAGNOSTIC_TIMEOUT_MS, 'BrowserWindow visibility check timed out')
    if (state.mainVisible && !state.welcomeOpen) return
    await new Promise(resolve => { setTimeout(resolve, 200) })
  }
  const actions = welcomeWatcher.actions()
  throw new Error(`desktop runtime: main workspace window did not become visible after welcome handling (welcome actions: ${actions.length === 0 ? 'none' : actions.join(', ')})`)
}

/**
 * Assert that rendered workspace text contains no baseline DSH fallback or canvas error banner.
 * @param {string} text Rendered body text.
 * @param {string} stage Acceptance stage label.
 */
function assertNoCanvasOrBrandErrors(text, stage) {
  if (CANVAS_LOAD_ERROR_PATTERN.test(text)) {
    throw new Error(`desktop runtime: canvas home failed to load canvases during ${stage}`)
  }
  if (CANVAS_CREATE_ERROR_PATTERN.test(text)) {
    throw new Error(`desktop runtime: canvas creation failed during ${stage}`)
  }
  if (BASELINE_DSH_PATTERN.test(text)) {
    throw new Error(`desktop runtime: baseline DSH page appeared instead of Hua during ${stage}`)
  }
}

/**
 * Check the installed product's visible sidebar, Plugins page and Settings dialog and return to Canvas.
 * @param {any} app Playwright Electron application.
 * @param {any} page Workspace page with the expanded sidebar.
 * @param {string} directory Screenshot destination.
 */
export async function captureBrandPages(app, page, directory) {
  const timeout = 15_000
  const capture = async stage => {
    const text = await page.evaluate(() => [
      document.title, document.body.innerText,
      ...Array.from(document.querySelectorAll('[aria-label],[title],[alt],[placeholder]'), element =>
        ['aria-label', 'title', 'alt', 'placeholder'].map(key => element.getAttribute(key)).join(' ')),
    ].join('\n'))
    await captureScreenshot({ app, page, path: join(directory, stage + '.png') })
    assertNoCanvasOrBrandErrors(text, stage)
  }
  const version = await app.evaluate(({ app }) => app.getVersion())
  await page.waitForFunction(() => {
    const image = document.querySelector('img[src="./favicon.svg"]')
    return image instanceof HTMLImageElement && image.naturalWidth > 0 && image.getBoundingClientRect().width > 0
  }, undefined, { timeout })
  await capture('sidebar')
  await page.getByRole('button', { name: /^(Plugins|插件)$/u }).first().click({ timeout })
  await page.locator('[data-plugin-panel][aria-busy="false"] [data-plugin-group="basic"]').waitFor({ state: 'visible', timeout })
  await capture('plugins')
  if (await page.locator('[data-plugin-group="extensions"]').count()) {
    throw new Error('desktop acceptance: unexpected optional plugin offers in the Hua profile')
  }
  await page.getByRole('button', { name: new RegExp(SETTINGS_LABEL, 'u') }).first().click({ timeout })
  const settings = page.getByRole('dialog', { name: new RegExp(SETTINGS_LABEL, 'u') })
  await settings.getByRole('button', { name: /^(Assistant models|助手模型)$/u }).waitFor({ state: 'visible', timeout })
  await settings.getByRole('button', { name: /^(Generation models|生成模型)$/u }).waitFor({ state: 'visible', timeout })
  if (process.platform === 'darwin' || process.platform === 'win32') {
    await settings.getByRole('button', { name: /^(Computer use|电脑操作)$/u }).waitFor({ state: 'visible', timeout })
  }
  await settings.getByRole('button', { name: /^(General|通用设置)$/u }).click({ timeout })
  const current = settings.getByText(/^(Current version: |当前版本：)/u)
  await current.waitFor({ state: 'visible', timeout })
  const displayed = await current.innerText()
  if (displayed !== `Current version: ${version}` && displayed !== `当前版本：${version}`) {
    throw new Error(`desktop acceptance: General settings show "${displayed}", expected installed version ${version}`)
  }
  await capture('settings')
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden', timeout })
  await page.getByRole('button', { name: /^(Canvas|画布)$/u }).first().click({ timeout })
}

/**
 * @param {string} executablePath Installed Electron executable.
 * @param {{ home?: string, developmentApp?: string, imageReplayEnv?: Record<string, string>, screenshotPath?: string, editorScreenshotPath?: string, brandScreenshotDirectory?: string, diagnosticDirectory?: string, timeoutMs?: number, workspaceAction?: (page: any) => Promise<void> }} [options] Isolated application data, screenshot destinations, diagnostics directory, and an action run in the workspace after the canvas editor opens.
 * @returns {Promise<{ hostOutput: string }>} Main and Host output after canvas home loads, a new canvas opens in the editor with visible canvas controls, conversation input and settled navigation rail showing Settings, `workspaceAction` completes, and all client plugins activate; rejects if startup failure replaces it.
 */
export async function smokeRenderer(executablePath, options = {}) {
  const ownedHome = options.home === undefined
  const home = options.home ?? await mkdtemp(join(tmpdir(), 'desktop-renderer-smoke-'))
  const scenarioTimeoutMs = options.timeoutMs ?? DEFAULT_SCENARIO_TIMEOUT_MS
  let app
  let page
  let hostOutput = ''
  let screenshotCaptured = false
  let editorScreenshotCaptured = false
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
    delete env.HUA_IMAGE_NODE
    // pnpm exec points NODE_PATH at the repository's packages, which would let the installed Host resolve
    // profile bundles from outside the application (Windows keeps the caller's environment for the Host).
    // Installed applications must find their own FFmpeg and cloud settings without configuration from the caller.
    for (const name of Object.keys(env)) if (name.toUpperCase() === 'NODE_PATH' || /^HUA_(?:FF|CLOUD_|ACCOUNT_|AI_GATEWAY_|ENTITLEMENT_|CATALOG_)/iu.test(name)) delete env[name]
    const userData = join(home, 'electron')
    app = await withTimeout(_electron.launch({
      executablePath,
      args: ['--disable-gpu', '--disable-background-networking', '--user-data-dir=' + userData,
        ...(options.developmentApp === undefined ? [] : [options.developmentApp])],
      cwd: options.developmentApp,
      env: {
        ...env,
        ...options.imageReplayEnv,
        NODE_OPTIONS: '',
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
    let scenarioError
    try {
      await withTimeout((async () => {
        page = await findWorkspacePage(app, await app.firstWindow({ timeout: 60_000 }))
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
                if (BASELINE_DSH_PATTERN.test(text)) {
                  throw new Error('desktop runtime: baseline DSH page appeared after a Hua startup failure')
                }
                throw Object.assign(new Error('desktop runtime: Hua startup failure page replaced the canvas home'), {
                  code: 'HUA_PROFILE_STARTUP_PAGE',
                })
              }
              await waitForWorkspaceVisible(app, welcomeWatcher)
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
              await page.getByRole('button', { name: /^(Writing|文字创作)$/u }).waitFor({ state: 'visible', timeout: 60_000 })
              const createName = /^(New canvas|新建画布)$/u
              const headerButton = page.locator('main > header').getByRole('button', { name: createName })
              const visible = { state: 'visible', timeout: 60_000 }
              // The list tile exists even while loading. Only a populated gallery has a header button.
              const homeStatus = await Promise.race([
                headerButton.waitFor(visible).then(() => 'populated'),
                page.locator('main > p', { hasText: CANVAS_EMPTY_PATTERN }).waitFor(visible).then(() => 'empty'),
                page.getByText(CANVAS_LOAD_ERROR_PATTERN).first().waitFor(visible).then(() => 'load-error'),
              ])
              if (homeStatus === 'load-error') {
                throw new Error('desktop runtime: canvas home displayed load error (Host canvas service unavailable)')
              }
              const newCanvasButton = homeStatus === 'empty'
                ? page.locator('main > ul').getByRole('button', { name: createName })
                : headerButton
              await newCanvasButton.waitFor(visible)
              const homeText = await page.locator('body').innerText()
              assertNoCanvasOrBrandErrors(homeText, 'canvas home')
              if (options.screenshotPath !== undefined) {
                await captureScreenshot({ app, page, path: options.screenshotPath })
                screenshotCaptured = true
              }

              if (options.brandScreenshotDirectory !== undefined) {
                await captureBrandPages(app, page, options.brandScreenshotDirectory)
              }
              const creationStart = Date.now()
              await newCanvasButton.click({ timeout: 15_000 })
              const editorHeading = page.getByRole('heading', { name: CANVAS_EDITOR_HEADING_PATTERN })
              const editorReady = (async () => {
                await editorHeading.waitFor({ state: 'visible', timeout: 60_000 })
                if (typeof page.getByText === 'function') {
                  await page.getByText(CANVAS_SURFACE_READY_PATTERN).first()
                    .waitFor({ state: 'visible', timeout: 60_000 })
                }
                return 'editor'
              })()
              if (typeof page.getByText === 'function') {
                const createError = page.getByText(CANVAS_CREATE_ERROR_PATTERN).first()
                  .waitFor({ state: 'visible', timeout: 60_000 }).then(() => 'create-error')
                void editorReady.catch(() => {})
                void createError.catch(() => {})
                const editorOutcome = await Promise.race([editorReady, createError])
                if (editorOutcome === 'create-error') {
                  throw new Error('desktop runtime: clicking New canvas displayed creation error on Host')
                }
              } else {
                await editorReady
              }
              // The surface can render before the Host creates and binds the conversation.
              recordRenderer(`[canvas] surface visible after ${Date.now() - creationStart}ms`)
              await Promise.all([
                page.locator('main [data-session-loading]').waitFor({ state: 'detached', timeout: WORKSPACE_VISIBLE_TIMEOUT_MS }),
                page.locator('main header [data-layout-controls]').waitFor(visible),
                page.locator('main aside [data-composer-input]').waitFor(visible),
              ])
              recordRenderer(`[canvas] conversation and controls visible after ${Date.now() - creationStart}ms`)
              const editorText = await page.locator('body').innerText()
              assertNoCanvasOrBrandErrors(editorText, 'canvas editor')
              await waitForEditorRail(page)
              if (options.editorScreenshotPath !== undefined) {
                await captureScreenshot({ app, page, path: options.editorScreenshotPath })
                editorScreenshotCaptured = true
              }
              if (options.workspaceAction !== undefined) await options.workspaceAction(page)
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
      scenarioError = error
      throw error
    } finally {
      if (scenarioError !== undefined || options.diagnosticDirectory !== undefined) {
        await saveDiagnosticEvidence({
          app, page, home, error: scenarioError,
          screenshotPath: screenshotCaptured ? options.editorScreenshotPath : options.screenshotPath,
          diagnosticDirectory: options.diagnosticDirectory, hostOutput, rendererOutput,
          recordRenderer,
          screenshotCaptured: scenarioError === undefined || (screenshotCaptured && (options.editorScreenshotPath === undefined || editorScreenshotCaptured)),
        })
      }
      await closeElectronApp(app)
    }
    return { hostOutput }
  } finally {
    if (app === undefined) {
      await saveDiagnosticEvidence({
        app, page, home, error: new Error('Electron failed to launch'), screenshotPath: options.screenshotPath,
        diagnosticDirectory: options.diagnosticDirectory, hostOutput, rendererOutput,
        recordRenderer, screenshotCaptured,
      })
    }
    if (ownedHome) await rm(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

async function saveDiagnosticEvidence({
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
    status: error === undefined ? 'passed' : 'failed',
    error: error === undefined ? null : (error instanceof Error ? (error.stack ?? error.message) : String(error)),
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
          url: win.isDestroyed() || win.webContents.isDestroyed() ? null : win.webContents.getURL(),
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
