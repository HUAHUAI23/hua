// @vitest-environment node
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it } from 'vitest'
import { browserFixture } from './browser-fixture.client.ts'

interface BrowserBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface BrowserPage {
  on?(event: 'pageerror' | 'console', listener: (arg: unknown) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>
  mouse: {
    move(x: number, y: number, options?: { steps?: number }): Promise<void>
    click(x: number, y: number): Promise<void>
  }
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

const VIRTUAL_ENTRY_ID = '/@hua-agent-badge-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-agent-badge-fixture.tsx'

function fixturePlugin(repoRoot: string): Plugin {
  const surfacePath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/surface.tsx')
  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { newCanvasId, newNodeId } from '@hua/ids'
import { Surface } from ${JSON.stringify(surfacePath)}

const dict = {
  preview: '节点预览', add: '添加文本', title: '文本', fit: '适应视图',
  loading: '正在打开画布…', empty: '添加文本节点以开始创作。',
  offline: '画布连接已断开。', retry: '重新连接', failed: '无法保存更改。',
  input: '新节点文本', zoomIn: '放大', zoomOut: '缩小',
  agentBadge: 'Agent', planBadge: '计划',
  agentCreated: '由 Agent 创建', agentModified: '由 Agent 修改',
  planCreated: '由计划创建', planModified: '由计划修改',
  sourceConversation: '对话', sourceToolCall: '工具调用', sourcePlanRun: '计划运行',
  locateConversation: '定位到对话消息',
  locatingConversation: '正在定位…',
  locateNotFound: '未在对话中找到对应消息。',
  locateSessionFailed: '无法打开来源对话。',
}

const doc = new Y.Doc()
function addNode(id, title, text, x, y, sessionId, callId) {
  const node = new Y.Map()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', 'agent')
  const data = new Y.Map()
  node.set('data', data)
  data.set('nodeType', 'text')
  data.set('title', title)
  data.set('text', new Y.Text(text))
  const frame = new Y.Map()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y })
  doc.getMap('nodeAttributions').set(id, {
    author: 'agent',
    action: 'created',
    seq: 1,
    sessionId,
    callId,
  })
}

const defaultNodeId = newNodeId()
const lowerNodeId = newNodeId()
const canvasId = newCanvasId()
window.__testIds = { canvasId, defaultNodeId, lowerNodeId }

addNode(defaultNodeId, '默认位置节点', '位于 (0, 0) 的 Agent 文本节点', 0, 0, 'sess-default', 'call-default-1')
addNode(lowerNodeId, '下方节点', '位于 (0, 320) 的 Agent 文本节点', 0, 320, 'sess-lower', 'call-lower-2')

const update = Y.encodeStateAsUpdate(doc)
const locateCalls = []
window.__locateCalls = locateCalls

const actions = {
  changed() {},
  async snapshot() { return { ok: true, value: { seq: 1, update } } },
  follow() {
    return {
      send() {},
      dispose() {},
      end() {},
      async *[Symbol.asyncIterator]() {
        await new Promise(() => {})
      },
    }
  },
  async edit() { return { ok: true, value: 2 } },
  onReset() { return () => {} },
  async locateConversation(target) {
    locateCalls.push(target)
    return { ok: true }
  },
}

const images = {
  async models() { return [] },
  async run() { throw new Error('unused') },
  async read() { throw new Error('unused') },
}

createRoot(document.getElementById('root')).render(
  React.createElement(
    'div',
    { style: { position: 'relative', width: '960px', height: '600px', margin: 0 } },
    React.createElement(Surface, {
      canvasId,
      actions,
      images,
      t: key => dict[key] ?? key,
    }),
  ),
)
`
  return {
    name: 'hua-agent-badge-browser-fixture',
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
        if (req.url === '/' || req.url === '/index.html') {
          const rawHtml = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; padding: 0; }
      :root {
        --dsw-alias-bg-base: #ffffff;
        --dsw-alias-bg-overlay: #ffffff;
        --dsw-alias-border-l3: #d8dee9;
        --dsw-alias-label-primary: #111827;
        --dsw-alias-label-secondary: #4b5563;
        --dsw-alias-label-primary-foreground: #ffffff;
        --dsw-alias-brand-primary: #2563eb;
        --dsw-alias-brand-text: #1d4ed8;
        --dsw-alias-button-primary-fill: #2563eb;
        --dsw-alias-interactive-bg-hover: #f3f4f6;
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

describe('AgentBadge Chromium visibility regression', () => {
  it.skipIf(!chromium)('flips popover downward at default (0, 0) node, keeps all fields inside surface, and allows continuous pointer click', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-canvas')
    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
      plugins: [
        browserFixture('agent-badge'),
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
    try {
      const page = await browser.newPage({ viewport: { width: 960, height: 600 } })
      const pageErrors: string[] = []
      const consoleErrors: string[] = []
      page.on?.('pageerror', error => { pageErrors.push(String(error)) })
      page.on?.('console', msg => {
        const entry = msg as { type?: () => string; text?: () => string }
        if (entry.type?.() === 'error') consoleErrors.push(entry.text?.() ?? '')
      })
      await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: 'networkidle' })
      try {
        await page.waitForSelector('[data-agent-origin="agent"] button', { timeout: 10_000 })
      } catch (error) {
        const diag = await page.evaluate(() => {
          const overlay = document.querySelector('vite-error-overlay')
          const overlayText = overlay?.shadowRoot?.textContent?.trim() ?? ''
          return { overlayText: overlayText.slice(0, 600), body: document.body.innerHTML.slice(0, 300) }
        })
        throw new Error(`Timed out waiting for AgentBadge. Page errors: ${pageErrors.join(' | ')} | Console errors: ${consoleErrors.join(' | ')} | Overlay: ${diag.overlayText} | Body: ${diag.body}`, { cause: error })
      }
      const testIds = await page.evaluate(() => Reflect.get(window, '__testIds') as {
        canvasId: string
        defaultNodeId: string
        lowerNodeId: string
      })

      const measureNodeBadge = async (titleText: string) => page.evaluate((title: string) => {
        const articles = Array.from(document.querySelectorAll('[data-agent-origin="agent"]'))
        const article = articles.find(el => el.textContent?.includes(title))
        const badge = article?.querySelector('button')
        if (!badge) return null
        const rect = badge.getBoundingClientRect()
        return { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
      }, titleText)

      const measurePopoverGeometry = async () => page.evaluate(() => {
        const surface = document.querySelector('[data-canvas-surface="true"]')
        const tooltip = document.querySelector('[role="tooltip"]')
        if (!surface || !tooltip) return null
        const slot = tooltip.parentElement
        const summary = tooltip.querySelector('p')
        const codes = Array.from(tooltip.querySelectorAll('code'))
        const button = tooltip.querySelector('button')
        const toBox = (el: Element | null): BrowserBox | null => {
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { x: r.left, y: r.top, width: r.width, height: r.height }
        }
        return {
          placement: slot?.getAttribute('data-placement') ?? null,
          surface: toBox(surface),
          tooltip: toBox(tooltip),
          summary: { text: summary?.textContent ?? '', box: toBox(summary) },
          sessionId: { text: codes[0]?.textContent ?? '', box: toBox(codes[0] ?? null) },
          callId: { text: codes[1]?.textContent ?? '', box: toBox(codes[1] ?? null) },
          button: { text: button?.textContent ?? '', box: toBox(button) },
        }
      })

      const assertInsideSurface = (surfaceBox: BrowserBox, targetBox: BrowserBox | null, label: string) => {
        expect(targetBox, `${label} bounding box should exist`).not.toBeNull()
        const box = targetBox!
        expect(box.width, `${label} width`).toBeGreaterThan(0)
        expect(box.height, `${label} height`).toBeGreaterThan(0)
        expect(box.y, `${label} top should not be clipped above surface`).toBeGreaterThanOrEqual(surfaceBox.y)
        expect(box.y + box.height, `${label} bottom should not be clipped below surface`).toBeLessThanOrEqual(surfaceBox.y + surfaceBox.height)
        expect(box.x, `${label} left should not be clipped left of surface`).toBeGreaterThanOrEqual(surfaceBox.x)
        expect(box.x + box.width, `${label} right should not be clipped right of surface`).toBeLessThanOrEqual(surfaceBox.x + surfaceBox.width)
      }

      // 1. Default (0, 0) node at 100% zoom without panning: flips downward and stays completely visible
      const defaultBadge = await measureNodeBadge('默认位置节点')
      expect(defaultBadge).not.toBeNull()
      const defaultBadgeCenterX = defaultBadge!.x + defaultBadge!.width / 2
      const defaultBadgeCenterY = defaultBadge!.y + defaultBadge!.height / 2
      await page.mouse.move(defaultBadgeCenterX, defaultBadgeCenterY)
      await page.waitForSelector('[role="tooltip"]', { timeout: 5_000 })

      const defaultGeo = await measurePopoverGeometry()
      expect(defaultGeo).not.toBeNull()
      expect(defaultGeo!.placement).toBe('bottom')
      expect(defaultGeo!.summary.text).toBe('由 Agent 创建')
      expect(defaultGeo!.sessionId.text).toBe('sess-default')
      expect(defaultGeo!.callId.text).toBe('call-default-1')
      expect(defaultGeo!.button.text).toBe('定位到对话消息')

      assertInsideSurface(defaultGeo!.surface!, defaultGeo!.tooltip, 'default popover')
      assertInsideSurface(defaultGeo!.surface!, defaultGeo!.summary.box, 'default summary')
      assertInsideSurface(defaultGeo!.surface!, defaultGeo!.sessionId.box, 'default sessionId')
      assertInsideSurface(defaultGeo!.surface!, defaultGeo!.callId.box, 'default callId')
      assertInsideSurface(defaultGeo!.surface!, defaultGeo!.button.box, 'default locate button')

      // Continuous pointer move downward across the 6px bridge gap into the locate button
      const gapY = defaultBadge!.y + defaultBadge!.height + 3
      await page.mouse.move(defaultBadgeCenterX, gapY, { steps: 4 })
      const openInGap = await page.evaluate(() => Boolean(document.querySelector('[role="tooltip"]')))
      expect(openInGap).toBe(true)

      const defaultBtn = defaultGeo!.button.box!
      const defaultBtnX = defaultBtn.x + defaultBtn.width / 2
      const defaultBtnY = defaultBtn.y + defaultBtn.height / 2
      await page.mouse.move(defaultBtnX, defaultBtnY, { steps: 10 })
      await page.mouse.click(defaultBtnX, defaultBtnY)

      const callsAfterDefault = await page.evaluate(() => Reflect.get(window, '__locateCalls') as unknown[])
      expect(callsAfterDefault).toEqual([{
        canvasId: testIds.canvasId,
        nodeId: testIds.defaultNodeId,
        author: 'agent',
        sessionId: 'sess-default',
        callId: 'call-default-1',
      }])

      // 2. Lower node at (0, 320) with ample space above: opens upward and remains continuously clickable
      await page.mouse.move(5, 5)
      const lowerBadge = await measureNodeBadge('下方节点')
      expect(lowerBadge).not.toBeNull()
      const lowerCenterX = lowerBadge!.x + lowerBadge!.width / 2
      const lowerCenterY = lowerBadge!.y + lowerBadge!.height / 2
      await page.mouse.move(lowerCenterX, lowerCenterY)
      await page.waitForSelector('[role="tooltip"]', { timeout: 5_000 })

      const lowerGeo = await measurePopoverGeometry()
      expect(lowerGeo).not.toBeNull()
      expect(lowerGeo!.placement).toBe('top')
      assertInsideSurface(lowerGeo!.surface!, lowerGeo!.tooltip, 'lower popover')
      assertInsideSurface(lowerGeo!.surface!, lowerGeo!.summary.box, 'lower summary')
      assertInsideSurface(lowerGeo!.surface!, lowerGeo!.button.box, 'lower locate button')

      const upperGapY = lowerBadge!.y - 3
      await page.mouse.move(lowerCenterX, upperGapY, { steps: 4 })
      const openInUpperGap = await page.evaluate(() => Boolean(document.querySelector('[role="tooltip"]')))
      expect(openInUpperGap).toBe(true)

      const lowerBtn = lowerGeo!.button.box!
      await page.mouse.move(lowerBtn.x + lowerBtn.width / 2, lowerBtn.y + lowerBtn.height / 2, { steps: 10 })
      await page.mouse.click(lowerBtn.x + lowerBtn.width / 2, lowerBtn.y + lowerBtn.height / 2)

      const callsAfterLower = await page.evaluate(() => Reflect.get(window, '__locateCalls') as unknown[])
      expect(callsAfterLower).toHaveLength(2)
      expect(callsAfterLower[1]).toEqual({
        canvasId: testIds.canvasId,
        nodeId: testIds.lowerNodeId,
        author: 'agent',
        sessionId: 'sess-lower',
        callId: 'call-lower-2',
      })
    } finally {
      await browser.close()
      await server.close()
    }
  }, 30_000)
})
