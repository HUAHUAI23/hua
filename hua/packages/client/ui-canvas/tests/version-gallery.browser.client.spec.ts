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

const VIRTUAL_ENTRY_ID = '/@hua-version-gallery-fixture.ts'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-version-gallery-fixture.ts'

function fixturePlugin(repoRoot: string): Plugin {
  const inspectorPath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/generation-inspector.tsx')
  const mirrorPath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/mirror.ts')
  const uiMediaPath = resolve(repoRoot, 'hua/packages/client/ui-media/src/client/index.ts')

  const entrySource = `
import React, { useMemo, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { GenerationNodeInspector } from ${JSON.stringify(inspectorPath)}
import { Mirror } from ${JSON.stringify(mirrorPath)}
import { MediaViewer, en as mediaEn } from ${JSON.stringify(uiMediaPath)}

const h = React.createElement

const dict = {
  prompt: '提示词', model: '模型', run: '运行', cancel: '取消',
  missing: '请输入提示词。', noModel: '暂无可用的图片模型。', noVideoModel: '暂无可用的视频模型。',
  selectModel: '请选择模型', missingModel: '请先选择模型。',
  invalidParams: '请先补全或修正模型参数。', noConnection: '暂无可用模型连接。',
  versionGallery: '输出版本', versionEmpty: '暂无生成版本。',
  effectiveManual: '手动选定', effectiveAuto: '自动跟随最新',
  effectiveBadgeManual: '有效输出 · 手动', effectiveBadgeAuto: '有效输出 · 最新',
  followLatest: '跟随最新', selectVersion: '设为有效输出',
  openInViewer: '打开查看器', versionSelectFailed: '无法切换输出版本。',
  thumbUnavailable: '缩略图不可用', videoOutput: '视频', imageOutput: '图片',
}

const t = (key) => dict[key] ?? key
const tMedia = (key) => mediaEn[key] ?? key

function svgDataUrl(label, bg1, bg2) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200">'
    + '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
    + '<stop offset="0%" stop-color="' + bg1 + '"/>'
    + '<stop offset="100%" stop-color="' + bg2 + '"/>'
    + '</linearGradient></defs>'
    + '<rect width="320" height="200" fill="url(#g)"/>'
    + '<text x="160" y="108" text-anchor="middle" fill="#fff" font-family="sans-serif" font-size="24" font-weight="700">' + label + '</text>'
    + '</svg>'
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

const nodeId = newNodeId()
const emptyNodeId = newNodeId()
const t1 = newGenTaskId()
const t2 = newGenTaskId()
const t3 = newGenTaskId()
const t4 = newGenTaskId()
const m1 = newMediaObjectId()
const m2 = newMediaObjectId()
const m3 = newMediaObjectId()
const m4 = newMediaObjectId()

const thumbs = {
  [m1]: svgDataUrl('v1 Dusk Harbor', '#2563eb', '#1e3a8a'),
  [m2]: svgDataUrl('v2 Warm Glow', '#d97706', '#7c2d12'),
  [m3]: svgDataUrl('v3 Neon Mist', '#7c3aed', '#312e81'),
  [m4]: svgDataUrl('v4 Final Cut', '#059669', '#064e3b'),
}

const hostDoc = new Y.Doc()
const mirror = new Mirror()
let seq = 0

function sync(snapshot = false) {
  seq += 1
  mirror.receive({ seq, update: Y.encodeStateAsUpdate(hostDoc) }, snapshot)
}

function addGenNode(id, nodeType, title, versions, selected) {
  const node = new Y.Map()
  node.set('id', id)
  node.set('createdBy', 'person')
  const data = new Y.Map()
  data.set('nodeType', nodeType)
  data.set('title', title)
  data.set('prompt', new Y.Text('A cinematic harbor scene at golden hour'))
  data.set('params', {})
  data.set('mediaSlots', {})
  data.set('mediaView', selected ? { versions, selected } : { versions })
  node.set('data', data)
  hostDoc.getMap('nodes').set(id, node)
  const frame = new Y.Map()
  frame.set('position', { x: 0, y: 0 })
  hostDoc.getMap('nodeFrames').set(id, frame)
}

hostDoc.transact(() => {
  addGenNode(nodeId, 'video_generation', '镜头 01 · 港口黄昏', [
    { taskId: t1, mediaIds: [m1] },
    { taskId: t2, mediaIds: [m2] },
    { taskId: t3, mediaIds: [m3] },
    { taskId: t4, mediaIds: [m4] },
  ])
  addGenNode(emptyNodeId, 'image_generation', '概念草图 · 空版本', [])
})
sync(true)

window.__TEST_IDS__ = { t1, t2, t3, t4, m1, m2, m3, m4 }

function App() {
  const [viewerReq, setViewerReq] = useState(null)
  const videoNode = useSyncExternalStore(
    listener => mirror.subscribeNode(nodeId, listener),
    () => mirror.getNode(nodeId),
  )
  const emptyNode = useSyncExternalStore(
    listener => mirror.subscribeNode(emptyNodeId, listener),
    () => mirror.getNode(emptyNodeId),
  )
  const urlFor = useMemo(() => (id) => thumbs[id] ?? '', [])

  const flows = useMemo(() => ({
    run: () => ({ id: 'run-demo' }),
    cancel: () => {},
    selectOutput: async ({ nodeId: targetId, selected }) => {
      hostDoc.transact(() => {
        const dataMap = hostDoc.getMap('nodes').get(targetId)?.get('data')
        if (!dataMap) return
        const current = dataMap.get('mediaView')
        dataMap.set('mediaView', selected ? { versions: current.versions, selected } : { versions: current.versions })
      })
      sync(false)
    },
  }), [])

  const openMedia = (req) => {
    setViewerReq({
      ...req,
      items: req.items.map(item => ({
        ...item,
        kind: 'image',
        src: thumbs[item.mediaId] ?? item.thumbSrc,
      })),
    })
    return true
  }

  return h('div', {
    style: {
      display: 'grid',
      gridTemplateColumns: '340px 340px',
      gap: '20px',
      padding: '20px',
      minHeight: '100vh',
      boxSizing: 'border-box',
      background: 'var(--dsw-alias-bg-l2)',
      color: 'var(--dsw-alias-label-primary)',
    },
  },
    videoNode && h('div', {
      style: {
        background: 'var(--dsw-alias-bg-base)',
        border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: '12px',
        overflow: 'hidden',
      },
    }, h(GenerationNodeInspector, {
      id: videoNode.id,
      node: videoNode,
      urlFor,
      t,
      flows,
      onOpenMedia: openMedia,
    })),
    emptyNode && h('div', {
      style: {
        background: 'var(--dsw-alias-bg-base)',
        border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: '12px',
        overflow: 'hidden',
      },
    }, h(GenerationNodeInspector, {
      id: emptyNode.id,
      node: emptyNode,
      urlFor,
      t,
      flows,
      onOpenMedia: openMedia,
    })),
    viewerReq && h(MediaViewer, {
      items: viewerReq.items,
      index: viewerReq.index ?? 0,
      source: viewerReq.source ?? 'gallery',
      t: tMedia,
      onIndexChange: (nextIndex) => setViewerReq(prev => prev ? { ...prev, index: nextIndex } : null),
      onClose: () => setViewerReq(null),
    }),
  )
}

const root = document.getElementById('root')
if (root) createRoot(root).render(h(App))
`

  const themeHtml = (theme: 'light' | 'dark') => {
    const vars = theme === 'dark'
      ? `
        --dsw-alias-bg-base: #15171c;
        --dsw-alias-bg-l2: #1f2229;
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
        --dsw-alias-bg-l2: #f4f6f9;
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
      :root { ${vars} font-family: system-ui, -apple-system, sans-serif; }
      body { margin: 0; background: var(--dsw-alias-bg-l2); color: var(--dsw-alias-label-primary); }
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

describe('VersionGallery browser verification', () => {
  const chromium = loadChromium()
  const runIfChromium = chromium ? it : it.skip

  runIfChromium('switches versions via Y.Doc mirror, opens @hua/ui-media viewer, and captures light/dark screenshots', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-canvas')
    const screenshotDir = resolve(repoRoot, 'hua/packages/client/ui-canvas/tests/__screenshots__')
    mkdirSync(screenshotDir, { recursive: true })

    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      plugins: [tsconfigPaths({ projects: [resolve(repoRoot, 'tsconfig.base.json')] }), fixturePlugin(repoRoot)],
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
    })
    await server.listen()
    const address = server.httpServer?.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const baseUrl = `http://127.0.0.1:${port}`

    const browser = await chromium!.launch({ headless: true })
    try {
      const page = await browser.newPage({ viewport: { width: 740, height: 780 } })
      const errors: string[] = []
      page.on?.('pageerror', err => { errors.push(String(err)) })

      // Light theme: verify auto-latest -> manual selection -> screenshot -> viewer.
      await page.goto(`${baseUrl}/light`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="node-version-gallery"]', { timeout: 15000 })

      const ids = await page.evaluate(() => (window as unknown as { __TEST_IDS__: Record<string, string> }).__TEST_IDS__)
      expect(ids.t2).toBeTruthy()

      // Switch to manual selection on v2.
      await page.click(`[data-testid="version-select-task:${ids.t2}:0"]`)
      await page.waitForSelector('[data-testid="version-follow-latest"]', { timeout: 5000 })
      await page.screenshot({ path: resolve(screenshotDir, 'version-gallery-light.png'), fullPage: true })

      // Open @hua/ui-media viewer and verify dialog mounts.
      await page.click(`[data-testid="version-open-task:${ids.t2}:0"]`)
      await page.waitForSelector('[role="dialog"]', { timeout: 5000 })

      // Dark theme screenshot in auto-latest mode.
      await page.goto(`${baseUrl}/dark`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="node-version-gallery"]', { timeout: 15000 })
      await page.screenshot({ path: resolve(screenshotDir, 'version-gallery-dark.png'), fullPage: true })

      expect(errors).toEqual([])
    } finally {
      await browser.close()
      await server.close()
    }
  }, 60000)
})
