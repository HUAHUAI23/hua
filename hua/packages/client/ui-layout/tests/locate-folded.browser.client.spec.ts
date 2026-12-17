// @vitest-environment node
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it } from 'vitest'

interface BrowserPage {
  on?(event: 'pageerror' | 'console', listener: (arg: unknown) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>
  waitForFunction<A = void>(fn: (arg: A) => unknown, arg?: A, options?: { timeout?: number }): Promise<unknown>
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

const VIRTUAL_ENTRY_ID = '/@hua-locate-folded-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-locate-folded-fixture.tsx'

function fixturePlugin(repoRoot: string): Plugin {
  const panelPath = resolve(repoRoot, 'hua/packages/client/ui-layout/src/client/panel.tsx')
  const surfacePath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/surface.tsx')
  const searchableHiddenPath = resolve(repoRoot, 'packages/client/ui-chat/src/client/chat/searchable-hidden.ts')

  const entrySource = `
import React, { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { newCanvasId, newNodeId } from '@hua/ids'
import { CanvasHome } from ${JSON.stringify(panelPath)}
import { Surface } from ${JSON.stringify(surfacePath)}
import { useSearchableHidden } from ${JSON.stringify(searchableHiddenPath)}

const canvasDict = {
  home: '你的画布', newCanvas: '新建画布', title: '画布', loading: '加载中…',
  empty: '暂无画布', open: '打开', expand: '展开对话', collapse: '收起对话',
  restore: '恢复分栏', canvasFull: '画布全屏', conversation: '对话',
  resize: '调整对话宽度', dock: '停靠', float: '浮动', fullscreen: '全屏',
  message: '输入消息', send: '发送', retry: '重试',
  error: '加载失败', createError: '创建失败', sessionError: '会话失败',
  sendError: '发送失败', saveError: '保存失败',
}

const surfaceDict = {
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

const canvasId = newCanvasId()
const sessionId = 'sess-folded-browser'
const foldedNodeId = newNodeId()
const stuckNodeId = newNodeId()

const doc = new Y.Doc()
function addNode(id, title, text, x, y, callId) {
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

addNode(foldedNodeId, '折叠历史节点', '来自已完成折叠轮次的工具调用', 40, 40, 'call-folded-1')
addNode(stuckNodeId, '不可展开节点', '位于无展开机制容器中的节点', 40, 260, 'call-stuck-hidden')

const update = Y.encodeStateAsUpdate(doc)

let locateHandler = null
const locateResults = []
window.__locateResults = locateResults

const surfaceActions = {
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
    const result = locateHandler ? await locateHandler(target) : { ok: false, reason: 'no-handler' }
    locateResults.push({ target, result })
    return result
  },
}

const images = {
  async models() { return [] },
  async run() { throw new Error('unused') },
  async read() { throw new Error('unused') },
}

const panelActions = {
  onNavigate() { return () => {} },
  onLocateConversation(listener) {
    locateHandler = listener
    return () => { if (locateHandler === listener) locateHandler = null }
  },
  onReset() { return () => {} },
  async listCanvases() {
    return {
      views: [{ canvasId, width: 380, mode: 'docked' }],
      items: [{ id: canvasId, title: '折叠定位回归画布', sessionId, createdAt: 0, updatedAt: 0 }],
    }
  },
  async saveView() {},
  async createCanvas() { return { id: canvasId } },
  async ensureMainSession() { return { sessionId } },
  retain(target) {
    return {
      sessionId: target,
      ready: Promise.resolve({
        session: {
          getSnapshot: () => ({ hasMore: false, historyLoadStatus: 'idle' }),
        },
      }),
      release() {},
    }
  },
  openConversation() {},
}

function FoldedChatConversation() {
  const [turnOpen, setTurnOpen] = useState(false)
  const [groupOpen, setGroupOpen] = useState(false)
  const revealTurn = useCallback(() => { setTurnOpen(true) }, [])
  const revealGroup = useCallback(() => { setGroupOpen(true) }, [])
  useEffect(() => {
    if (!turnOpen) setGroupOpen(false)
  }, [turnOpen])
  const outerRef = useSearchableHidden(!turnOpen, revealTurn)
  const innerRef = useSearchableHidden(!groupOpen, revealGroup)

  return React.createElement(
    'div',
    {
      'data-testid': 'chat-scrollport',
      style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '12px', boxSizing: 'border-box' },
    },
    React.createElement(
      'div',
      { style: { height: '720px', background: '#f8fafc', border: '1px solid #e2e8f0', padding: '12px', marginBottom: '12px' } },
      '前置对话内容（将目标工具调用推到滚动区下方）',
    ),
    React.createElement(
      'div',
      { ref: outerRef, 'data-testid': 'outer-turn' },
      React.createElement(
        'div',
        { ref: innerRef, 'data-testid': 'inner-group' },
        React.createElement(
          'div',
          {
            'data-chat-call-id': 'call-folded-1',
            style: { padding: '12px', background: '#eff6ff', border: '1px solid #93c5fd', borderRadius: '6px' },
          },
          '已完成轮次中的历史工具调用',
        ),
      ),
    ),
    React.createElement(
      'div',
      {
        ref: el => { if (el) el.setAttribute('hidden', 'until-found') },
        'data-testid': 'stuck-container',
      },
      React.createElement(
        'div',
        { 'data-chat-call-id': 'call-stuck-hidden', style: { padding: '12px' } },
        '无法展开的隐藏工具调用',
      ),
    ),
  )
}

function SessionProvider({ children }) {
  return React.createElement(React.Fragment, null, children)
}

function renderSlot(name, slotProps) {
  if (name === 'hua.canvas.surface') {
    return React.createElement(Surface, {
      canvasId: slotProps.canvasId,
      actions: surfaceActions,
      images,
      t: key => surfaceDict[key] ?? key,
    })
  }
  if (name === 'hua.canvas.conversation') {
    return React.createElement(FoldedChatConversation)
  }
  return null
}

createRoot(document.getElementById('root')).render(
  React.createElement(
    'div',
    { style: { width: '1100px', height: '640px', display: 'flex' } },
    React.createElement(CanvasHome, {
      actions: panelActions,
      t: key => canvasDict[key] ?? key,
      SessionProvider,
      renderSlot,
    }),
  ),
)
`

  return {
    name: 'hua-locate-folded-browser-fixture',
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
      html, body, #root { margin: 0; padding: 0; width: 100%; height: 100%; }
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

describe('CanvasHome folded conversation locate Chromium regression', () => {
  it.skipIf(!chromium)('reveals nested useSearchableHidden turn/group containers into visible scrollport and reports failure when unrevealable', async () => {
    const repoRoot = process.cwd()
    // Use ui-canvas as Vite root so virtual entry resolves react-dom, yjs, and @xyflow/react alongside ui-layout.
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-canvas')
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
    try {
      const page = await browser.newPage({ viewport: { width: 1100, height: 640 } })
      const pageErrors: string[] = []
      const consoleErrors: string[] = []
      page.on?.('pageerror', error => { pageErrors.push(String(error)) })
      page.on?.('console', msg => {
        const entry = msg as { type?: () => string; text?: () => string }
        if (entry.type?.() === 'error') consoleErrors.push(entry.text?.() ?? '')
      })
      await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: 'networkidle' })

      // Open the canvas from CanvasHome
      try {
        await page.waitForSelector('button', { timeout: 10_000 })
      } catch (error) {
        const diag = await page.evaluate(() => {
          const overlay = document.querySelector('vite-error-overlay')
          const overlayText = overlay?.shadowRoot?.textContent?.trim() ?? ''
          return { overlayText: overlayText.slice(0, 600), body: document.body.innerHTML.slice(0, 300) }
        })
        throw new Error(`Timed out waiting for CanvasHome. Page errors: ${pageErrors.join(' | ')} | Console errors: ${consoleErrors.join(' | ')} | Overlay: ${diag.overlayText} | Body: ${diag.body}`, { cause: error })
      }
      const openBtnBox = await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('button')).find(el => el.textContent?.includes('折叠定位回归画布'))
        if (!btn) return null
        const r = btn.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })
      expect(openBtnBox, `Page errors: ${pageErrors.join(' | ')}`).not.toBeNull()
      await page.mouse.click(openBtnBox!.x, openBtnBox!.y)

      await page.waitForSelector('article[data-agent-origin="agent"] button', { timeout: 10_000 })
      await page.waitForSelector('[data-testid="chat-scrollport"]', { timeout: 10_000 })

      // Confirm target starts folded inside both hidden="until-found" containers
      const beforeState = await page.evaluate(() => {
        const outer = document.querySelector('[data-testid="outer-turn"]')
        const inner = document.querySelector('[data-testid="inner-group"]')
        const target = document.querySelector('[data-chat-call-id="call-folded-1"]') as HTMLElement | null
        return {
          outerHidden: outer?.getAttribute('hidden') ?? null,
          innerHidden: inner?.getAttribute('hidden') ?? null,
          visible: target?.checkVisibility?.({ checkVisibilityCSS: true }) ?? null,
        }
      })
      expect(beforeState).toEqual({ outerHidden: 'until-found', innerHidden: 'until-found', visible: false })

      const hoverAndClickLocate = async (nodeTitle: string) => {
        const badgeBox = await page.evaluate((title: string) => {
          const articles = Array.from(document.querySelectorAll('article[data-agent-origin="agent"]'))
          const article = articles.find(el => el.textContent?.includes(title))
          const badge = article?.querySelector('button')
          if (!badge) return null
          const r = badge.getBoundingClientRect()
          return { x: r.left, y: r.top, width: r.width, height: r.height }
        }, nodeTitle)
        expect(badgeBox).not.toBeNull()
        await page.mouse.move(badgeBox!.x + badgeBox!.width / 2, badgeBox!.y + badgeBox!.height / 2)
        await page.waitForSelector('[role="tooltip"] button', { timeout: 5_000 })
        const btnBox = await page.evaluate(() => {
          const btn = document.querySelector('[role="tooltip"] button')
          if (!btn) return null
          const r = btn.getBoundingClientRect()
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
        })
        expect(btnBox).not.toBeNull()
        await page.mouse.move(btnBox!.x, btnBox!.y, { steps: 10 })
        await page.mouse.click(btnBox!.x, btnBox!.y)
      }

      // 1. Click locate on the folded historical tool call node
      await hoverAndClickLocate('折叠历史节点')
      await page.waitForFunction(() => {
        const results = Reflect.get(window, '__locateResults') as unknown[] | undefined
        return Array.isArray(results) && results.length >= 1
      }, undefined, { timeout: 5_000 })

      // Wait until smooth scroll lands target inside the conversation viewport
      await page.waitForFunction(() => {
        const scrollport = document.querySelector('[data-testid="chat-scrollport"]')
        const target = document.querySelector('[data-chat-call-id="call-folded-1"]') as HTMLElement | null
        if (!scrollport || !target) return false
        const portRect = scrollport.getBoundingClientRect()
        const targetRect = target.getBoundingClientRect()
        return targetRect.height > 0 && targetRect.top >= portRect.top && targetRect.bottom <= portRect.bottom
      }, undefined, { timeout: 5_000 })

      const afterFolded = await page.evaluate(() => {
        const results = Reflect.get(window, '__locateResults') as { result: unknown }[]
        const outer = document.querySelector('[data-testid="outer-turn"]')
        const inner = document.querySelector('[data-testid="inner-group"]')
        const scrollport = document.querySelector('[data-testid="chat-scrollport"]')
        const target = document.querySelector('[data-chat-call-id="call-folded-1"]') as HTMLElement | null
        const portRect = scrollport?.getBoundingClientRect()
        const targetRect = target?.getBoundingClientRect()
        const hit = targetRect
          ? document.elementFromPoint(targetRect.left + targetRect.width / 2, targetRect.top + targetRect.height / 2)
          : null
        return {
          result: results[0]?.result ?? null,
          outerHasHidden: outer?.hasAttribute('hidden') ?? true,
          innerHasHidden: inner?.hasAttribute('hidden') ?? true,
          locatedAttr: target?.getAttribute('data-conversation-located') ?? null,
          visible: target?.checkVisibility?.({ checkVisibilityCSS: true }) ?? false,
          inScrollport: Boolean(
            portRect && targetRect && targetRect.width > 0 && targetRect.height > 0
            && targetRect.top >= portRect.top && targetRect.bottom <= portRect.bottom
            && targetRect.left >= portRect.left && targetRect.right <= portRect.right,
          ),
          hitMatchesTarget: Boolean(target && hit && (hit === target || target.contains(hit))),
        }
      })

      expect(afterFolded).toEqual({
        result: { ok: true },
        outerHasHidden: false,
        innerHasHidden: false,
        locatedAttr: 'true',
        visible: true,
        inScrollport: true,
        hitMatchesTarget: true,
      })

      // 2. Click locate on the unrevealable hidden node: must report failure and keep error feedback
      await page.mouse.move(5, 5)
      await hoverAndClickLocate('不可展开节点')
      await page.waitForFunction(() => {
        const results = Reflect.get(window, '__locateResults') as unknown[] | undefined
        return Array.isArray(results) && results.length >= 2
      }, undefined, { timeout: 5_000 })

      const afterStuck = await page.evaluate(() => {
        const results = Reflect.get(window, '__locateResults') as { result: unknown }[]
        const target = document.querySelector('[data-chat-call-id="call-stuck-hidden"]') as HTMLElement | null
        const status = document.querySelector('[role="tooltip"] [role="status"]')
        return {
          result: results[1]?.result ?? null,
          locatedAttr: target?.getAttribute('data-conversation-located') ?? null,
          visible: target?.checkVisibility?.({ checkVisibilityCSS: true }) ?? null,
          statusText: status?.textContent?.trim() ?? '',
        }
      })

      expect(afterStuck).toEqual({
        result: { ok: false, reason: 'not-found' },
        locatedAttr: null,
        visible: false,
        statusText: '未在对话中找到对应消息。',
      })
    } finally {
      await browser.close()
      await server.close()
    }
  }, 30_000)
})
