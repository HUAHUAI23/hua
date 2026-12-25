// @vitest-environment node
import { existsSync, mkdirSync } from 'node:fs'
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
  click(selector: string): Promise<void>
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

const VIRTUAL_ENTRY_ID = '/@hua-continuation-stale-fixture.tsx'
const RESOLVED_VIRTUAL_ENTRY_ID = '\0hua-continuation-stale-fixture.tsx'

function svgDataUrl(bgStart: string, bgEnd: string, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bgStart}"/><stop offset="100%" stop-color="${bgEnd}"/></linearGradient></defs>
    <rect width="320" height="180" fill="url(#g)"/>
    <text x="160" y="96" fill="#ffffff" font-family="sans-serif" font-size="18" font-weight="600" text-anchor="middle">${label}</text>
  </svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function fixturePlugin(repoRoot: string): Plugin {
  const surfacePath = resolve(repoRoot, 'hua/packages/client/ui-canvas/src/client/surface.tsx')
  const shot1Poster = svgDataUrl('#1e3a8a', '#3b82f6', 'Shot 1 Poster')
  const shot1Tail = svgDataUrl('#0f766e', '#14b8a6', 'Shot 1 Tail')
  const shot2Poster = svgDataUrl('#581c87', '#9333ea', 'Shot 2 Poster')
  const shot2Tail = svgDataUrl('#9a3412', '#f97316', 'Shot 2 Tail')
  const shot3Poster = svgDataUrl('#1f2937', '#475569', 'Shot 3 Poster')

  const entrySource = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { newCanvasId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { Surface } from ${JSON.stringify(surfacePath)}

const dict = {
  preview: '节点预览', add: '添加文本', title: '文本', fit: '适应视图',
  loading: '正在打开画布…', empty: '添加生图或文本节点以开始创作。',
  offline: '画布连接已断开。', retry: '重新连接', failed: '无法保存更改。',
  input: '新节点文本', zoomIn: '放大', zoomOut: '缩小',
  agentBadge: 'Agent', planBadge: '计划',
  queued: '排队中', submitting: '正在提交…', running: '生成中…',
  downloading: '正在准备结果…', cancelling: '正在取消…',
  runStateFailed: '失败', skipped: '因上游失败跳过',
  skippedDetail: '上游节点失败，已跳过此节点。',
  cancelled: '已取消', unknown: '等待确认', succeeded: '已完成',
  retryRun: '重试', cancel: '取消', run: '运行', versions: '版本',
  noModelSelected: '未选择模型', videoEmpty: '暂无视频输出',
  videoPromptEmpty: '暂无提示词', videoFailed: '视频生成失败',
  videoPosterUnavailable: '封面预览不可用',
  continuationOf: '接 {node}',
  continuationWaiting: '等 {node}',
  continuationWaitingHint: '{node} 正在生成，这条视频从它的尾帧接着拍',
  continuationRunTogether: '连同 {node} 一起生成',
  continuationNoSource: '{node} 还没有视频，这一镜要从它的尾帧接着拍',
  continuationStale: '{node} 已换了版本，这条视频接的还是旧版本的尾帧',
  continuationTailFrame: '上游尾帧',
  continuationWaitingUpstream: '等待上游生成尾帧',
  continuationTailFrameUnavailable: '尾帧预览不可用',
  staleBadge: '已过期',
  staleUpstreamUpdated: '上游版本已更新',
  rerunNode: '重新运行',
  rerunDownstream: '从此处向下重跑',
  slotFirstFrame: '首帧',
  slotLastFrame: '尾帧',
  slotReferenceImages: '参考图',
  slotReferenceVideos: '参考视频',
  slotReferenceAudios: '参考音频',
  slotReference: '引用',
  slotVideoOutput: '视频输出',
  slotContinuationOutput: '接续输出',
  slotUnsupportedBadge: '不兼容',
  edgeMedia: '媒体',
  edgeContinuation: '接续',
  edgeReference: '引用',
}

const doc = new Y.Doc()
const shot1Id = newNodeId()
const shot2Id = newNodeId()
const shot3Id = newNodeId()
const m1 = newMediaObjectId()
const m2 = newMediaObjectId()
const m3 = newMediaObjectId()

function addVideo(id, title, prompt, x, y, mediaId) {
  const yNode = new Y.Map()
  yNode.set('id', id)
  yNode.set('createdBy', 'person')
  const yData = new Y.Map()
  yData.set('nodeType', 'video_generation')
  yData.set('title', title)
  yData.set('prompt', new Y.Text(prompt))
  yData.set('model', 'seedance-2.0-mini')
  yData.set('params', { duration: '5s' })
  yData.set('mediaSlots', {})
  yData.set('mediaView', { versions: [{ taskId: newGenTaskId(), mediaIds: [mediaId] }] })
  yNode.set('data', yData)
  doc.getMap('nodes').set(id, yNode)
  const yFrame = new Y.Map()
  yFrame.set('position', { x, y })
  yFrame.set('size', { width: 290, height: 320 })
  doc.getMap('nodeFrames').set(id, yFrame)
}

function addContinuation(source, target) {
  const id = newEdgeId()
  const yEdge = new Y.Map()
  yEdge.set('id', id)
  yEdge.set('source', source)
  yEdge.set('target', target)
  yEdge.set('kind', 'continuation')
  doc.getMap('edges').set(id, yEdge)
}

addVideo(shot1Id, '镜头 1：雨夜开场', '航拍雨夜霓虹街道，缓慢下推镜头', 40, 70, m1)
addVideo(shot2Id, '镜头 2：特写推镜', '接续雨夜街道，镜头推进至霓虹招牌特写', 430, 70, m2)
addVideo(shot3Id, '镜头 3：人物转身', '接续特写镜头，主角撑伞缓缓转身', 820, 70, m3)
addContinuation(shot1Id, shot2Id)
addContinuation(shot2Id, shot3Id)

const mediaMap = {
  [m1]: { poster: ${JSON.stringify(shot1Poster)}, tail_frame: ${JSON.stringify(shot1Tail)} },
  [m2]: { poster: ${JSON.stringify(shot2Poster)}, tail_frame: ${JSON.stringify(shot2Tail)} },
  [m3]: { poster: ${JSON.stringify(shot3Poster)}, tail_frame: ${JSON.stringify(shot2Tail)} },
}

const initialUpdate = Y.encodeStateAsUpdate(doc)
const canvasId = newCanvasId()
const queue = []
let wake = undefined
const pushUpdate = item => {
  queue.push(item)
  if (wake) {
    const resolve = wake
    wake = undefined
    resolve()
  }
}

window.__triggeredCalls = []

const videoModel = {
  key: 'seedance-2.0-mini',
  kind: 'video',
  displayName: 'Seedance 2.0 Mini',
  ui: { defaults: {}, fields: [] },
  hasConnection: true,
}

const generation = {
  models: async () => [videoModel],
  reconcileParams: async (_m, p) => p,
  validateParams: async () => ({ valid: true, missingKeys: [], invalidKeys: [] }),
  updateNode: async () => 1,
  runNode: async (_cid, nodeId) => {
    window.__triggeredCalls.push({ kind: 'single', nodeId })
    pushUpdate({ nodeId, runId: 'run-single-fresh', status: 'succeeded', stale: false, createdAt: 2000, updatedAt: 2001 })
    return { id: 'run-single-fresh', createdAt: 2000 }
  },
  runDownstream: async (_cid, nodeId) => {
    window.__triggeredCalls.push({ kind: 'downstream', nodeId })
    pushUpdate({ nodeId: shot2Id, runId: 'run-ds-2', status: 'succeeded', stale: false, createdAt: 2010, updatedAt: 2011 })
    pushUpdate({ nodeId: shot3Id, runId: 'run-ds-3', status: 'succeeded', stale: false, createdAt: 2012, updatedAt: 2013 })
    return { id: 'run-ds-2', createdAt: 2010 }
  },
  cancelRun: async () => {},
  nodeRunStates: async () => [
    { nodeId: shot1Id, runId: 'run-1', status: 'succeeded', stale: false, createdAt: 1000, updatedAt: 1000 },
    { nodeId: shot2Id, runId: 'run-2', status: 'succeeded', stale: true, createdAt: 1001, updatedAt: 1001 },
    { nodeId: shot3Id, runId: 'run-3', status: 'succeeded', stale: true, createdAt: 1002, updatedAt: 1002 },
  ],
  followRuns: async function* (_cid, signal) {
    while (!signal.aborted) {
      const item = queue.shift()
      if (item) { yield item; continue }
      await new Promise(resolve => {
        wake = resolve
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
    }
  },
}

const root = createRoot(document.getElementById('root'))
root.render(
  React.createElement(
    'div',
    { style: { width: '100vw', height: '100vh' } },
    React.createElement(Surface, {
      canvasId,
      t: (key, params = {}) => (dict[key] ?? key).replace(/\\{(\\w+)\\}/g, (match, name) => params[name] ?? match),
      urlFor: (id, variant = 'original') => mediaMap[id]?.[variant] ?? mediaMap[id]?.poster ?? '',
      models: [videoModel],
      generation,
      actions: {
        changed: () => {},
        snapshot: async () => ({ ok: true, value: { seq: 1, update: initialUpdate } }),
        follow: (_cid, _seq, signal) => ({
          send: () => {},
          dispose: () => {},
          async *[Symbol.asyncIterator]() {
            await new Promise(resolve => {
              if (signal.aborted) resolve()
              else signal.addEventListener('abort', () => resolve(), { once: true })
            })
          },
        }),
        edit: async () => ({ ok: true, value: { seq: 1 } }),
        onReset: () => () => {},
      },
      images: {
        models: async () => [],
        run: async () => { throw new Error('unused') },
        read: async () => { throw new Error('unused') },
      },
    }),
  ),
)
`

  return {
    name: 'hua-continuation-stale-fixture',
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
      --dsw-alias-bg-layer-2: #f1f5f9;
      --dsw-alias-bg-overlay: #ffffff;
      --dsw-alias-border-l3: #d8dee9;
      --dsw-alias-label-primary: #111827;
      --dsw-alias-label-secondary: #475569;
      --dsw-alias-label-caption: #64748b;
      --dsw-alias-label-primary-foreground: #ffffff;
      --dsw-alias-brand-primary: #2563eb;
      --dsw-alias-brand-text: #1d4ed8;
      --dsw-alias-button-primary-fill: #2563eb;
      --dsw-alias-state-error-primary: #dc2626;
      --dsw-alias-state-warn-primary: #d97706;
      --dsw-alias-state-success-primary: #16a34a;
      --dsw-alias-interactive-bg-hover: #eef2ff;
    }
    body { margin: 0; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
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

describe.skipIf(!chromium)('Continuation tail-frame preview & stale rerun browser verification', () => {
  it('renders tail-frame preview slots, stale badges/reasons, and clears stale after downstream rerun', async () => {
    const repoRoot = process.cwd()
    const pkgRoot = resolve(repoRoot, 'hua/packages/client/ui-canvas')
    const server = await createServer({
      root: pkgRoot,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0, strictPort: false, fs: { allow: [repoRoot] } },
      plugins: [
        browserFixture('continuation-stale'),
        tsconfigPaths({ projects: [resolve(repoRoot, 'tsconfig.base.json')] }),
        fixturePlugin(repoRoot),
      ],
    })
    await server.listen()
    const address = server.httpServer?.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const browser = await chromium!.launch({ headless: true })
    try {
      const page = await browser.newPage({ viewport: { width: 1240, height: 560 } })
      const errors: string[] = []
      page.on?.('pageerror', err => { errors.push(String(err)) })
      await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="video-continuation-preview"]', { timeout: 15_000 })
      await page.waitForSelector('[data-testid="node-stale-rerun-downstream-button"]', { timeout: 15_000 })

      const before = await page.evaluate(() => ({
        continuationLabels: Array.from(document.querySelectorAll('[data-testid="video-continuation-label"]')).map(el => el.textContent),
        staleBadgeCount: document.querySelectorAll('[data-testid="node-stale-badge"]').length,
        staleReasons: Array.from(document.querySelectorAll('[data-testid="node-stale-reason"]')).map(el => el.textContent),
        downstreamButtonCount: document.querySelectorAll('[data-testid="node-stale-rerun-downstream-button"]').length,
      }))

      expect(before.continuationLabels).toEqual(['接 镜头 1：雨夜开场', '接 镜头 2：特写推镜'])
      expect(before.staleBadgeCount).toBe(2)
      expect(before.staleReasons).toEqual([
        '镜头 1：雨夜开场 已换了版本，这条视频接的还是旧版本的尾帧',
        '镜头 2：特写推镜 已换了版本，这条视频接的还是旧版本的尾帧',
      ])
      expect(before.downstreamButtonCount).toBe(1)

      const shotDir = resolve(repoRoot, 'hua/packages/client/ui-canvas/tests/__screenshots__')
      mkdirSync(shotDir, { recursive: true })
      const shotPath = resolve(shotDir, 'continuation-stale-light.png')
      await page.screenshot({ path: shotPath })
      expect(existsSync(shotPath)).toBe(true)

      // Click "从此处向下重跑" on Shot 2 -> clears stale badges on both Shot 2 and Shot 3.
      await page.click('[data-testid="node-stale-rerun-downstream-button"]')
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 150)))

      const after = await page.evaluate(() => ({
        staleBadgeCount: document.querySelectorAll('[data-testid="node-stale-badge"]').length,
        calls: (window as unknown as { __triggeredCalls: unknown[] }).__triggeredCalls,
      }))
      expect(after.staleBadgeCount).toBe(0)
      expect(after.calls).toHaveLength(1)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
      await server.close()
    }
  }, 45_000)
})
