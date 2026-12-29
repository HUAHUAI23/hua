/** Packaged window boot audit, canvas home/editor verification, and diagnostics capture. */
import subprocess from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { captureBrandPages, smokeRenderer } from '../scripts/smoke-renderer.mjs'

const { _electron } = createRequire(new URL('../../../hua/e2e/package.json', import.meta.url))('playwright') as {
  _electron: { launch(options: { executablePath: string; env: NodeJS.ProcessEnv & { HUA_HOME: string } }): Promise<object> }
}

afterEach(() => { vi.restoreAllMocks() })

it.each(['Current version: 1.2.30', '当前版本：1.2.30'])('rejects a different General settings version (%s)', async (displayed) => {
  const app = { evaluate: async () => '1.2.3' }
  const button = { click: vi.fn(), waitFor: vi.fn(), first: () => button }
  const settings = {
    getByRole: () => button,
    getByText: () => ({ waitFor: vi.fn(), innerText: async () => displayed }),
  }
  const page = {
    evaluate: async () => 'Hua',
    screenshot: vi.fn(),
    waitForFunction: vi.fn(),
    locator: () => ({ waitFor: vi.fn(), count: async () => 0 }),
    getByRole: (role: string) => role === 'dialog' ? settings : button,
  }
  await expect(captureBrandPages(app, page, '.')).rejects.toThrow('expected installed version 1.2.3')
})

function windowFixture(
  history: string[],
  options: {
    duringBoot?: string
    startupFailure?: boolean
    bodyText?: string
    existingCanvas?: boolean
    loadError?: boolean
    createError?: boolean
    controlsError?: boolean
  } = {},
) {
  const {
    duringBoot,
    startupFailure = false,
    bodyText = 'Hua 你的画布 新建画布',
    existingCanvas = false,
    loadError = false,
    createError = false,
    controlsError = false,
  } = options
  const events = new EventEmitter()
  const waitFor = vi.fn(async () => {
    if (duringBoot) events.emit('console', { text: () => duringBoot })
  })
  const editorWaits = new Map([
    ['main [data-session-loading]', vi.fn(async () => {})],
    ['main header [data-layout-controls]', vi.fn(async () => {})],
    ['main aside [data-composer-input]', vi.fn(async () => {})],
  ])
  const newCanvasClick = vi.fn(async () => {})
  const headerClick = vi.fn(async () => {})
  function canvasButtons(header: boolean) {
    return {
      getByRole(role: string, { name }: { name: RegExp }) {
        if (role !== 'button' || !name.test('New canvas') || !name.test('新建画布')) throw new Error('Unexpected canvas button')
        return {
          waitFor: async () => {
            if (header && !existingCanvas) await new Promise(() => {})
          },
          click: header ? headerClick : newCanvasClick,
        }
      },
    }
  }
  const page = Object.assign(events, {
    url: vi.fn(() => 'dsh-app://app/'),
    isClosed: vi.fn(() => false),
    consoleMessages: async () => history.map(text => ({ text: () => text })),
    waitForURL: vi.fn(async () => {}),
    locator: vi.fn((selector: string, filter?: { hasText: RegExp }) => {
      const editorWait = editorWaits.get(selector)
      if (editorWait) return { waitFor: editorWait }
      if (selector === 'main > p') {
        return { waitFor: async () => {
          if (loadError || existingCanvas || !filter?.hasText.test('Create a canvas to begin.')) await new Promise(() => {})
        } }
      }
      if (selector === 'main > header') return canvasButtons(true)
      if (selector === 'main > ul') return canvasButtons(false)
      if (selector === 'body') return { innerText: async () => bodyText, waitFor: vi.fn() }
      if (selector === '[data-hua-startup-failure]') {
        return { waitFor: vi.fn(async () => { if (!startupFailure) await new Promise(() => {}) }) }
      }
      return { first: () => ({ waitFor }) }
    }),
    getByRole: vi.fn((role: string, roleOptions?: { name?: RegExp }) => {
      if (role === 'button' && roleOptions?.name?.test('New canvas')) {
        if (existingCanvas) throw new Error('strict mode violation: New canvas resolved to 2 elements')
        return { waitFor: vi.fn(async () => {}), click: newCanvasClick }
      }
      if (role === 'heading' && roleOptions?.name?.test('Untitled canvas 1')) {
        return {
          waitFor: vi.fn(async () => {
            if (createError) await new Promise(() => {})
          }),
          click: vi.fn(async () => {}),
        }
      }
      return { waitFor: vi.fn(async () => {}), click: vi.fn(async () => {}) }
    }),
    getByText: vi.fn((pattern: RegExp) => ({
      first: () => ({
        waitFor: vi.fn(async () => {
          if (pattern.test('Could not load canvases')) {
            if (!loadError) await new Promise(() => {})
            return
          }
          if (pattern.test('Could not create canvas')) {
            if (!createError) await new Promise(() => {})
            return
          }
          if (pattern.test('Add an image or text node to begin')) {
            if (createError) await new Promise(() => {})
            return
          }
        }),
      }),
    })),
    screenshot: vi.fn(async () => {}),
    waitForFunction: vi.fn(async () => { if (controlsError) throw new Error('page.waitForFunction: Timeout 15000ms exceeded') }),
    evaluate: vi.fn(async () => ({ url: 'dsh-app://app/', readyState: 'complete', title: 'Hua', bodyText, rootHtml: '' })),
  })
  const close = vi.fn(async () => {})
  const launch = vi.spyOn(_electron, 'launch').mockResolvedValue({ firstWindow: async () => page, close })
  return { launch, page, close, editorWaits, waitFor, newCanvasClick, headerClick }
}

interface WelcomeState { readonly welcomeClosed: boolean; readonly mainVisible: boolean }

function launchWithWelcome(page: object, welcomeWindow: object, close: () => Promise<void>, state: WelcomeState) {
  return vi.spyOn(_electron, 'launch').mockResolvedValue(Object.assign(new EventEmitter(), {
    firstWindow: async () => welcomeWindow,
    windows: () => (state.welcomeClosed ? [page] : [page, welcomeWindow]),
    evaluate: vi.fn(async (fn: (electron: {
      BrowserWindow: { getAllWindows(): unknown[] }
      app: { getPath(name: string): string }
    }) => unknown) => fn({
      BrowserWindow: {
        getAllWindows: () => [
          ...(state.welcomeClosed ? [] : [{
            id: 2,
            isDestroyed: () => false,
            isVisible: () => true,
            getTitle: () => 'Welcome',
            webContents: { isDestroyed: () => false, getURL: () => 'file:///app.asar/renderer/welcome.html' },
          }]),
          {
            id: 1,
            isDestroyed: () => false,
            isVisible: () => state.mainVisible,
            getTitle: () => 'Hua',
            webContents: { isDestroyed: () => false, getURL: () => 'dsh-app://app/' },
          },
        ],
      },
      // A missing log directory keeps failure diagnostics from copying unrelated files.
      app: { getPath: () => join(tmpdir(), 'hua-smoke-renderer-missing-logs') },
    })),
    close,
  }))
}

it('waits for canvas home, creates a canvas into the editor, and removes its temporary profile', async () => {
  const { launch, page, close, waitFor, newCanvasClick } = windowFixture(['unrelated warning'])
  vi.stubEnv('NODE_PATH', '/repository/node_modules/.pnpm/node_modules')
  onTestFinished(() => { vi.unstubAllEnvs() })
  await smokeRenderer('Hua.exe')
  const [options] = launch.mock.calls[0]!
  expect(options.executablePath).toBe('Hua.exe')
  expect(options.env.DSH_DESKTOP_HOST_STDERR).toBe('1')
  expect(options.env).not.toHaveProperty('NODE_PATH')
  expect(page.locator).toHaveBeenCalledWith('#root > :not([data-dsh-boot]):not([data-hua-startup-failure])')
  expect(page.getByRole).toHaveBeenCalledWith('heading', { name: /^(Your canvases|你的画布)$/u })
  expect(page.locator).toHaveBeenCalledWith('main > ul')
  expect(newCanvasClick).toHaveBeenCalledOnce()
  expect(page.getByRole).toHaveBeenCalledWith('heading', { name: /^(Untitled canvas|未命名画布)\s+\d+$/u })
  expect(waitFor).toHaveBeenCalledWith(expect.objectContaining({ state: 'attached' }))
  expect(close).toHaveBeenCalledOnce()
  expect(existsSync(options.env.HUA_HOME)).toBe(false)
})

it('clicks the header when an existing canvas leaves two New canvas buttons on the page', async () => {
  const { headerClick, newCanvasClick } = windowFixture([], {
    existingCanvas: true,
    bodyText: 'Hua 你的画布 新建画布 未命名画布 1 新建画布',
  })
  await smokeRenderer('Hua')
  expect(headerClick).toHaveBeenCalledOnce()
  expect(newCanvasClick).not.toHaveBeenCalled()
})

it('writes both home and editor screenshots plus diagnostics on a passing run', async () => {
  const { launch, page, close, editorWaits } = windowFixture(['client booted'])
  const home = mkdtempSync(join(tmpdir(), 'hua-installed-smoke-home-'))
  const diagnostics = join(home, 'diagnostics')
  onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
  await smokeRenderer('Hua', {
    home,
    screenshotPath: join(home, 'canvas-home.png'),
    editorScreenshotPath: join(home, 'canvas-editor.png'),
    diagnosticDirectory: diagnostics,
  })
  const [options] = launch.mock.calls[0]!
  expect(options.env.HUA_HOME).toBe(home)
  expect(page.screenshot).toHaveBeenNthCalledWith(1, expect.objectContaining({
    path: join(home, 'canvas-home.png'),
    animations: 'disabled',
  }))
  expect(page.screenshot).toHaveBeenNthCalledWith(2, expect.objectContaining({
    path: join(home, 'canvas-editor.png'),
    animations: 'disabled',
  }))
  for (const [selector, wait] of editorWaits) {
    expect(wait).toHaveBeenCalledWith({ state: selector.includes('loading') ? 'detached' : 'visible', timeout: 60_000 })
    expect(wait.mock.invocationCallOrder[0]).toBeLessThan(page.screenshot.mock.invocationCallOrder[1]!)
  }
  expect(page.waitForFunction).toHaveBeenCalledOnce()
  expect(page.waitForFunction.mock.invocationCallOrder[0]).toBeLessThan(page.screenshot.mock.invocationCallOrder[1]!)
  expect(readFileSync(join(diagnostics, 'renderer-console.log'), 'utf8')).toContain('client booted')
  expect(JSON.parse(readFileSync(join(diagnostics, 'window-state.json'), 'utf8'))).toMatchObject({
    status: 'passed',
    error: null,
  })
  expect(close).toHaveBeenCalledOnce()
})

it('rejects canvas home when the Host canvas list fails to load', async () => {
  const { close } = windowFixture([], { loadError: true })
  await expect(smokeRenderer('Hua')).rejects.toThrow('canvas home displayed load error')
  expect(close).toHaveBeenCalledOnce()
})

it.each(['DSH Local Build', 'DSH 本地构建', '登录 DeepSeek 账号', 'dSh'])('rejects upstream branding %s', async (copy) => {
  const { close } = windowFixture([], { bodyText: `${copy} Your canvases New canvas` })
  await expect(smokeRenderer('Hua')).rejects.toThrow('baseline DSH page appeared instead of Hua')
  expect(close).toHaveBeenCalledOnce()
})

it('rejects when clicking New canvas displays a creation failure', async () => {
  const { close } = windowFixture([], { createError: true })
  await expect(smokeRenderer('Hua')).rejects.toThrow('clicking New canvas displayed creation error')
  expect(close).toHaveBeenCalledOnce()
})

it('waits for a delayed welcome window to close before interacting with the main workspace', async () => {
  const { page, close } = windowFixture([])
  let canvasSelected = false
  let headingWaitResolves: (() => void) | undefined
  const canvasNavClick = vi.fn(async () => {
    canvasSelected = true
    headingWaitResolves?.()
  })
  page.getByRole.mockImplementation((role: string, options?: { name?: RegExp }) => {
    if (role === 'heading' && options?.name?.test('Your canvases')) {
      return {
        waitFor: vi.fn(async () => {
          if (!canvasSelected) await new Promise<void>((resolve) => { headingWaitResolves = resolve })
        }),
        click: vi.fn(async () => {}),
      }
    }
    if (role === 'button' && options?.name?.test('画布')) {
      return { waitFor: vi.fn(async () => {}), click: canvasNavClick }
    }
    return { waitFor: vi.fn(async () => {}), click: vi.fn(async () => {}) }
  })
  let welcomeClosed = false
  let mainVisible = false
  const welcomeSkipClick = vi.fn(async () => {
    welcomeClosed = true
    mainVisible = true
  })
  const welcomeWindow = {
    url: () => 'file:///Applications/Hua.app/Contents/Resources/app.asar/renderer/welcome.html',
    isClosed: () => welcomeClosed,
    waitForLoadState: vi.fn(async () => {}),
    waitForEvent: vi.fn(async () => {}),
    locator: vi.fn((selector: string) => {
      if (selector === '#api-key') return { isVisible: vi.fn(async () => true), click: vi.fn(async () => {}) }
      expect(selector).toBe('#skip-key')
      return { waitFor: vi.fn(async () => {}), click: welcomeSkipClick }
    }),
  }
  const state = { get welcomeClosed() { return welcomeClosed }, get mainVisible() { return mainVisible } }
  launchWithWelcome(page, welcomeWindow, close, state)

  await smokeRenderer('Hua')
  expect(welcomeWindow.locator).toHaveBeenCalledWith('#api-key')
  expect(welcomeSkipClick).toHaveBeenCalledOnce()
  expect(canvasNavClick).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})

it('revisits a welcome window that reported about:blank before welcome.html loaded', async () => {
  const { page, close } = windowFixture([])
  let welcomeClosed = false
  let mainVisible = false
  let loaded = false
  const skip = vi.fn(async () => {
    welcomeClosed = true
    mainVisible = true
  })
  const welcomeWindow = {
    url: vi.fn(() => {
      if (loaded) return 'file:///Applications/Hua.app/Contents/Resources/app.asar/renderer/welcome.html'
      loaded = true
      return 'about:blank'
    }),
    isClosed: () => welcomeClosed,
    waitForLoadState: vi.fn(async () => {}),
    waitForEvent: vi.fn(async () => {}),
    locator: vi.fn((selector: string) => selector === '#api-key'
      ? { isVisible: vi.fn(async () => false) }
      : { waitFor: vi.fn(async () => {}), click: skip }),
  }
  const state = { get welcomeClosed() { return welcomeClosed }, get mainVisible() { return mainVisible } }
  launchWithWelcome(page, welcomeWindow, close, state)

  await smokeRenderer('Hua')
  expect(welcomeWindow.url.mock.results[0]?.value).toBe('about:blank')
  expect(skip).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})

it('keeps diagnostics and skips workspace actions when the conversation remains loading', async () => {
  const { page, editorWaits, close } = windowFixture([], { bodyText: 'Loading canvases…' })
  editorWaits.get('main [data-session-loading]')!.mockRejectedValueOnce(new Error('session wait timed out'))
  const root = mkdtempSync(join(tmpdir(), 'hua-smoke-loading-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const action = vi.fn()
  const editorScreenshotPath = join(root, 'editor.png')
  await expect(smokeRenderer('Hua', {
    screenshotPath: join(root, 'home.png'), editorScreenshotPath, diagnosticDirectory: root, workspaceAction: action,
  })).rejects.toThrow('session wait timed out')
  expect(readFileSync(join(root, 'window-state.json'), 'utf8')).toContain('session wait timed out')
  expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({ path: editorScreenshotPath }))
  expect(action).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
})

it('rejects the canvas editor when the collapsed sidebar controls remain covered', async () => {
  const { page, close } = windowFixture([], { controlsError: true })
  const action = vi.fn(async () => {})
  await expect(smokeRenderer('Hua', { workspaceAction: action })).rejects.toThrow('did not fill the window')
  expect(page.waitForFunction).toHaveBeenCalledWith(expect.any(Function), '^(New session|新建会话)$', { timeout: 15_000 })
  expect(action).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
})

it('runs the workspace action after the canvas editor opens and fails the scenario when it rejects', async () => {
  const { page, close, newCanvasClick } = windowFixture([])
  const action = vi.fn(async (actionPage: unknown) => {
    expect(actionPage).toBe(page)
    expect(newCanvasClick).toHaveBeenCalledOnce()
  })
  await smokeRenderer('Hua', { workspaceAction: action })
  expect(action).toHaveBeenCalledOnce()

  const failing = vi.fn(async () => { throw new Error('connection key was not saved') })
  await expect(smokeRenderer('Hua', { workspaceAction: failing })).rejects.toThrow('connection key was not saved')
  expect(close).toHaveBeenCalledTimes(2)
})

it.each(['match', 'mismatch', 'locked', 'window', 'key change', 'ciphertext change', 'busy accepted', 'killed owner'] as const)(
  'reads only after exclusive ownership and preserves the desktop profile (%s)', async (scenario) => {
    const { page, close, launch } = windowFixture([])
    const home = mkdtempSync(join(tmpdir(), 'desktop-probe-'))
    onTestFinished(() => { rmSync(home, { recursive: true, force: true }) })
    vi.stubEnv('HUA_HOME', home)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const secret = 'disposable-connection-key'
    const digest = createHash('sha256').update(secret).digest('hex')
    const userData = join(home, 'electron')
    mkdirSync(userData)
    const storeKey = (key: string) => { writeFileSync(join(userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: key } })) }
    const busy = vi.spyOn(subprocess, 'spawnSync').mockImplementation(() => {
      expect(close).not.toHaveBeenCalled()
      return { pid: 1, status: scenario === 'busy accepted' ? 0 : 3, signal: null, output: [], stdout: '', stderr: '' }
    })
    const owner = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null })
    close.mockImplementation(async () => {
      storeKey('saved')
      owner.exitCode = scenario === 'killed owner' ? 1 : 0
      owner.emit('exit')
    })
    const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null })
    const stop = vi.fn(async () => {
      if (scenario === 'key change') storeKey('changed')
      if (scenario === 'ciphertext change') writeFileSync(join(home, 'credentials.enc'), 'replaced')
      child.exitCode = 0
      child.emit('exit')
    })
    const electron = {
      app: { whenReady: async () => {} },
      BrowserWindow: { getAllWindows: () => scenario === 'window' ? [{}] : [] },
      safeStorage: {
        isAsyncEncryptionAvailable: async () => true,
        decryptStringAsync: async (bytes: Buffer) => {
          expect(bytes.toString()).toBe('ciphertext')
          if (scenario === 'locked') throw new Error(secret)
          const key = scenario === 'mismatch' ? 'different-key' : secret
          return { result: JSON.stringify({ refs: { TEST: key }, records: {} }) }
        },
      },
    }
    launch.mockResolvedValueOnce({ firstWindow: async () => page, process: () => owner, close }).mockResolvedValueOnce({
      process: () => child,
      close: stop,
      evaluate: (read: (runtime: typeof electron, expected: string) => Promise<boolean>, expected: string) => {
        expect(close).toHaveBeenCalledOnce()
        expect(expected).toBe(digest)
        return read(electron, expected)
      },
    })
    const run = smokeRenderer('Hua', {
      home, savedKeyDigest: digest,
      workspaceAction: async () => { writeFileSync(join(home, 'credentials.enc'), 'ciphertext') },
    })
    if (scenario === 'busy accepted' || scenario === 'killed owner') {
      await expect(run).rejects.toThrow(scenario === 'busy accepted' ? 'did not refuse' : 'requires normal exit')
      expect(launch).toHaveBeenCalledOnce()
      expect(close).toHaveBeenCalledOnce()
      return
    }
    if (scenario === 'match') await run
    else if (scenario === 'key change') await expect(run).rejects.toThrow('changed Local State key')
    else if (scenario === 'ciphertext change') await expect(run).rejects.toThrow('changed credentials.enc')
    else if (scenario === 'locked') await expect(run).rejects.toThrow(/^credential probe could not read the encrypted document$/u)
    else if (scenario === 'window') await expect(run).rejects.toThrow('opened a window')
    else await expect(run).rejects.toThrow('did not find the saved key')
    const [desktop, probe] = launch.mock.calls.map(([options]) => options)
    expect(probe).toEqual({ ...desktop, env: { ...desktop!.env, HUA_WINDOWLESS_PROBE: '1' }, timeout: 60_000 })
    expect(JSON.stringify(probe)).not.toContain(secret)
    expect(stop).toHaveBeenCalledOnce()
    expect(busy).toHaveBeenCalledBefore(close)
    expect(JSON.stringify(busy.mock.calls)).not.toContain(secret)
    expect(close).toHaveBeenCalledBefore(stop)
  })

it('skips destroyed web contents during visibility checks, main window capture and failure diagnostics', async () => {
  const { page, close } = windowFixture(['boot info'], { loadError: true })
  const root = mkdtempSync(join(tmpdir(), 'hua-smoke-renderer-evidence-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  let showWelcomeFallback = false
  page.screenshot.mockImplementation(async () => {
    showWelcomeFallback = true
    throw new Error('page.screenshot: Timeout 10000ms exceeded')
  })
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const mainPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const welcomePng = Buffer.from([0x00, 0x01, 0x02, 0x03])
  const destroyedURL = vi.fn(() => { throw new TypeError('Object has been destroyed') })
  const electronApp = {
    firstWindow: async () => {
      stdout.emit('data', 'host-stdout-line\n')
      stderr.emit('data', 'host-stderr-line\n')
      return page
    },
    process: () => ({ stdout, stderr, kill: vi.fn() }),
    evaluate: vi.fn(async (fn: (electron: {
      BrowserWindow: { getAllWindows(): unknown[] }
      app: { getPath(name: string): string }
    }) => unknown) => fn({
      BrowserWindow: {
        getAllWindows: () => [{
          id: 3,
          isDestroyed: () => false,
          isVisible: () => true,
          getTitle: () => 'Closing',
          webContents: { isDestroyed: () => true, getURL: destroyedURL },
        }, {
          id: 2,
          isDestroyed: () => false,
          isVisible: () => showWelcomeFallback,
          getTitle: () => 'Welcome',
          webContents: {
            isDestroyed: () => false,
            getURL: () => 'file:///app.asar/renderer/welcome.html',
            capturePage: async () => ({ toPNG: () => welcomePng }),
          },
        }, {
          id: 1,
          isDestroyed: () => false,
          isVisible: () => true,
          getTitle: () => 'Hua',
          webContents: {
            isDestroyed: () => false,
            getURL: () => 'dsh-app://app/',
            capturePage: async () => ({ toPNG: () => mainPng }),
          },
        }],
      },
      app: { getPath: () => join(root, 'missing-logs') },
    })),
    close,
  }
  vi.spyOn(_electron, 'launch').mockResolvedValue(electronApp)

  const screenshotPath = join(root, 'canvas-home.png')
  await expect(smokeRenderer('Hua.exe', { screenshotPath, diagnosticDirectory: root }))
    .rejects.toThrow('canvas home displayed load error')
  expect(readFileSync(screenshotPath)).toEqual(mainPng)
  expect(readFileSync(join(root, 'host-process.log'), 'utf8')).toContain('host-stdout-line')
  expect(readFileSync(join(root, 'host-process.log'), 'utf8')).toContain('host-stderr-line')
  expect(readFileSync(join(root, 'renderer-console.log'), 'utf8')).toContain('boot info')
  const state = JSON.parse(readFileSync(join(root, 'window-state.json'), 'utf8')) as {
    status: string
    mainPageUrl: string
    screenshot: string
    windows: { id: number; url: string | null }[]
  }
  expect(state.status).toBe('failed')
  expect(state.mainPageUrl).toBe('dsh-app://app/')
  expect(state.screenshot).toBe('electron-capturePage')
  expect(state.windows).toContainEqual(expect.objectContaining({ id: 3, url: null }))
  expect(state.windows).toContainEqual(expect.objectContaining({ id: 1, url: 'dsh-app://app/' }))
  expect(destroyedURL).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
})

it('rejects the canvas check and captures the dedicated startup failure page', async () => {
  const { page, close } = windowFixture([], { startupFailure: true })
  const root = mkdtempSync(join(tmpdir(), 'hua-smoke-renderer-failure-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  await expect(smokeRenderer('Hua', {
    screenshotPath: join(root, 'startup-failure.png'),
    diagnosticDirectory: root,
  }))
    .rejects.toMatchObject({ code: 'HUA_PROFILE_STARTUP_PAGE' })
  expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({
    path: join(root, 'startup-failure.png'),
    animations: 'disabled',
  }))
  expect(readFileSync(join(root, 'host-process.log'), 'utf8')).toContain('no Host process output')
  expect(readFileSync(join(root, 'renderer-console.log'), 'utf8')).toContain('no renderer console output')
  expect(close).toHaveBeenCalledOnce()
})

it('reports activation failures buffered at mount before console events arrive', async () => {
  const history: string[] = []
  const { waitFor } = windowFixture(history)
  const report = '1 entry did not activate\n@hua/late: failed'
  waitFor.mockImplementationOnce(async () => { history.push(report) })
  await expect(smokeRenderer('Hua')).rejects.toThrow(report)
})

it.each([
  { timing: 'before firstWindow', report: '1 entry did not activate\n@hua/example: failed' },
  { timing: 'during boot', report: '2 entries did not activate\n@hua/a: failed\n@hua/b: pending' },
])('reports plugin names for activation failures $timing', async ({ timing, report }) => {
  const { page, close } = timing === 'during boot'
    ? windowFixture([], { duringBoot: report })
    : windowFixture([report])
  await expect(smokeRenderer('Hua')).rejects.toThrow(report)
  expect(page.listenerCount('console')).toBe(0)
  expect(close).toHaveBeenCalledOnce()
})
