// @vitest-environment node
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createServer, type Plugin } from 'vite'
import tsconfigPaths from 'vite-tsconfig-paths'
import { describe, expect, it } from 'vitest'
import { browserFixture } from './browser-fixture.client.ts'

interface BrowserPage {
  on?(event: 'pageerror' | 'console', listener: (arg: unknown) => void): void
  goto(url: string, options?: { waitUntil?: string }): Promise<unknown>
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>
  click(selector: string, options?: { button?: 'left' | 'right'; modifiers?: ('Shift' | 'Control' | 'Meta')[] }): Promise<void>
  keyboard: {
    down(key: string): Promise<void>
    up(key: string): Promise<void>
  }
  screenshot(options?: { path?: string; fullPage?: boolean }): Promise<Buffer>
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

const VIRTUAL_ENTRY_ID = '/@hua-node-reference-fixture.ts'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-node-reference-fixture.ts'

function fixturePlugin(repoRoot: string): Plugin {
  const surfacePath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/surface.tsx')
  const nodeRefPath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/node-reference.tsx')
  const entrySource = `
import React, { useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { newCanvasId, newNodeId } from '@hua/ids'
import { Surface } from ${JSON.stringify(surfacePath)}
import {
  CanvasNodeReference,
  createCanvasNodeTriggerSource,
  extractCanvasNodeMentions,
  formatCanvasNodeMention,
} from ${JSON.stringify(nodeRefPath)}

const h = React.createElement

const dict = {
  preview: '节点预览', add: '添加文本', title: '文本', fit: '适应视图',
  loading: '正在打开画布…', empty: '添加文本节点以开始创作。',
  offline: '画布连接已断开。', retry: '重新连接', failed: '无法保存更改。',
  input: '新节点文本', zoomIn: '放大', zoomOut: '缩小',
  agentBadge: 'Agent', planBadge: '计划',
  sendToAgent: '交给 Agent', mentionThisOnly: '仅 @ 引用此节点',
  nodeContextMenu: '节点操作', selectionActions: '选中节点操作',
  selectedCount: '个已选节点',
  referenceFailed: '无法将节点引用插入对话输入框。',
  close: '关闭',
}

const doc = new Y.Doc()
function addNode(id, title, text, x, y) {
  const node = new Y.Map()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', 'person')
  const data = new Y.Map()
  node.set('data', data)
  data.set('nodeType', 'text')
  data.set('title', title)
  data.set('text', new Y.Text(text))
  const frame = new Y.Map()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y })
}

const canvasId = newCanvasId()
const nodeA = newNodeId()
const nodeB = newNodeId()
window.__testIds = { canvasId, nodeA, nodeB }
addNode(nodeA, '开场分镜', '雨夜霓虹街道全景，镜头缓缓推进。', 20, 30)
addNode(nodeB, '雨夜特写', '主角撑伞回眸，雨水反光细节。', 340, 30)
const update = Y.encodeStateAsUpdate(doc)
const triggerSource = createCanvasNodeTriggerSource()
const images = {
  async models() { return [] },
  async run() { throw new Error('unused') },
  async read() { throw new Error('unused') },
}

function renderMessageWithRefs(text) {
  const matches = extractCanvasNodeMentions(text)
  if (!matches.length) return text
  const parts = []
  let cursor = 0
  for (const m of matches) {
    if (m.start > cursor) parts.push(text.slice(cursor, m.start))
    parts.push(
      h(CanvasNodeReference, {
        key: m.start,
        node: { id: 'canvasNode', start: m.start, end: m.end, data: { nodeId: m.nodeId, title: m.title } },
        raw: m.raw,
        interactive: true,
        sessionId: 'sess-browser',
        useContextMenu: () => ({ getTriggerProps: () => ({}) }),
      }),
    )
    cursor = m.end
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

function App() {
  const [collapsed, setCollapsed] = useState(true)
  const [chips, setChips] = useState([])
  const [draftText, setDraftText] = useState('')
  const [messages, setMessages] = useState([])
  const collapsedRef = useRef(true)
  collapsedRef.current = collapsed
  const inputRef = useRef(null)

  const actions = useMemo(() => ({
    changed() {},
    async snapshot() { return { ok: true, value: { seq: 1, update } } },
    follow() {
      return {
        send() {},
        dispose() {},
        end() {},
        async *[Symbol.asyncIterator]() { await new Promise(() => {}) },
      }
    },
    async edit() { return { ok: true, value: 2 } },
    onReset() { return () => {} },
    async referenceNodes(request) {
      const wasCollapsed = collapsedRef.current
      setCollapsed(false)
      const nextChips = request.nodes.map(item => item.reference ?? {
        source: 'canvasNode',
        ref: formatCanvasNodeMention(item),
        label: item.title,
        clipboardText: formatCanvasNodeMention(item),
      })
      setChips(prev => [...prev, ...nextChips])
      requestAnimationFrame(() => { inputRef.current?.focus() })
      return { ok: true, count: nextChips.length, expanded: wasCollapsed }
    },
  }), [])

  const send = async (event) => {
    event.preventDefault()
    const controller = new AbortController()
    const serialized = await Promise.all(chips.map(c => triggerSource.codec.serialize(c.ref, controller.signal)))
    const combined = [...serialized, draftText.trim()].filter(Boolean).join(' ')
    if (!combined) return
    setMessages(prev => [...prev, combined])
    setChips([])
    setDraftText('')
  }

  return h(
    'div',
    { style: { display: 'flex', width: '100vw', height: '100vh', background: 'var(--dsw-alias-bg-base)' } },
    h(
      'div',
      { style: { position: 'relative', flex: 1, minWidth: 0 } },
      h(Surface, {
        canvasId,
        actions,
        images,
        t: key => dict[key] ?? key,
      }),
    ),
    !collapsed
      ? h(
        'aside',
        {
          'data-testid': 'conversation-sidebar',
          style: {
            width: 340,
            borderInlineStart: '1px solid var(--dsw-alias-border-l3)',
            display: 'flex',
            flexDirection: 'column',
            padding: 14,
            gap: 12,
            background: 'var(--dsw-alias-bg-base)',
          },
        },
        h('header', { style: { fontWeight: 600, fontSize: 14 } }, '主会话 · Agent 对话'),
        h(
          'div',
          { 'data-testid': 'messages', style: { flex: 1, display: 'flex', flexDirection: 'column', gap: 10, overflow: 'auto' } },
          messages.map((msg, idx) => h(
            'div',
            {
              key: idx,
              'data-testid': 'sent-message',
              style: {
                padding: '8px 10px',
                borderRadius: 10,
                background: 'var(--dsw-alias-bg-layer-2)',
                fontSize: 13,
                lineHeight: 1.5,
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 4,
              },
            },
            renderMessageWithRefs(msg),
          )),
        ),
        h(
          'form',
          {
            onSubmit: send,
            style: { display: 'flex', flexDirection: 'column', gap: 8, border: '1px solid var(--dsw-alias-border-l3)', borderRadius: 10, padding: 10 },
          },
          h(
            'div',
            { 'data-testid': 'composer-chips', style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
            chips.map((chip, idx) => h(
              'span',
              {
                key: idx,
                'data-composer-chip': chip.ref,
                style: {
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '2px 7px',
                  borderRadius: 6,
                  fontSize: 12,
                  fontWeight: 500,
                  background: 'color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent)',
                  color: 'var(--dsw-alias-brand-primary)',
                  border: '1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent)',
                },
              },
              '@' + chip.label,
            )),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 6 } },
            h('input', {
              ref: inputRef,
              'data-testid': 'composer-input',
              value: draftText,
              onChange: e => setDraftText(e.currentTarget.value),
              placeholder: '输入指令给 Agent…',
              style: { flex: 1, border: '1px solid var(--dsw-alias-border-l3)', borderRadius: 8, padding: '6px 8px', fontSize: 13 },
            }),
            h(
              'button',
              {
                type: 'submit',
                'data-testid': 'composer-send',
                style: { padding: '6px 12px', borderRadius: 8, border: 0, background: 'var(--dsw-alias-button-primary-fill)', color: 'var(--dsw-alias-label-primary-foreground)', fontWeight: 600, cursor: 'pointer' },
              },
              '发送',
            ),
          ),
        ),
      )
      : null,
  )
}

createRoot(document.getElementById('root')).render(h(App))
`
  return {
    name: 'hua-node-reference-fixture',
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
        if (req.url === '/' || req.url === '/index.html') {
          const rawHtml = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  :root {
    --dsw-alias-bg-base: #ffffff;
    --dsw-alias-bg-layer-2: #f4f6f9;
    --dsw-alias-bg-overlay: #ffffff;
    --dsw-alias-border-l3: #d8dee6;
    --dsw-alias-border-selected: #2563eb;
    --dsw-alias-label-primary: #111827;
    --dsw-alias-label-secondary: #4b5563;
    --dsw-alias-label-caption: #6b7280;
    --dsw-alias-label-primary-foreground: #ffffff;
    --dsw-alias-brand-primary: #2563eb;
    --dsw-alias-brand-text: #1d4ed8;
    --dsw-alias-button-primary-fill: #2563eb;
    --dsw-alias-interactive-bg-hover: #eef2f7;
    --dsw-alias-state-error-primary: #dc2626;
  }
  html, body, #root { margin: 0; padding: 0; width: 100%; height: 100%; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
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

describe('canvas node @ reference browser flow', () => {
  it.skipIf(!chromium)('auto-expands sidebar on right-click @ mention, supports multi-node selection bar, and captures screenshot', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-canvas')
    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      plugins: [browserFixture('node-reference'), tsconfigPaths({ projects: [resolve(repoRoot, 'tsconfig.base.json')] }), fixturePlugin(repoRoot)],
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
    })
    await server.listen()
    const address = server.httpServer?.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const url = `http://127.0.0.1:${port}/`

    const browser = await chromium!.launch({ headless: true })
    try {
      const page = await browser.newPage({ viewport: { width: 1120, height: 640 } })
      const errors: string[] = []
      page.on?.('pageerror', err => { errors.push(String(err)) })

      await page.goto(url, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-node-id]', { timeout: 10000 })

      // Sidebar starts collapsed
      expect(await page.evaluate(() => document.querySelector('[data-testid="conversation-sidebar"]') === null)).toBe(true)

      const ids = await page.evaluate(() => Reflect.get(window, '__testIds') as { nodeA: string; nodeB: string })

      // 1. Right-click node A -> open context menu -> click "交给 Agent" -> sidebar auto-expands & composer focused
      await page.click(`[data-node-id="${ids.nodeA}"]`, { button: 'right' })
      await page.waitForSelector('[data-canvas-node-menu="true"]', { timeout: 5000 })
      await page.click('[data-canvas-node-menu="true"] [data-action="reference-single"]')
      await page.waitForSelector('[data-testid="conversation-sidebar"]', { timeout: 5000 })

      const afterFirst = await page.evaluate((idA: string) => {
        const chips = Array.from(document.querySelectorAll('[data-composer-chip]')).map(el => el.getAttribute('data-composer-chip'))
        const focused = document.activeElement?.getAttribute('data-testid')
        return { chips, focused, hasA: chips.some(c => c?.includes(idA)) }
      }, ids.nodeA)
      expect(afterFirst.hasA).toBe(true)
      expect(afterFirst.focused).toBe('composer-input')

      // Send the first message and verify Session-log reconstruction renders CanvasNodeReference chip
      await page.click('[data-testid="composer-send"]')
      await page.waitForSelector('[data-testid="sent-message"] [data-canvas-node-ref]', { timeout: 5000 })

      // 2. Multi-select node A + node B -> selection floating bar shows 2 nodes -> click "交给 Agent"
      await page.click(`[data-node-id="${ids.nodeA}"]`)
      await page.keyboard.down('Shift')
      await page.click(`[data-node-id="${ids.nodeB}"]`)
      await page.keyboard.up('Shift')
      await page.waitForSelector('[data-canvas-selection-bar="true"][data-selected-count="2"]', { timeout: 5000 })
      await page.click('[data-canvas-selection-bar="true"] [data-action="reference-agent"]')

      const multiChips = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[data-composer-chip]')).map(el => el.getAttribute('data-composer-chip')),
      )
      expect(multiChips).toEqual([
        `@[开场分镜](node:${ids.nodeA})`,
        `@[雨夜特写](node:${ids.nodeB})`,
      ])

      // Open context menu on multi-selected node B to capture visual screenshot showing all elements
      await page.click(`[data-node-id="${ids.nodeB}"]`, { button: 'right' })
      await page.waitForSelector('[data-canvas-node-menu="true"]', { timeout: 5000 })
      const screenshotPath = resolve(repoRoot, 'hua/packages/client/ui-canvas/tests/node-reference-light.png')
      await page.screenshot({ path: screenshotPath })
      expect(existsSync(screenshotPath)).toBe(true)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
      await server.close()
    }
  }, 30000)
})
