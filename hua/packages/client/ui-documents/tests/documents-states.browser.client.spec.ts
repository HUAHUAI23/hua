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

const VIRTUAL_ENTRY_ID = '/@hua-documents-states-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-documents-states-fixture.tsx'

function fixturePlugin(repoRoot: string): Plugin {
  const workspacePath = resolve(repoRoot, 'hua/packages/client/ui-documents/src/client/DocumentsWorkspace.tsx')
  const queriesPath = resolve(repoRoot, 'hua/packages/client/ui-documents/src/client/queries.ts')
  const localesPath = resolve(repoRoot, 'hua/packages/client/ui-documents/src/client/locales.ts')
  const docRefPath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/document-ref-node.tsx')
  const registryPath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/node-registry.ts')

  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { newCanvasId, newNodeId, uuidv7 } from '@hua/ids'
import { DocumentsWorkspace } from ${JSON.stringify(workspacePath)}
import { createDocumentsQueryClient } from ${JSON.stringify(queriesPath)}
import { zh as docZh } from ${JSON.stringify(localesPath)}
import { DocumentRefNodeCard } from ${JSON.stringify(docRefPath)}
import { defaultMediaUrlFor } from ${JSON.stringify(registryPath)}

const canvasDict = {
  agentBadge: 'Agent',
  retrySync: '重试',
  docRefLabel: '文档引用',
  docKindScript: '剧本',
  docKindStoryboard: '分镜',
  docKindText: '文本',
  docRefStale: '上游已更新',
  docRefOpen: '打开文档',
  docRefLoading: '正在加载文档摘要…',
  docRefEmptySummary: '暂无正文内容',
  docRefDeletedTitle: '关联文档已删除',
  docRefDeletedHint: '该文档已不存在或已被移除，无法继续打开。',
  docRefError: '无法加载文档摘要。',
}

function docT(key, params) {
  let text = docZh[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp('\\\\{' + k + '\\\\}', 'g'), String(v))
    }
  }
  return text
}

const canvasT = key => canvasDict[key] ?? key

const canvasId = newCanvasId()
const readyDocId = uuidv7()
const deletedDocId = uuidv7()
const errorDocId = uuidv7()

const readyNode = {
  id: newNodeId(),
  createdBy: 'person',
  data: { nodeType: 'document_ref', title: '第一集分镜稿', documentId: readyDocId },
  frame: { position: { x: 0, y: 0 } },
}
const deletedNode = {
  id: newNodeId(),
  createdBy: 'person',
  data: { nodeType: 'document_ref', title: '已移除场次表', documentId: deletedDocId },
  frame: { position: { x: 0, y: 0 } },
}
const errorNode = {
  id: newNodeId(),
  createdBy: 'person',
  data: { nodeType: 'document_ref', title: '同步异常文档', documentId: errorDocId },
  frame: { position: { x: 0, y: 0 } },
}

const docBridge = {
  async readSummary(id) {
    if (id === readyDocId) {
      return {
        status: 'ready',
        summary: {
          documentId: readyDocId,
          title: '第一集分镜稿',
          kind: 'storyboard',
          currentVersion: 4,
          content: '## 镜头 1\\n暴雨中的霓虹街角，主角撑伞停步在十字路口。',
          stale: true,
          staleCount: 2,
        },
      }
    }
    if (id === deletedDocId) return { status: 'deleted' }
    return { status: 'error', message: 'IPC unavailable' }
  },
  openDocument() { return true },
}

const emptyActions = {
  async listCanvases() { return [{ id: canvasId, title: '主画布 · 第一集' }] },
  async listDocuments() { return [] },
  async readDocument() { throw new Error('HUA_DOC_NOT_FOUND') },
  async createDocument() { throw new Error('unused') },
  async saveDocument() { throw new Error('unused') },
}

const loadingActions = {
  listCanvases() { return new Promise(() => {}) },
  async listDocuments() { return [] },
  async readDocument() { throw new Error('unused') },
  async createDocument() { throw new Error('unused') },
  async saveDocument() { throw new Error('unused') },
}

const errorActions = {
  async listCanvases() { return [{ id: canvasId, title: '主画布 · 第一集' }] },
  async listDocuments() { throw new Error('HUA_DOC_STORAGE_FAILED') },
  async readDocument() { throw new Error('HUA_DOC_STORAGE_FAILED') },
  async createDocument() { throw new Error('unused') },
  async saveDocument() { throw new Error('unused') },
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
      React.createElement('h2', { className: 'section-title' }, theme === 'dark' ? 'Canvas document_ref 节点（暗色主题）' : 'Canvas document_ref 节点（亮色主题）'),
      React.createElement(
        'div',
        { className: 'cards-row' },
        React.createElement(DocumentRefNodeCard, {
          id: readyNode.id,
          node: readyNode,
          selected: true,
          urlFor: defaultMediaUrlFor,
          t: canvasT,
          documents: docBridge,
          canvasId,
        }),
        React.createElement(DocumentRefNodeCard, {
          id: deletedNode.id,
          node: deletedNode,
          selected: false,
          urlFor: defaultMediaUrlFor,
          t: canvasT,
          documents: docBridge,
          canvasId,
        }),
        React.createElement(DocumentRefNodeCard, {
          id: errorNode.id,
          node: errorNode,
          selected: false,
          urlFor: defaultMediaUrlFor,
          t: canvasT,
          documents: docBridge,
          canvasId,
        }),
      ),
    ),
    React.createElement(
      'section',
      { className: 'section' },
      React.createElement('h2', { className: 'section-title' }, '文档编辑器三态：空态 / 加载态 / 出错态'),
      React.createElement(
        'div',
        { className: 'states-grid' },
        React.createElement(
          'div',
          { className: 'state-panel', 'data-testid': 'panel-empty' },
          React.createElement(DocumentsWorkspace, {
            actions: emptyActions,
            queryClient: createDocumentsQueryClient(),
            t: docT,
          }),
        ),
        React.createElement(
          'div',
          { className: 'state-panel', 'data-testid': 'panel-loading' },
          React.createElement(DocumentsWorkspace, {
            actions: loadingActions,
            queryClient: createDocumentsQueryClient(),
            t: docT,
          }),
        ),
        React.createElement(
          'div',
          { className: 'state-panel', 'data-testid': 'panel-error' },
          React.createElement(DocumentsWorkspace, {
            actions: errorActions,
            queryClient: createDocumentsQueryClient(),
            t: docT,
          }),
        ),
      ),
    ),
  )
}

createRoot(document.getElementById('root')).render(React.createElement(Showcase))
`

  return {
    name: 'hua-documents-states-browser-fixture',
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
        --dsw-alias-bg-layer-1: #f8fafc;
        --dsw-alias-bg-layer-2: #f1f5f9;
        --dsw-alias-bg-overlay: #ffffff;
        --dsw-alias-border-l3: #d8dee9;
        --dsw-alias-label-primary: #111827;
        --dsw-alias-label-secondary: #4b5563;
        --dsw-alias-label-primary-foreground: #ffffff;
        --dsw-alias-brand-primary: #2563eb;
        --dsw-alias-brand-text: #1d4ed8;
        --dsw-alias-button-primary-fill: #2563eb;
        --dsw-alias-interactive-bg-hover: #f3f4f6;
        --dsw-alias-state-warning-primary: #d97706;
        --dsw-alias-state-error-primary: #dc2626;
      }
      :root[data-theme='dark'] {
        --dsw-alias-bg-base: #14171f;
        --dsw-alias-bg-layer-1: #1c212c;
        --dsw-alias-bg-layer-2: #252b38;
        --dsw-alias-bg-overlay: #1c212c;
        --dsw-alias-border-l3: #333c4d;
        --dsw-alias-label-primary: #f3f4f6;
        --dsw-alias-label-secondary: #9ca3af;
        --dsw-alias-label-primary-foreground: #ffffff;
        --dsw-alias-brand-primary: #3b82f6;
        --dsw-alias-brand-text: #60a5fa;
        --dsw-alias-button-primary-fill: #3b82f6;
        --dsw-alias-interactive-bg-hover: #2a3140;
        --dsw-alias-state-warning-primary: #f59e0b;
        --dsw-alias-state-error-primary: #f87171;
      }
      body {
        background: var(--dsw-alias-bg-layer-1);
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
        gap: 12px;
      }
      .section-title {
        margin: 0;
        font-size: 15px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary);
      }
      .cards-row {
        display: flex;
        flex-wrap: wrap;
        gap: 16px;
        align-items: stretch;
      }
      .states-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 14px;
      }
      .state-panel {
        height: 460px;
        border: 1px solid var(--dsw-alias-border-l3);
        border-radius: 10px;
        overflow: hidden;
        background: var(--dsw-alias-bg-base);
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

describe('Documents & document_ref light/dark theme browser acceptance', () => {
  it.skipIf(!chromium)('renders document_ref cards and editor empty/loading/error states cleanly in light and dark themes', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-documents')
    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
      plugins: [
        tsconfigPaths({ projects: [resolve(repoRoot, 'tsconfig.base.json')] }),
        fixturePlugin(repoRoot),
      ],
    })
    await server.listen()
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') {
      await server.close()
      throw new Error('Failed to resolve fixture server port')
    }

    const browser = await chromium!.launch({ headless: true })
    const screenshotDir = resolve(pkgRoot, 'tests/__screenshots__')
    if (process.env.CAPTURE_SCREENSHOTS === '1') {
      mkdirSync(screenshotDir, { recursive: true })
    }

    try {
      const themeColors: Record<string, { bg: string; fg: string }> = {}
      for (const theme of ['light', 'dark'] as const) {
        const page = await browser.newPage({ viewport: { width: 1440, height: 820 } })
        const pageErrors: string[] = []
        const consoleErrors: string[] = []
        page.on?.('pageerror', error => { pageErrors.push(String(error)) })
        page.on?.('console', msg => {
          const entry = msg as { type?: () => string; text?: () => string }
          if (entry.type?.() === 'error') consoleErrors.push(entry.text?.() ?? '')
        })

        await page.goto(`http://127.0.0.1:${address.port}/?theme=${theme}`, { waitUntil: 'networkidle' })
        try {
          await page.waitForSelector('[data-testid="doc-ref-stale-badge"]', { timeout: 10_000 })
          await page.waitForSelector('[data-testid="doc-ref-deleted"]', { timeout: 10_000 })
          await page.waitForSelector('[data-testid="doc-ref-error"]', { timeout: 10_000 })
          await page.waitForSelector('[data-testid="panel-empty"] [data-testid="documents-list-empty"]', { timeout: 10_000 })
          await page.waitForSelector('[data-testid="panel-loading"] [data-testid="documents-loading-scopes"]', { timeout: 10_000 })
          await page.waitForSelector('[data-testid="panel-error"] [data-testid="documents-list-error"]', { timeout: 10_000 })
        } catch (error) {
          const diag = await page.evaluate(() => {
            const overlay = document.querySelector('vite-error-overlay')
            const overlayText = overlay?.shadowRoot?.textContent?.trim() ?? ''
            return { overlayText: overlayText.slice(0, 600), body: document.body.innerHTML.slice(0, 400) }
          })
          throw new Error(`Timed out in ${theme} theme. Page errors: ${pageErrors.join(' | ')} | Console errors: ${consoleErrors.join(' | ')} | Overlay: ${diag.overlayText} | Body: ${diag.body}`, { cause: error })
        }

        const metrics = await page.evaluate(() => {
          const bodyStyle = getComputedStyle(document.body)
          const selectors = [
            '[data-testid="doc-ref-stale-badge"]',
            '[data-testid="doc-ref-deleted"]',
            '[data-testid="doc-ref-error"]',
            '[data-testid="panel-empty"] [data-testid="documents-list-empty"]',
            '[data-testid="panel-loading"] [data-testid="documents-loading-scopes"]',
            '[data-testid="panel-error"] [data-testid="documents-list-error"]',
          ]
          const boxes = selectors.map(selector => {
            const el = document.querySelector(selector)
            const rect = el?.getBoundingClientRect()
            return { selector, width: rect?.width ?? 0, height: rect?.height ?? 0 }
          })
          return { bg: bodyStyle.backgroundColor, fg: bodyStyle.color, boxes }
        })

        expect(pageErrors, `${theme} page errors`).toEqual([])
        expect(consoleErrors, `${theme} console errors`).toEqual([])
        for (const box of metrics.boxes) {
          expect(box.width, `${theme} ${box.selector} width`).toBeGreaterThan(0)
          expect(box.height, `${theme} ${box.selector} height`).toBeGreaterThan(0)
        }
        themeColors[theme] = { bg: metrics.bg, fg: metrics.fg }

        if (process.env.CAPTURE_SCREENSHOTS === '1') {
          await page.screenshot({
            path: resolve(screenshotDir, `documents-states-${theme}.png`),
            fullPage: true,
          })
        }
      }

      expect(themeColors.light?.bg).not.toBe(themeColors.dark?.bg)
      expect(themeColors.light?.fg).not.toBe(themeColors.dark?.fg)
    } finally {
      await browser.close()
      await server.close()
    }
  }, 30_000)
})
