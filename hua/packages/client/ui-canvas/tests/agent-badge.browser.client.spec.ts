// @vitest-environment node
import { loadChromium } from '../../ui-kit/tests/chromium.client.ts'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it } from 'vitest'
import { browserFixture } from './browser-fixture.client.ts'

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
  agentBadge: '助手', planBadge: '计划',
  agentCreated: '由助手创建', agentModified: '由助手修改',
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
    seq: 1, timestamp: 1700000000000,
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

const chromium = loadChromium<BrowserInstance>()

describe.skipIf(!chromium)('AgentBadge Chromium visibility regression', () => {
  it('keeps the icon and summary inside the canvas at different zoom levels and jumps with one click', async () => {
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

      for (const [index, nodeId] of [testIds.defaultNodeId, testIds.lowerNodeId].entries()) {
        const box = await page.evaluate(({ nodeId, scale }) => {
          const node = document.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`)!
          node.style.transformOrigin = 'top left'
          node.style.transform = `scale(${scale})`
          const badge = node.querySelector('button[data-author]')!
          const rect = badge.getBoundingClientRect()
          const card = node.getBoundingClientRect()
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
            inside: rect.top >= card.top && rect.right <= card.right && !badge.textContent }
        }, { nodeId, scale: index ? 0.55 : 1.2 })
        expect(box.inside).toBe(true)
        await page.mouse.move(box.x, box.y)
        await page.waitForSelector('[role="tooltip"]', { timeout: 5000 })
        const tip = await page.evaluate(() => {
          const tooltip = document.querySelector('[role="tooltip"]')!
          const rect = tooltip.getBoundingClientRect()
          const bounds = document.querySelector('[data-canvas-surface]')!.getBoundingClientRect()
          return { text: tooltip.textContent, inside: rect.top >= bounds.top && rect.left >= bounds.left
            && rect.bottom <= bounds.bottom && rect.right <= bounds.right }
        })
        expect(tip.inside).toBe(true)
        expect(tip.text).toMatch(/^由助手创建 · /)
        expect(tip.text).not.toMatch(/sess-|call-/)
        await page.mouse.click(box.x, box.y)
      }
      const calls = await page.evaluate(() => Reflect.get(window, '__locateCalls') as unknown[])
      expect(calls).toEqual([
        { canvasId: testIds.canvasId, nodeId: testIds.defaultNodeId, author: 'agent', sessionId: 'sess-default', callId: 'call-default-1' },
        { canvasId: testIds.canvasId, nodeId: testIds.lowerNodeId, author: 'agent', sessionId: 'sess-lower', callId: 'call-lower-2' },
      ])
    } finally {
      await browser.close()
      await server.close()
    }
  }, 30_000)
})
