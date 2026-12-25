// @vitest-environment node
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it } from 'vitest'

interface BrowserPage {
  on?(event: 'pageerror' | 'console', listener: (arg: unknown) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>
  click(selector: string): Promise<void>
  screenshot(options: { path: string; fullPage?: boolean }): Promise<Buffer>
  close?(): Promise<void>
}

interface BrowserInstance {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<BrowserPage>
  close(): Promise<void>
}

interface ChromiumLauncher {
  executablePath(): string
  launch(options?: { headless?: boolean }): Promise<BrowserInstance>
}

function loadChromium(): ChromiumLauncher | null {
  const repoRoot = process.cwd()
  const candidates = [
    resolve(repoRoot, 'hua/benchmarks/canvas-render/package.json'),
    resolve(repoRoot, 'hua/e2e/package.json'),
    resolve(repoRoot, 'apps/web/package.json'),
    resolve(repoRoot, 'package.json'),
  ]
  for (const anchor of candidates) {
    if (!existsSync(anchor)) continue
    const req = createRequire(anchor)
    for (const pkg of ['playwright-core', 'playwright']) {
      try {
        const mod = req(pkg) as { chromium?: ChromiumLauncher }
        if (mod.chromium && existsSync(mod.chromium.executablePath())) {
          return mod.chromium
        }
      } catch (_error) {
        // Try the next workspace resolver when playwright is not installed at this anchor.
      }
    }
  }
  return null
}

const VIRTUAL_ENTRY_ID = '/@hua-ui-tasks-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-ui-tasks-fixture.tsx'

function fixturePlugin(repoRoot: string): Plugin {
  const taskBarPath = resolve(repoRoot, 'hua/packages/client/ui-tasks/src/client/TaskBar.tsx')
  const localesPath = resolve(repoRoot, 'hua/packages/client/ui-tasks/src/client/locales.ts')
  const themeCssPath = resolve(repoRoot, 'packages/client/ui-theme/src/styles/design-platform.css')
  const baseCssPath = resolve(repoRoot, 'packages/client/ui-theme/src/styles/base.css')
  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import ${JSON.stringify(themeCssPath)}
import ${JSON.stringify(baseCssPath)}
import { TaskBar } from ${JSON.stringify(taskBarPath)}
import { zh } from ${JSON.stringify(localesPath)}

const params = new URLSearchParams(window.location.search)
const mode = params.get('mode') ?? 'queue'
const theme = params.get('theme') ?? 'light'
if (theme === 'dark') {
  document.body.setAttribute('data-ds-dark-theme', '')
} else {
  document.body.removeAttribute('data-ds-dark-theme')
}
const isBarOnly = mode === 'bar-empty' || mode === 'bar-active'
const t = (key) => zh[key] ?? key

const thumbSvg = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" rx="8" fill="#2563eb"/><circle cx="28" cy="30" r="10" fill="#fde047"/><path d="M10 66 L32 42 L50 58 L62 46 L72 66 Z" fill="#93c5fd"/></svg>'
)

const sampleItems = [
  {
    taskId: newGenTaskId(),
    model: 'volcengine/seedance-1.0-pro',
    status: 'running',
    statusVersion: 2,
    attempt: 1,
    progress: 68,
    source: 'byok',
    canvasId: newCanvasId(),
    nodeId: newNodeId(),
    initiatorAuthor: 'person',
    createdAt: Date.UTC(2026, 11, 17, 10, 12, 0),
    updatedAt: Date.UTC(2026, 11, 17, 10, 14, 0),
    media: [],
  },
  {
    taskId: newGenTaskId(),
    model: 'openai/gpt-image-1',
    status: 'queued',
    statusVersion: 1,
    attempt: 1,
    source: 'byok',
    canvasId: newCanvasId(),
    nodeId: newNodeId(),
    initiatorAuthor: 'agent',
    createdAt: Date.UTC(2026, 11, 17, 10, 13, 30),
    updatedAt: Date.UTC(2026, 11, 17, 10, 13, 30),
    media: [],
  },
  {
    taskId: newGenTaskId(),
    model: 'volcengine/seedream-3.0',
    status: 'unknown',
    statusVersion: 3,
    attempt: 1,
    errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN',
    source: 'byok',
    canvasId: newCanvasId(),
    nodeId: newNodeId(),
    initiatorAuthor: 'person',
    createdAt: Date.UTC(2026, 11, 17, 10, 10, 0),
    updatedAt: Date.UTC(2026, 11, 17, 10, 11, 0),
    media: [],
  },
  {
    taskId: newGenTaskId(),
    model: 'openai/gpt-image-1',
    status: 'failed',
    statusVersion: 3,
    attempt: 1,
    errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
    source: 'byok',
    canvasId: newCanvasId(),
    nodeId: newNodeId(),
    initiatorAuthor: 'person',
    createdAt: Date.UTC(2026, 11, 17, 10, 8, 0),
    updatedAt: Date.UTC(2026, 11, 17, 10, 9, 0),
    media: [],
  },
  {
    taskId: newGenTaskId(),
    model: 'openai/gpt-image-1',
    status: 'succeeded',
    statusVersion: 4,
    attempt: 1,
    source: 'byok',
    canvasId: newCanvasId(),
    nodeId: newNodeId(),
    initiatorAuthor: 'agent',
    createdAt: Date.UTC(2026, 11, 17, 10, 5, 0),
    updatedAt: Date.UTC(2026, 11, 17, 10, 6, 0),
    settledAt: Date.UTC(2026, 11, 17, 10, 6, 0),
    media: [{ id: newMediaObjectId(), thumbUrl: thumbSvg, fullUrl: thumbSvg }],
  },
]

let emitWatch = null
const actions = {
  listTasks: () => {
    if (mode === 'loading') return new Promise(() => {})
    if (mode === 'error') return Promise.reject(new Error('SQLite connection temporarily unavailable'))
    if (mode === 'empty' || mode === 'bar-empty') return Promise.resolve([])
    return Promise.resolve(sampleItems)
  },
  cancelTask: async (taskId) => {
    const found = sampleItems.find(item => item.taskId === taskId)
    return found ? { ...found, status: 'cancelled', statusVersion: found.statusVersion + 1 } : null
  },
  retryTask: async (taskId) => {
    const found = sampleItems.find(item => item.taskId === taskId) ?? sampleItems[0]
    return { ...found, status: 'queued', statusVersion: found.statusVersion + 1 }
  },
  watchTasks: (listener) => {
    emitWatch = listener
    if (mode === 'queue') {
      window.setTimeout(() => {
        emitWatch?.({ kind: 'settled', task: sampleItems[4] })
      }, 60)
    }
    return () => { emitWatch = null }
  },
  onReset: () => () => {},
  locateNode: () => {},
}

const rootEl = document.getElementById('root')
createRoot(rootEl).render(
  React.createElement(
    'div',
    {
      style: {
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
        background: 'var(--dsw-alias-bg-base)',
        fontFamily: 'system-ui, sans-serif',
      },
    },
    React.createElement(TaskBar, { actions, t, initialExpanded: !isBarOnly }),
  ),
)
`
  return {
    name: 'hua-ui-tasks-fixture',
    resolveId(id) {
      if (id === VIRTUAL_ENTRY_ID) return RESOLVED_VIRTUAL_ENTRY_ID
      return null
    },
    load(id) {
      if (id === RESOLVED_VIRTUAL_ENTRY_ID) return entrySource
      return null
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url && (req.url === '/' || req.url.startsWith('/?'))) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(`<!doctype html><html><body style="margin:0"><div id="root"></div><script type="module" src="${VIRTUAL_ENTRY_ID}"></script></body></html>`)
          return
        }
        next()
      })
    },
  }
}

describe('TaskBar browser screenshots (empty, loading, error, queue)', () => {
  it('captures screenshots for empty, loading, error, and populated task queue states', async () => {
    const chromium = loadChromium()
    if (!chromium) return

    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-tasks')
    const screenshotDir = resolve(pkgRoot, 'tests/__screenshots__')
    mkdirSync(screenshotDir, { recursive: true })

    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      server: { port: 0, strictPort: false, host: '127.0.0.1', fs: { allow: [repoRoot] } },
      plugins: [tsconfigPaths(), fixturePlugin(repoRoot)],
    })
    await server.listen()
    const address = server.httpServer?.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const baseUrl = `http://127.0.0.1:${port}`
    const browser = await chromium.launch({ headless: true })

    try {
      const errors: string[] = []

      for (const scenario of [
        { mode: 'empty', theme: 'light', width: 1120, height: 520, selector: '[data-hua-tasks-state="empty"]', file: 'task-bar-empty.png' },
        { mode: 'loading', theme: 'light', width: 1120, height: 520, selector: '[data-hua-tasks-state="loading"]', file: 'task-bar-loading.png' },
        { mode: 'error', theme: 'light', width: 1120, height: 520, selector: '[data-hua-tasks-state="error"]', file: 'task-bar-error.png' },
        { mode: 'queue', theme: 'light', width: 1120, height: 520, selector: '[data-hua-tasks-toast="true"]', file: 'task-bar-queue.png' },
        { mode: 'bar-active', theme: 'light', width: 1440, height: 900, selector: '[data-hua-tasks-bar="true"]', file: 'task-bar-status-light.png' },
        { mode: 'bar-active', theme: 'dark', width: 1440, height: 900, selector: '[data-hua-tasks-bar="true"]', file: 'task-bar-status-dark.png' },
      ] as const) {
        const scenarioPage = await browser.newPage({ viewport: { width: scenario.width, height: scenario.height } })
        scenarioPage.on?.('pageerror', err => { errors.push(String(err)) })
        await scenarioPage.goto(`${baseUrl}/?mode=${scenario.mode}&theme=${scenario.theme}`, { waitUntil: 'domcontentloaded' })
        await scenarioPage.waitForSelector(scenario.selector, { timeout: 15_000 })
        const out = resolve(screenshotDir, scenario.file)
        const buffer = await scenarioPage.screenshot({ path: out })
        expect(buffer.byteLength).toBeGreaterThan(1000)
        await scenarioPage.close?.()
      }

      expect(errors).toEqual([])
    } finally {
      await browser.close()
      await server.close()
    }
  }, 60_000)
})
