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
    consoleMessages: async () => history.map(text => ({ text: () => text })),
    waitForURL: vi.fn(async () => {}),
    locator: vi.fn((selector: string) => selector === 'body'
      ? { innerText: async () => '你的画布 新建画布' }
      : selector === '[data-hua-startup-failure]'
        ? { waitFor: vi.fn(async () => { if (!startupFailure) await new Promise(() => {}) }) }
        : { first: () => ({ waitFor }) }),
    getByRole: vi.fn(() => ({ waitFor: vi.fn(async () => {}) })),
    screenshot: vi.fn(async () => {}),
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
    expect(page.screenshot).toHaveBeenCalledWith({ path: `${home}/acceptance.png` })
    expect(close).toHaveBeenCalledOnce()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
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
  expect(page.screenshot).toHaveBeenCalledWith({ path: join(root, 'startup-failure.png') })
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
