// @vitest-environment node
import { mkdirSync } from 'node:fs'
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
  waitForFunction(predicate: () => boolean): Promise<unknown>
  click(selector: string): Promise<void>
  screenshot(options?: { path?: string; fullPage?: boolean }): Promise<Buffer>
  evaluate<R, A = void>(fn: (arg: A) => R, arg?: A): Promise<R>
}

interface BrowserInstance {
  newPage(options?: { viewport?: { width: number; height: number } }): Promise<BrowserPage>
  close(): Promise<void>
}

const VIRTUAL_ENTRY_ID = '/@hua-version-gallery-fixture.ts'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-version-gallery-fixture.ts'

function fixturePlugin(repoRoot: string): Plugin {
  const surfacePath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/surface.tsx')
  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { Surface } from ${JSON.stringify(surfacePath)}

import { installIconSprite } from ${JSON.stringify(resolve(repoRoot, 'packages/client/ui-theme/src/client/icon-sprite.ts'))}

installIconSprite({ effect: run => { run() }, on() {} }, undefined)
const dict = {
  prompt: '提示词', model: '模型', run: '运行', cancel: '取消', newNode: '新建节点',
  agentEditing: innerWidth === 1440 ? '助手正在改' : 'Assistant editing',
  annotateImage: '标注', cropImage: '裁切', versions: '版本', selectVersion: '切换到', downloadMedia: '下载', planBadge: '计划',
  upload: '上传', assetPicker: '资产', imageEmpty: '未选择输出', synced: '已同步',
  image: '生成图片', addLocalUpload: '本地上传', succeeded: '已完成', viewHistory: '任务历史',
}

async function imageDataUrl(label, bg1, bg2, mime) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200">'
    + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
    + '<stop offset="0%" stop-color="' + bg1 + '"/>'
    + '<stop offset="100%" stop-color="' + bg2 + '"/>'
    + '</linearGradient></defs>'
    + '<rect width="320" height="200" fill="url(#g)"/>'
    + '<circle cx="248" cy="58" r="24" fill="#fff" opacity=".2"/>'
    + '<path d="M0 151 90 92 169 147 236 103 320 149V200H0Z" fill="#000" opacity=".28"/>'
    + '<path d="M0 172 105 132 196 170 320 132V200H0Z" fill="#000" opacity=".36"/>'
    + '<text x="16" y="178" fill="#fff" font-family="sans-serif" font-size="12">' + label + '</text>'
    + '</svg>'
  const image = new Image()
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  canvas.getContext('2d').drawImage(image, 0, 0)
  return canvas.toDataURL(mime)
}

const nodeId = newNodeId()
const pendingId = newNodeId()
const t1 = newGenTaskId()
const t2 = newGenTaskId()
const m1 = newMediaObjectId()
const m2 = newMediaObjectId()
const thumbs = {
  [m1]: await imageDataUrl('清晨庭院 · 薄雾', '#315265', '#10171e', 'image/png'),
  [m2]: await imageDataUrl('清晨庭院 · 晨光', '#774646', '#201418', 'image/webp'),
}

const doc = new Y.Doc()
const model = { kind: 'image', key: 'image/test/model', displayName: 'Gemini 3.1 Flash Image',
  hasConnection: true, ui: { defaults: { size: '16:9' }, fields: [
    { key: 'size', label: '尺寸', kind: 'select', section: 'basic', defaultValue: '16:9',
      options: [{ label: '16:9 · 1K', value: '16:9' }, { label: '1:1 · 1K', value: '1:1' }] },
  ] } }
function addNode(id, title, x, versions) {
  const node = new Y.Map()
  doc.getMap('nodes').set(id, node)
  node.set('id', id)
  node.set('createdBy', 'plan')
  const data = new Y.Map()
  node.set('data', data)
  data.set('nodeType', 'image_generation')
  data.set('title', title)
  data.set('prompt', new Y.Text('清晨薄雾中的中式庭院，青石板路泛着露水，柔和自然光，电影构图'))
  data.set('model', model.key)
  data.set('params', {})
  data.set('mediaSlots', {})
  data.set('mediaView', { versions })
  const frame = new Y.Map()
  doc.getMap('nodeFrames').set(id, frame)
  frame.set('position', { x, y: 150 })
  frame.set('size', { width: 390, height: 220 })
  doc.getMap('nodeAttributions').set(id, { author: 'plan', action: 'created', seq: 1, planRunId: 'plan-1' })
  return data
}
const data = addNode(nodeId, '清晨庭院 1.5.jpg', 0, [{ taskId: t1, mediaIds: [m1] }, { taskId: t2, mediaIds: [m2] }])
addNode(pendingId, '下一镜', 460, [])
let seq = 1
let sendFrame
const actions = {
  onAgentEdits(listener) {
    const start = () => listener([nodeId])
    window.addEventListener('start-edit', start)
    return () => window.removeEventListener('start-edit', start)
  },
  changed() {},
  snapshot: async () => ({ ok: true, value: { seq, update: Y.encodeStateAsUpdate(doc) } }),
  follow: () => ({
    send() {},
    dispose() { sendFrame?.(null) },
    async *[Symbol.asyncIterator]() {
      while (true) {
        const frame = await new Promise(resolve => { sendFrame = resolve })
        if (!frame) return
        yield frame
      }
    },
  }),
  onReset: () => () => {},
}
const flows = {
  run() {}, cancel() {},
  async selectOutput({ selected }) {
    const before = Y.encodeStateVector(doc)
    data.set('mediaView', { ...data.get('mediaView'), selected })
    const update = btoa(String.fromCharCode(...Y.encodeStateAsUpdate(doc, before)))
    sendFrame({ seq: ++seq, update })
  },
}
const runtime = { status: 'succeeded', runId: 'run-1' }
createRoot(document.getElementById('root')).render(React.createElement(Surface, {
  canvasId: newCanvasId(), actions, images: { models: async () => [] }, models: [model], flows, generation: { annotateImage() {}, cropImage() {} },
  onChangeNode() {}, getRuntime: id => id === nodeId ? runtime : undefined,
  urlFor: id => thumbs[id], t: key => dict[key] ?? key,
}))
`

  const themeHtml = (theme: 'light' | 'dark') => {
    const vars = theme === 'dark'
      ? `
        --dsw-alias-bg-base: #15171c;
        --dsw-alias-bg-layer-2: #1f2229;
        --dsw-alias-bg-overlay: #1a1d24;
        --dsw-alias-bg-mask-photo: rgba(0, 0, 0, 0.82);
        --dsw-alias-border-l3: #2e3440;
        --dsw-alias-label-primary: #eef2f7;
        --dsw-alias-label-secondary: #a7b1c2;
        --dsw-alias-label-caption: #7b8496;
        --dsw-alias-label-primary-foreground: #ffffff;
        --dsw-alias-button-primary-fill: #4f7cff;
        --dsw-alias-brand-text: #8ab0ff;
        --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
        --dsw-alias-state-error-primary: #f87171;
      `
      : `
        --dsw-alias-bg-base: #ffffff;
        --dsw-alias-bg-layer-2: #f4f6f9;
        --dsw-alias-bg-overlay: #ffffff;
        --dsw-alias-bg-mask-photo: rgba(15, 23, 42, 0.78);
        --dsw-alias-border-l3: #dce1ea;
        --dsw-alias-label-primary: #161b26;
        --dsw-alias-label-secondary: #4b5563;
        --dsw-alias-label-caption: #6b7280;
        --dsw-alias-label-primary-foreground: #ffffff;
        --dsw-alias-button-primary-fill: #2563eb;
        --dsw-alias-brand-text: #1d4ed8;
        --dsw-alias-interactive-bg-hover: rgba(15, 23, 42, 0.06);
        --dsw-alias-state-error-primary: #dc2626;
      `
    return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      :root { color-scheme: ${theme}; ${vars} font-family: system-ui, -apple-system, sans-serif; }
      body { margin: 0; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${VIRTUAL_ENTRY_ID}"></script>
  </body>
</html>`
  }

  return {
    name: 'hua-version-gallery-fixture',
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
        if (req.url === '/light' || req.url === '/dark') {
          const rawHtml = themeHtml(req.url === '/dark' ? 'dark' : 'light')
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

describe.skipIf(!chromium)('VersionGallery browser verification', () => {
  it('switches across tasks and downloads the selected result from the toolbar', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-canvas')
    const screenshotDir = resolve(repoRoot, 'hua/packages/client/ui-canvas/tests/__screenshots__')
    mkdirSync(screenshotDir, { recursive: true })

    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      plugins: [browserFixture('version-gallery'), tsconfigPaths({ projects: [resolve(repoRoot, 'tsconfig.base.json')] }), fixturePlugin(repoRoot)],
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
    })
    await server.listen()
    const address = server.httpServer?.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const baseUrl = `http://127.0.0.1:${port}`

    const browser = await chromium!.launch({ headless: true })
    try {
      const errors: string[] = []
      for (const width of [1440, 1024]) {
        const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 900 : 677 } })
        page.on?.('pageerror', err => { errors.push(String(err)) })
        for (const theme of ['light', 'dark']) {
          await page.goto(`${baseUrl}/${theme}`, { waitUntil: 'networkidle' })
          const card = 'article[aria-label="清晨庭院 1.5.jpg"]'
          await page.waitForSelector(card, { timeout: 10000 })
          expect(await page.evaluate(() => document.querySelectorAll('a[download]').length)).toBe(0)
          await page.click(card)
          await page.waitForSelector('[data-testid="generation-composer"]')
          await page.waitForSelector('[data-node-toolbar] a[download]')
          await page.waitForSelector('[data-node-toolbar] button[aria-label="标注"]')
          const original = await page.evaluate(() => document.querySelector('a[download]')?.getAttribute('href'))
          expect(await page.evaluate(() => document.querySelector('a[download]')?.getAttribute('download'))).toBe('清晨庭院 1.5.webp')
          await page.click('button[aria-label="切换到 v1"]')
          await page.waitForSelector('a[download="清晨庭院 1.5.png"]', { timeout: 5000 })
          await page.waitForSelector('button[aria-label="切换到 v1"][aria-pressed=true]')
          await page.waitForFunction(() => {
            const dock = document.querySelector('[data-canvas-dock][data-passive="false"]')
            return Boolean(dock && getComputedStyle(dock).opacity === '1')
          })
          const state = await page.evaluate(() => {
            const strip = document.querySelector('[data-testid="node-version-gallery"]')!
            const dock = document.querySelector('[data-canvas-dock]')!
            return {
              href: document.querySelector('a[download]')?.getAttribute('href'),
              src: document.querySelector('article[aria-label="清晨庭院 1.5.jpg"] img')?.getAttribute('src'),
              overlap: strip.getBoundingClientRect().bottom > dock.getBoundingClientRect().top,
              inDock: dock.contains(strip),
              plans: document.querySelectorAll('button[data-author="plan"]').length,
              completed: document.body.innerText.includes('已完成'),
            }
          })
          expect(state.href).not.toBe(original)
          expect(state.href).toBe(state.src)
          expect(state).toMatchObject({ overlap: false, inDock: false, plans: 1, completed: false })
          const name = width === 1440 ? 'version-gallery' : 'version-gallery-1024'
          await page.evaluate(() => window.dispatchEvent(new Event('start-edit')))
          await page.waitForSelector('span[role="img"][data-highlighted=true]', { timeout: 5000 })
          expect(await page.evaluate(selector => {
            const node = document.querySelector(selector)!.closest('[data-node-id]')!
            const badge = node.querySelector('span[role="img"][data-highlighted=true]')!
            const bounds = badge.getBoundingClientRect()
            const version = node.querySelector('[data-node-version]')!.getBoundingClientRect()
            return {
              name: badge.getAttribute('aria-label'),
              visible: bounds.width > 0 && !badge.textContent && !!badge.querySelector('svg'),
              fits: version.right < bounds.left && bounds.right <= node.getBoundingClientRect().right,
            }
          }, card)).toEqual({ name: width === 1440 ? '助手正在改' : 'Assistant editing', visible: true, fits: true })
          await page.screenshot({ path: resolve(screenshotDir, `${name}-${theme}.png`) })
          await page.click('button[aria-label="新建节点"]')
          await page.waitForSelector('[role="menu"][aria-label="新建节点"]')
          expect(await page.evaluate(() => {
            const menu = document.querySelector('[role="menu"]')!.getBoundingClientRect()
            return menu.top >= 0 && menu.bottom <= innerHeight && menu.right <= innerWidth
          })).toBe(true)
        }
      }
      expect(errors).toEqual([])
    } finally {
      await browser.close()
      await server.close()
    }
  }, 60000)
})
