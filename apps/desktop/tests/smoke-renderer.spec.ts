/** Packaged window boot audit, including reports emitted before firstWindow resolves. */
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { smokeRenderer } from '../scripts/smoke-renderer.mjs'

const { _electron } = createRequire(new URL('../../../hua/e2e/package.json', import.meta.url))('playwright') as {
  _electron: { launch(options: { executablePath: string; env: NodeJS.ProcessEnv & { HUA_HOME: string } }): Promise<object> }
}

afterEach(() => { vi.restoreAllMocks() })

function windowFixture(history: string[], duringBoot?: string, startupFailure = false) {
  const events = new EventEmitter()
  const waitFor = vi.fn(async () => {
    if (duringBoot) events.emit('console', { text: () => duringBoot })
  })
  const page = Object.assign(events, {
    url: vi.fn(() => 'dsh-app://app/'),
    isClosed: vi.fn(() => false),
    consoleMessages: async () => history.map(text => ({ text: () => text })),
    waitForURL: vi.fn(async () => {}),
    locator: vi.fn((selector: string) => selector === 'body'
      ? { innerText: async () => '你的画布 新建画布' }
      : selector === '[data-hua-startup-failure]'
        ? { waitFor: vi.fn(async () => { if (!startupFailure) await new Promise(() => {}) }) }
        : { first: () => ({ waitFor }) }),
    getByRole: vi.fn((_role: string, _options?: { name?: RegExp }) => ({ waitFor: vi.fn(async () => {}), click: vi.fn(async () => {}) })),
    screenshot: vi.fn(async () => {}),
    evaluate: vi.fn(async () => ({ url: 'dsh-app://app/', readyState: 'complete', title: 'Hua', bodyText: '', rootHtml: '' })),
  })
  const close = vi.fn(async () => {})
  const launch = vi.spyOn(_electron, 'launch').mockResolvedValue({ firstWindow: async () => page, close })
  return { launch, page, close, waitFor }
}

it('waits for the packaged workspace to replace the boot page and removes its profile', async () => {
  const { launch, page, close, waitFor } = windowFixture(['unrelated warning'])
  await smokeRenderer('Hua.exe')
  const [options] = launch.mock.calls[0]!
  expect(options.executablePath).toBe('Hua.exe')
  expect(options.env.DSH_DESKTOP_HOST_STDERR).toBe('1')
  expect(page.locator).toHaveBeenCalledWith('#root > :not([data-dsh-boot]):not([data-hua-startup-failure])')
  expect(page.getByRole).toHaveBeenCalledWith('heading', { name: /^(Your canvases|你的画布)$/u })
  expect(page.getByRole).toHaveBeenCalledWith('button', { name: /^(New canvas|新建画布)$/u })
  expect(waitFor).toHaveBeenCalledWith(expect.objectContaining({ state: 'attached' }))
  expect(close).toHaveBeenCalledOnce()
  expect(existsSync(options.env.HUA_HOME)).toBe(false)
})

it('keeps caller-owned HOME and writes a screenshot after Hua reaches its canvas home', async () => {
  const { launch, page, close } = windowFixture([])
  const home = `/tmp/hua-installed-smoke-home-${String(process.pid)}`
  try {
    mkdirSync(home, { recursive: true })
    await smokeRenderer('Hua', { home, screenshotPath: `${home}/acceptance.png` })
    const [options] = launch.mock.calls[0]!
    expect(options.env.HUA_HOME).toBe(home)
    expect(existsSync(home)).toBe(true)
    expect(page.screenshot).toHaveBeenCalledWith(expect.objectContaining({
      path: `${home}/acceptance.png`,
      animations: 'disabled',
    }))
    expect(close).toHaveBeenCalledOnce()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('dismisses the native welcome window and opens the Canvas panel from the sidebar', async () => {
  const { page, close } = windowFixture([])
  let canvasSelected = false
  let headingWaitResolves: (() => void) | undefined
  const canvasNavClick = vi.fn(async () => {
    canvasSelected = true
    headingWaitResolves?.()
  })
  page.getByRole.mockImplementation((role: string, options?: { name?: RegExp }) => {
    if (role === 'heading') {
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
  const welcomeSkipClick = vi.fn(async () => {})
  const welcomeWindow = {
    url: () => 'file:///Applications/Hua.app/Contents/Resources/app.asar/renderer/welcome.html',
    isClosed: () => false,
    waitForLoadState: vi.fn(async () => {}),
    waitForEvent: vi.fn(async () => {}),
    locator: vi.fn((selector: string) => {
      expect(selector).toBe('#skip-key')
      return { waitFor: vi.fn(async () => {}), click: welcomeSkipClick }
    }),
  }
  const appEvents = new EventEmitter()
  vi.spyOn(_electron, 'launch').mockResolvedValue(Object.assign(appEvents, {
    firstWindow: async () => page,
    windows: () => [page, welcomeWindow],
    close,
  }))

  await smokeRenderer('Hua')
  expect(welcomeSkipClick).toHaveBeenCalledOnce()
  expect(canvasNavClick).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})

it('falls back to Electron capturePage and still writes logs and window URL on failure', async () => {
  const { page, close } = windowFixture(['boot info'])
  const root = mkdtempSync(join(tmpdir(), 'hua-smoke-renderer-evidence-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  page.getByRole.mockImplementation(() => ({
    waitFor: vi.fn(async () => { throw new Error('locator.waitFor: Timeout 60000ms exceeded') }),
    click: vi.fn(async () => {}),
  }))
  page.screenshot.mockRejectedValue(new Error('page.screenshot: Timeout 10000ms exceeded'))
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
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
          id: 1,
          isDestroyed: () => false,
          isVisible: () => true,
          getTitle: () => 'Hua',
          webContents: {
            getURL: () => 'dsh-app://app/',
            capturePage: async () => ({ toPNG: () => fakePng }),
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
    .rejects.toThrow('Timeout 60000ms exceeded')
  expect(readFileSync(screenshotPath)).toEqual(fakePng)
  expect(readFileSync(join(root, 'host-process.log'), 'utf8')).toContain('host-stdout-line')
  expect(readFileSync(join(root, 'host-process.log'), 'utf8')).toContain('host-stderr-line')
  expect(readFileSync(join(root, 'renderer-console.log'), 'utf8')).toContain('boot info')
  const state = JSON.parse(readFileSync(join(root, 'window-state.json'), 'utf8')) as {
    mainPageUrl: string
    screenshot: string
    windows: { url: string }[]
  }
  expect(state.mainPageUrl).toBe('dsh-app://app/')
  expect(state.screenshot).toBe('electron-capturePage')
  expect(state.windows[0]?.url).toBe('dsh-app://app/')
  expect(close).toHaveBeenCalledOnce()
})

it('rejects the canvas check and captures the dedicated startup failure page', async () => {
  const { launch, page, close } = windowFixture([], undefined, true)
  const root = mkdtempSync(join(tmpdir(), 'hua-smoke-renderer-failure-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  await expect(smokeRenderer('Hua', {
    screenshotPath: join(root, 'startup-failure.png'), diagnosticDirectory: root, hideHuaBundlePreload: join(root, 'hide-hua-bundle.cjs'),
  }))
    .rejects.toMatchObject({ code: 'HUA_PROFILE_STARTUP_PAGE' })
  const [options] = launch.mock.calls[0]!
  expect(options.env.NODE_OPTIONS).toContain('--require=')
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
  const { page, close } = timing === 'during boot' ? windowFixture([], report) : windowFixture([report])
  await expect(smokeRenderer('Hua')).rejects.toThrow(report)
  expect(page.listenerCount('console')).toBe(0)
  expect(close).toHaveBeenCalledOnce()
})
