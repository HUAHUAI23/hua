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
  screenshot(options: { path: string; fullPage?: boolean }): Promise<Buffer>
  evaluate<R, A = void>(fn: (arg: A) => R, arg?: A): Promise<R>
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
      } catch {
        // Try the next workspace resolver when playwright is not installed at this anchor.
      }
    }
  }
  return null
}

const VIRTUAL_ENTRY_ID = '/@hua-free-chat-states-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-free-chat-states-fixture.tsx'

function fixturePlugin(repoRoot: string): Plugin {
  const indexPath = resolve(repoRoot, 'hua/packages/client/ui-free-chat/src/client/index.ts')

  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  FreeChatToolbar,
  KnowledgePopoverContent,
  PresetPopoverContent,
  formatMessage,
  zh,
} from ${JSON.stringify(indexPath)}

const t = (key, params) => formatMessage(zh[key], params)
const noopAsync = async () => {}
const noop = () => {}

const collections = [
  { id: brandString('01950000-0000-7000-8000-000000000001'), name: '世界观设定集' },
  { id: brandString('01950000-0000-7000-8000-000000000002'), name: '人物小传与关系网' },
  { id: brandString('01950000-0000-7000-8000-000000000003'), name: '分镜参考素材' },
]

const presets = [
  {
    id: brandString('builtin:synopsis'),
    name: '故事梗概',
    category: '故事',
    template: '围绕“{{主题}}”写一段故事梗概。交代主角的目标、阻碍、转折和最后的选择。',
    builtin: true,
    variables: ['主题'],
  },
  {
    id: brandString('builtin:shots'),
    name: '镜头拆解',
    category: '分镜',
    template: '按叙事顺序将以下场景拆成镜头，逐镜列出景别、画面、运镜和声音。\\n{{场景}}',
    builtin: true,
    variables: ['场景'],
  },
  {
    id: brandString('01950000-0000-7000-8000-000000000101'),
    name: '短片节奏润色',
    category: '剪辑',
    template: '保持紧凑节奏，每句台词控制在 15 字以内，并标注关键转场。',
    builtin: false,
    variables: [],
  },
]

const toolbarActions = {
  getBinding: async () => ({
    collectionId: collections[0].id,
    preset: { id: presets[0].id, text: '围绕“科幻”写一段故事梗概。' },
  }),
  setCollection: async (_sid, collectionId) => ({ collectionId, preset: null }),
  setPreset: async (_sid, selection) => ({
    collectionId: collections[0].id,
    preset: selection ? { id: selection.id, text: 'ok' } : null,
  }),
  listCollections: async () => collections,
  createCollection: async name => ({ id: brandString('01950000-0000-7000-8000-000000000099'), name }),
  importEntry: async () => ({ entryId: brandString('e1'), status: 'created' }),
  listPresets: async () => presets,
  createPreset: async input => ({ id: brandString('u1'), ...input, builtin: false, variables: [] }),
  updatePreset: async (_id, patch) => ({ ...presets[2], ...patch }),
  deletePreset: async () => {},
}

const theme = new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'
document.documentElement.dataset.theme = theme

function Showcase() {
  return React.createElement(
    'div',
    { className: 'showcase', 'data-testid': 'showcase-root', 'data-theme': theme },
    React.createElement(
      'section',
      { className: 'section' },
      React.createElement('h2', { className: 'section-title' }, theme === 'dark' ? '自由对话输入工具栏（暗色主题）' : '自由对话输入工具栏（亮色主题）'),
      React.createElement(
        'div',
        { className: 'composer-mock' },
        React.createElement(FreeChatToolbar, {
          sessionId: brandString('demo-session'),
          actions: toolbarActions,
          t,
        }),
      ),
    ),
    React.createElement(
      'section',
      { className: 'section' },
      React.createElement('h2', { className: 'section-title' }, '知识库选择器：就绪 / 空态 / 加载态 / 出错态'),
      React.createElement(
        'div',
        { className: 'grid' },
        React.createElement(
          'div',
          { className: 'card', 'data-testid': 'kb-ready' },
          React.createElement(KnowledgePopoverContent, {
            collections,
            activeCollectionId: collections[0].id,
            loading: false,
            error: null,
            busy: false,
            onRetry: noop,
            onSelect: noopAsync,
            onCreateCollection: async name => ({ id: collections[0].id, name }),
            onImportEntry: async () => ({ entryId: brandString('e1'), status: 'created' }),
            t,
          }),
        ),
        React.createElement(
          'div',
          { className: 'card', 'data-testid': 'kb-empty' },
          React.createElement(KnowledgePopoverContent, {
            collections: [],
            activeCollectionId: null,
            loading: false,
            error: null,
            busy: false,
            onRetry: noop,
            onSelect: noopAsync,
            onCreateCollection: async name => ({ id: collections[0].id, name }),
            onImportEntry: async () => ({ entryId: brandString('e1'), status: 'created' }),
            t,
          }),
        ),
        React.createElement(
          'div',
          { className: 'card', 'data-testid': 'kb-loading' },
          React.createElement(KnowledgePopoverContent, {
            collections: [],
            activeCollectionId: null,
            loading: true,
            error: null,
            busy: false,
            onRetry: noop,
            onSelect: noopAsync,
            onCreateCollection: async name => ({ id: collections[0].id, name }),
            onImportEntry: async () => ({ entryId: brandString('e1'), status: 'created' }),
            t,
          }),
        ),
        React.createElement(
          'div',
          { className: 'card', 'data-testid': 'kb-error' },
          React.createElement(KnowledgePopoverContent, {
            collections: [],
            activeCollectionId: null,
            loading: false,
            error: '本地知识库服务暂不可用，请重试。',
            busy: false,
            onRetry: noop,
            onSelect: noopAsync,
            onCreateCollection: async name => ({ id: collections[0].id, name }),
            onImportEntry: async () => ({ entryId: brandString('e1'), status: 'created' }),
            t,
          }),
        ),
      ),
    ),
    React.createElement(
      'section',
      { className: 'section' },
      React.createElement('h2', { className: 'section-title' }, '预设提示词快捷面板：就绪 / 空态 / 加载态 / 出错态'),
      React.createElement(
        'div',
        { className: 'grid' },
        React.createElement(
          'div',
          { className: 'card', 'data-testid': 'preset-ready' },
          React.createElement(PresetPopoverContent, {
            presets,
            activePresetId: presets[0].id,
            loading: false,
            error: null,
            busy: false,
            onRetry: noop,
            onApplyPreset: noopAsync,
            onOpenManager: noop,
            t,
          }),
        ),
        React.createElement(
          'div',
          { className: 'card', 'data-testid': 'preset-empty' },
          React.createElement(PresetPopoverContent, {
            presets: [],
            activePresetId: null,
            loading: false,
            error: null,
            busy: false,
            onRetry: noop,
            onApplyPreset: noopAsync,
            onOpenManager: noop,
            t,
          }),
        ),
        React.createElement(
          'div',
          { className: 'card', 'data-testid': 'preset-loading' },
          React.createElement(PresetPopoverContent, {
            presets: [],
            activePresetId: null,
            loading: true,
            error: null,
            busy: false,
            onRetry: noop,
            onApplyPreset: noopAsync,
            onOpenManager: noop,
            t,
          }),
        ),
        React.createElement(
          'div',
          { className: 'card', 'data-testid': 'preset-error' },
          React.createElement(PresetPopoverContent, {
            presets: [],
            activePresetId: null,
            loading: false,
            error: '无法读取预设列表，请检查本地数据库。',
            busy: false,
            onRetry: noop,
            onApplyPreset: noopAsync,
            onOpenManager: noop,
            t,
          }),
        ),
      ),
    ),
  )
}

createRoot(document.getElementById('root')).render(React.createElement(Showcase))
`

  return {
    name: 'hua-free-chat-states-browser-fixture',
    resolveId(id) {
      if (id === VIRTUAL_ENTRY_ID) return RESOLVED_VIRTUAL_ENTRY_ID
      return undefined
    },
    load(id) {
      if (id === RESOLVED_VIRTUAL_ENTRY_ID) return entrySource
      return undefined
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/?') || req.url === '/' || req.url === '/index.html') {
          const rawHtml = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body {
        margin: 0;
        padding: 0;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      }
      :root, :root[data-theme='light'] {
        --dsw-alias-bg-base: #ffffff;
        --dsw-alias-bg-layer-2: #f1f5f9;
        --dsw-alias-bg-overlay: #ffffff;
        --dsw-alias-bg-mask-photo: rgba(15, 23, 42, 0.14);
        --dsw-alias-border-l3: #d8dee9;
        --dsw-alias-border-selected: #2563eb;
        --dsw-alias-label-primary: #111827;
        --dsw-alias-label-secondary: #4b5563;
        --dsw-alias-label-caption: #6b7280;
        --dsw-alias-label-primary-foreground: #ffffff;
        --dsw-alias-brand-primary: #2563eb;
        --dsw-alias-brand-text: #1d4ed8;
        --dsw-alias-button-primary-fill: #2563eb;
        --dsw-alias-interactive-bg-hover: #f3f4f6;
        --dsw-alias-state-error-primary: #dc2626;
      }
      :root[data-theme='dark'] {
        --dsw-alias-bg-base: #14171f;
        --dsw-alias-bg-layer-2: #1f2532;
        --dsw-alias-bg-overlay: #1c212c;
        --dsw-alias-bg-mask-photo: rgba(0, 0, 0, 0.45);
        --dsw-alias-border-l3: #333c4d;
        --dsw-alias-border-selected: #3b82f6;
        --dsw-alias-label-primary: #f3f4f6;
        --dsw-alias-label-secondary: #9ca3af;
        --dsw-alias-label-caption: #94a3b8;
        --dsw-alias-label-primary-foreground: #ffffff;
        --dsw-alias-brand-primary: #3b82f6;
        --dsw-alias-brand-text: #60a5fa;
        --dsw-alias-button-primary-fill: #3b82f6;
        --dsw-alias-interactive-bg-hover: #2a3140;
        --dsw-alias-state-error-primary: #f87171;
      }
      body {
        background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary);
      }
      .showcase {
        display: flex;
        flex-direction: column;
        gap: 20px;
        padding: 20px;
        box-sizing: border-box;
      }
      .section {
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .section-title {
        margin: 0;
        font-size: 15px;
        font-weight: 600;
      }
      .composer-mock {
        display: flex;
        align-items: center;
        padding: 10px 12px;
        border-radius: 12px;
        border: 1px solid var(--dsw-alias-border-l3);
        background: var(--dsw-alias-bg-base);
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 12px;
        align-items: start;
      }
      .card {
        display: flex;
        flex-direction: column;
        border-radius: 12px;
        border: 1px solid var(--dsw-alias-border-l3);
        background: var(--dsw-alias-bg-overlay);
        overflow: hidden;
      }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${VIRTUAL_ENTRY_ID}"></script>
  </body>
</html>`
          void server.transformIndexHtml(req.url, rawHtml).then(html => {
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.end(html)
          }, next)
          return
        }
        next()
      })
    },
  }
}

const chromium = loadChromium()

describe('FreeChatToolbar light/dark theme browser screenshots', () => {
  it.skipIf(!chromium)('renders light and dark themes with ready, empty, loading, and error states', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-free-chat')
    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
      plugins: [
        tsconfigPaths({ root: repoRoot }),
        fixturePlugin(repoRoot),
      ],
    })
    await server.listen()
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') {
      await server.close()
      throw new Error('Failed to bind local Vite test server')
    }

    const screenshotDir = resolve(pkgRoot, 'tests/__screenshots__')
    mkdirSync(screenshotDir, { recursive: true })
    const browser = await chromium!.launch({ headless: true })

    try {
      for (const theme of ['light', 'dark'] as const) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        const pageErrors: string[] = []
        page.on?.('pageerror', err => { pageErrors.push(String(err)) })

        await page.goto(`http://127.0.0.1:${address.port}/?theme=${theme}`, { waitUntil: 'networkidle' })
        await page.waitForSelector('[data-testid="showcase-root"]', { timeout: 10_000 })
        await page.waitForSelector('[data-testid="kb-ready"]', { timeout: 10_000 })
        await page.waitForSelector('[data-testid="preset-ready"]', { timeout: 10_000 })

        expect(pageErrors).toEqual([])
        const themeAttr = await page.evaluate(() => document.documentElement.dataset.theme)
        expect(themeAttr).toBe(theme)

        const outPath = resolve(screenshotDir, `free-chat-${theme}.png`)
        await page.screenshot({ path: outPath, fullPage: true })
        expect(existsSync(outPath)).toBe(true)
      }
    } finally {
      await browser.close()
      await server.close()
    }
  }, 60_000)
})
